import { Component, For, Match, Show, Switch, createEffect, createMemo, createResource, createSignal, on } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { basicAuth } from "@/utils/server"
import { useServer } from "@/context/server"

type SkillSource = "builtin" | "external"

type Skill = {
  name: string
  description: string
  category?: string
  owasp_id?: string
  tech_stack?: string[]
  cwe_ids?: string[]
  location?: string
  source?: SkillSource
}

type SessionCallInfo = {
  sessionId: string
  sessionTitle: string
  projectName: string
  directory: string
  count: number
}

type SkillStat = {
  skillName: string
  totalCalls: number
  sessions: SessionCallInfo[]
}

type SessionStat = {
  sessionId: string
  sessionTitle: string
  projectName: string
  directory: string
  totalCalls: number
  skills: { skillName: string; count: number }[]
}

// Group categories under top-level domains for easier navigation.
function groupOf(category: string): { id: string; label: string } {
  const c = category.toLowerCase()
  if (c.startsWith("cis-")) return { id: "cis", label: "CIS Benchmarks" }
  if (c.startsWith("wstg") || c.startsWith("masvs") || c.startsWith("masvs-") || c.startsWith("mastg")) {
    return { id: "owasp-test", label: "OWASP 测试方法学" }
  }
  if (c.startsWith("cwe-") || c === "cwe") return { id: "cwe", label: "CWE" }
  if (c.startsWith("ad-") || c.startsWith("kerberos") || c.startsWith("ntlm")) {
    return { id: "ad", label: "活动目录 / 内网" }
  }
  if (c.startsWith("aws-") || c.startsWith("azure-") || c.startsWith("gcp-")) {
    return { id: "cloud", label: "云安全" }
  }
  if (
    c === "authentication" ||
    c === "authorization" ||
    c === "injection" ||
    c === "business-logic" ||
    c === "session" ||
    c === "client-api" ||
    c.startsWith("auth")
  ) {
    return { id: "owasp-web", label: "OWASP Web" }
  }
  if (c === "other") return { id: "other", label: "其他" }
  return { id: "misc", label: "其他" }
}

const formatCategoryName = (c: string) => c.replace(/^cis-/i, "").replace(/[-_]/g, " ").trim() || c

export const SettingsSkills: Component = () => {
  const sdk = useGlobalSDK()
  const server = useServer()
  const language = useLanguage()

  const [skills, { refetch: refetchSkills }] = createResource(async () => {
    const x = await sdk.client.skill.list().catch(() => null)
    return (x?.data ?? []) as Skill[]
  })

  const [config, { refetch: refetchConfig }] = createResource(async () => {
    const x = await sdk.client.config.get().catch(() => null)
    const disabled = (x?.data as { skills?: { disabled?: string[] } } | undefined)?.skills?.disabled ?? []
    return new Set(disabled)
  })

  const [search, setSearch] = createSignal("")
  const [selectedSource, setSelectedSource] = createSignal<SkillSource | null>(null)
  const [selectedGroup, setSelectedGroup] = createSignal<string | null>(null)
  const [selectedCategory, setSelectedCategory] = createSignal<string | null>(null)
  const [expandedGroups, setExpandedGroups] = createSignal<Record<string, boolean>>({})
  const [detail, setDetail] = createSignal<string | null>(null)
  const [detailContent, setDetailContent] = createSignal<string | null>(null)
  const [detailLoading, setDetailLoading] = createSignal(false)
  const [busy, setBusy] = createSignal<string | null>(null)
  const [analyticsExpanded, setAnalyticsExpanded] = createSignal(false)

  // Aggregated SKILL call statistics loaded dynamically across all projects and sessions.
  // Reactive to analyticsExpanded so it only fetches when opened to save API bandwidth/DB performance.
  const [analyticsData, { refetch: refetchAnalytics }] = createResource(
    analyticsExpanded,
    async (expanded) => {
      if (!expanded) return undefined
      const pr = await sdk.client.project.list().catch(() => null)
      const projects = ((pr?.data ?? []) as any[]).filter(
        (p) => !!p.worktree && p.id !== "global" && !p.worktree.includes("hivehack-test"),
      )

      const jobs: Array<{ directory: string; projectName: string; session: any }> = []
      for (const p of projects) {
        const r = await sdk.client.session.list({ directory: p.worktree }).catch(() => null)
        const sessions = ((r?.data ?? []) as any[]).filter((s) => !s.parentID && !s.time?.archived)
        for (const s of sessions) {
          jobs.push({ directory: p.worktree, projectName: p.name || p.id || "未命名项目", session: s })
        }
      }

      const skillCallsMap = new Map<string, Map<string, { sessionTitle: string; projectName: string; directory: string; count: number }>>()
      const sessionCallsMap = new Map<string, { sessionTitle: string; projectName: string; directory: string; skills: Map<string, number> }>()

      let cursor = 0
      const worker = async () => {
        while (cursor < jobs.length) {
          const i = cursor++
          const j = jobs[i]
          const msgRes = await sdk.client.session.messages({ sessionID: j.session.id, directory: j.directory }).catch(() => null)
          const msgs = (msgRes?.data ?? []) as any[]

          for (const m of msgs) {
            const parts = m.parts || []
            for (const part of parts) {
              if (part.type !== "tool" || !part.tool) continue

              // SKILL invocations all go through the unified `skill` tool with
              // action: "load", name: "<skill-name>". The actual skill name
              // lives in part.state.input.name (or part.metadata.name once the
              // tool resolves). Only `load` actions count as real invocations
              // — list/search/unload/chain/suggest are management noise.
              let skillName: string | undefined
              if (part.tool === "skill") {
                const action = part.state?.input?.action ?? "load"
                if (action !== "load") continue
                skillName = part.state?.input?.name || part.metadata?.name
              }
              if (!skillName) continue

              // Aggregate by skill
              if (!skillCallsMap.has(skillName)) {
                skillCallsMap.set(skillName, new Map())
              }
              const skillSessions = skillCallsMap.get(skillName)!
              if (!skillSessions.has(j.session.id)) {
                skillSessions.set(j.session.id, {
                  sessionTitle: j.session.title || j.session.id,
                  projectName: j.projectName,
                  directory: j.directory,
                  count: 0
                })
              }
              skillSessions.get(j.session.id)!.count++

              // Aggregate by session
              if (!sessionCallsMap.has(j.session.id)) {
                sessionCallsMap.set(j.session.id, {
                  sessionTitle: j.session.title || j.session.id,
                  projectName: j.projectName,
                  directory: j.directory,
                  skills: new Map()
                })
              }
              const sessionSkills = sessionCallsMap.get(j.session.id)!.skills
              sessionSkills.set(skillName, (sessionSkills.get(skillName) ?? 0) + 1)
            }
          }
        }
      }

      await Promise.all(Array.from({ length: 6 }, worker))

      // Format skillStats
      const skillStats: SkillStat[] = []
      let totalCallsSum = 0
      for (const [skillName, sessionsMap] of skillCallsMap.entries()) {
        const sessionsList = Array.from(sessionsMap.entries()).map(([sessionId, info]) => ({
          sessionId,
          ...info
        })).sort((a, b) => b.count - a.count)

        const totalCalls = sessionsList.reduce((sum, s) => sum + s.count, 0)
        totalCallsSum += totalCalls

        skillStats.push({
          skillName,
          totalCalls,
          sessions: sessionsList
        })
      }
      skillStats.sort((a, b) => b.totalCalls - a.totalCalls)

      // Format sessionStats
      const sessionStats: SessionStat[] = []
      for (const [sessionId, info] of sessionCallsMap.entries()) {
        const skillsList = Array.from(info.skills.entries()).map(([skillName, count]) => ({
          skillName,
          count
        })).sort((a, b) => b.count - a.count)

        const totalCalls = skillsList.reduce((sum, s) => sum + s.count, 0)

        sessionStats.push({
          sessionId,
          sessionTitle: info.sessionTitle,
          projectName: info.projectName,
          directory: info.directory,
          totalCalls,
          skills: skillsList
        })
      }
      sessionStats.sort((a, b) => b.totalCalls - a.totalCalls)

      return {
        skillStats,
        sessionStats,
        totalCallsSum,
        uniqueSkillsInvoked: skillStats.length,
        coveredSessions: sessionStats.length
      }
    }
  )

  // Pagination — render slice to avoid 7000+ DOM rows.
  const PAGE_SIZE = 200
  const [shown, setShown] = createSignal(PAGE_SIZE)
  createEffect(
    on(
      () => [search(), selectedSource(), selectedCategory(), selectedGroup()],
      () => setShown(PAGE_SIZE),
      { defer: true },
    ),
  )

  // Import flow — local SKILL.md upload
  //
  // Two import modes share the same staging list:
  //   1. Plain file picker / drag (current behavior) — each .md becomes one entry.
  //   2. Folder picker / dir-drag — recursively find SKILL.md inside the dir,
  //      pull sibling files in the same folder as `assets`. The server writes
  //      assets next to the canonical SKILL.md so scripts/references survive.
  //
  // `assets` are always sent base64-encoded for safety: that's the only way
  // to preserve binary files (images, archives) without UTF-8 corruption.
  // Text files are still legible because the server decodes before writing.
  type StagedAsset = { path: string; content: string; encoding: "text" | "base64" }
  type StagedFile = {
    id: string
    name: string
    size: number
    content: string
    folder?: string
    assets?: StagedAsset[]
  }
  const [showImport, setShowImport] = createSignal(false)
  const [staged, setStaged] = createSignal<StagedFile[]>([])
  const [importError, setImportError] = createSignal("")
  const [importing, setImporting] = createSignal(false)
  const [dragOver, setDragOver] = createSignal(false)
  let fileInputRef: HTMLInputElement | undefined
  let folderInputRef: HTMLInputElement | undefined

  // Per-skill cap on asset size — folders sometimes ship multi-MB binaries
  // (PDFs, sample pcaps) that have no business living in the agent cache.
  // Keep the request body manageable: 8 MB per file, 32 MB total.
  const MAX_ASSET_BYTES = 8 * 1024 * 1024
  const MAX_TOTAL_ASSET_BYTES = 32 * 1024 * 1024
  const SKILL_MD_RE = /^skill\.md$/i

  const isDisabled = (name: string) => config.latest?.has(name) ?? false
  // A skill is removable when it lives in the Discovery cache (uploads + URL pulls).
  const isCached = (s: Skill) =>
    /[\\/](skills?-cache|hivehack[\\/].*[\\/]cache)[\\/]/i.test(s.location ?? "") ||
    (s.source === "external" && !/[\\/]\.(claude|agents)[\\/]skills?[\\/]/i.test(s.location ?? ""))

  const allSkills = createMemo(() => skills.latest ?? [])

  // Back-compat: server may not yet return source for older builds. Infer from
  // the location path so the filter still works during a rolling upgrade.
  const sourceOf = (s: Skill): SkillSource => {
    if (s.source) return s.source
    const loc = s.location ?? ""
    if (/[\\/](skills?-cache|cache[\\/]skills?)[\\/]/i.test(loc)) return "external"
    if (/[\\/]\.(claude|agents)[\\/]skills?[\\/]/i.test(loc)) return "external"
    return "builtin"
  }

  // Skills filtered by the top-level Builtin/External choice. Everything below
  // (category tree, right pane, counters) operates on this scoped list so the
  // counts reflect what the user is actually browsing.
  const sourceScoped = createMemo(() => {
    const src = selectedSource()
    if (!src) return allSkills()
    return allSkills().filter((s) => sourceOf(s) === src)
  })

  const builtinCount = createMemo(() => allSkills().filter((s) => sourceOf(s) === "builtin").length)
  const externalCount = createMemo(() => allSkills().filter((s) => sourceOf(s) === "external").length)

  const disabledCount = createMemo(() => sourceScoped().filter((s) => isDisabled(s.name)).length)
  const enabledCount = createMemo(() => sourceScoped().length - disabledCount())

  // Group → category → skills tree
  type CategoryNode = { id: string; label: string; total: number }
  type GroupNode = { id: string; label: string; total: number; categories: CategoryNode[] }

  const groups = createMemo<GroupNode[]>(() => {
    const map = new Map<string, GroupNode>()
    for (const s of sourceScoped()) {
      const cat = (s.category ?? "other").toLowerCase()
      const g = groupOf(cat)
      let group = map.get(g.id)
      if (!group) {
        group = { id: g.id, label: g.label, total: 0, categories: [] }
        map.set(g.id, group)
      }
      group.total++
      let category = group.categories.find((c) => c.id === cat)
      if (!category) {
        category = { id: cat, label: formatCategoryName(cat), total: 0 }
        group.categories.push(category)
      }
      category.total++
    }
    const list = Array.from(map.values())
    for (const g of list) g.categories.sort((a, b) => a.label.localeCompare(b.label))
    list.sort((a, b) => b.total - a.total)
    return list
  })

  // Filtered list shown in right pane
  const filtered = createMemo(() => {
    const q = search().trim().toLowerCase()
    const cat = selectedCategory()
    const grp = selectedGroup()
    return sourceScoped()
      .filter((s) => {
        const c = (s.category ?? "other").toLowerCase()
        if (cat && c !== cat) return false
        if (!cat && grp && groupOf(c).id !== grp) return false
        if (!q) return true
        return (
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          c.includes(q) ||
          (s.owasp_id ?? "").toLowerCase().includes(q)
        )
      })
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  const selectionLabel = createMemo(() => {
    const cat = selectedCategory()
    const grp = selectedGroup()
    const src = selectedSource()
    if (cat) return formatCategoryName(cat)
    if (grp) return groups().find((g) => g.id === grp)?.label ?? "全部技能"
    if (src === "builtin") return "内置技能"
    if (src === "external") return "外部技能"
    return "全部技能"
  })

  const refresh = async () => {
    await Promise.all([refetchSkills(), refetchConfig()])
  }

  const toggleEnabled = async (s: Skill) => {
    if (busy()) return
    setBusy(s.name)
    try {
      if (isDisabled(s.name)) await sdk.client.skill.enable({ name: s.name })
      else await sdk.client.skill.disable({ name: s.name })
      await refetchConfig()
    } catch (e) {
      showToast({
        variant: "error",
        title: "操作失败",
        description: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setBusy(null)
    }
  }

  const removeSkill = async (s: Skill) => {
    if (busy()) return
    if (!isCached(s)) {
      showToast({
        variant: "error",
        title: "仅缓存的远程技能可删除",
        description: `${s.name} 是内置技能。`,
      })
      return
    }
    setBusy(s.name)
    try {
      await sdk.client.skill.remove({ name: s.name })
      showToast({ variant: "success", title: "已删除", description: s.name })
      if (detail() === s.name) {
        setDetail(null)
        setDetailContent(null)
      }
      await refresh()
    } catch (e) {
      showToast({
        variant: "error",
        title: "删除失败",
        description: e instanceof Error ? e.message : String(e),
      })
    } finally {
      setBusy(null)
    }
  }

  const readFileText = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "")
      reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"))
      reader.readAsText(file)
    })

  // Read as base64 (without the "data:...;base64," prefix). Used for any
  // sibling file we don't recognise as plain text — preserves binary content
  // like PNGs, PDFs, .pcap traces that some skills ship as references.
  const readFileBase64 = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const r = reader.result
        if (typeof r !== "string") {
          reject(new Error("读取文件失败"))
          return
        }
        const idx = r.indexOf(",")
        resolve(idx >= 0 ? r.slice(idx + 1) : r)
      }
      reader.onerror = () => reject(reader.error ?? new Error("读取文件失败"))
      reader.readAsDataURL(file)
    })

  const TEXT_EXT_RE = /\.(md|markdown|txt|json|ya?ml|toml|csv|tsv|sh|bat|ps1|py|js|mjs|cjs|ts|tsx|jsx|html|css|scss|xml|sql|conf|cfg|ini|env|log|rules|properties)$/i

  // Walk a DataTransferItemList using the non-standard-but-Electron-safe
  // webkitGetAsEntry() API. Returns each leaf File annotated with the
  // relative path that the user dragged in, so we can later group SKILL.md
  // files with their sibling assets even after the dir tree is flattened.
  type FileWithPath = { file: File; relpath: string }
  const readEntry = (
    entry: FileSystemEntry,
    base: string,
  ): Promise<FileWithPath[]> =>
    new Promise((resolve) => {
      if (entry.isFile) {
        ;(entry as FileSystemFileEntry).file(
          (file) => resolve([{ file, relpath: base + entry.name }]),
          () => resolve([]),
        )
        return
      }
      if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader()
        const all: FileWithPath[] = []
        const readBatch = () => {
          reader.readEntries(async (entries) => {
            if (entries.length === 0) {
              resolve(all)
              return
            }
            const lists = await Promise.all(
              entries.map((sub) => readEntry(sub, base + entry.name + "/")),
            )
            for (const l of lists) all.push(...l)
            // Chromium returns at most 100 entries per call — keep reading
            // until an empty batch signals end-of-directory.
            readBatch()
          }, () => resolve(all))
        }
        readBatch()
        return
      }
      resolve([])
    })

  // Group a flat list of files (each with a relative path like
  // "401-403-bypass/SKILL.md", "401-403-bypass/scripts/probe.sh") into
  // staged entries. Files that have a SKILL.md sibling become a folder
  // entry (with assets); files outside any SKILL.md folder are imported
  // as standalone single-file skills if they're markdown.
  const groupAsSkills = async (
    inputs: FileWithPath[],
  ): Promise<{ entries: StagedFile[]; warnings: string[] }> => {
    const entries: StagedFile[] = []
    const warnings: string[] = []

    // Bucket files by the directory containing the nearest ancestor SKILL.md.
    // We pick the SHALLOWEST SKILL.md as the skill root so a folder containing
    // multiple `SKILL.md` (e.g. nested examples) still imports cleanly.
    const skillDirs = new Set<string>()
    for (const x of inputs) {
      if (SKILL_MD_RE.test(x.relpath.split("/").pop() ?? "")) {
        const dir = x.relpath.slice(0, x.relpath.lastIndexOf("/"))
        skillDirs.add(dir)
      }
    }
    const roots = Array.from(skillDirs).sort((a, b) => a.split("/").length - b.split("/").length)
    const usedRootFor = (relpath: string) => {
      // Find the deepest skill root that is an ancestor of this file.
      let best: string | undefined
      for (const r of roots) {
        const prefix = r === "" ? "" : r + "/"
        if (relpath.startsWith(prefix) || relpath === r) {
          if (best === undefined || r.length > best.length) best = r
        }
      }
      return best
    }

    const standalone: FileWithPath[] = []
    const grouped = new Map<string, FileWithPath[]>()
    for (const x of inputs) {
      const root = usedRootFor(x.relpath)
      if (root === undefined) {
        standalone.push(x)
        continue
      }
      const arr = grouped.get(root) ?? []
      arr.push(x)
      grouped.set(root, arr)
    }

    let totalAssetBytes = 0

    for (const [root, files] of grouped.entries()) {
      const skillFile = files.find((f) =>
        SKILL_MD_RE.test(f.file.name) &&
        // Ensure it's THE SKILL.md at this root, not a nested one already
        // claimed by another (deeper) root. Compare the directory portion.
        f.relpath.slice(0, f.relpath.lastIndexOf("/")) === root,
      )
      if (!skillFile) continue
      let content = ""
      try {
        content = await readFileText(skillFile.file)
      } catch (e) {
        warnings.push(`读取 ${skillFile.relpath} 失败：${e instanceof Error ? e.message : String(e)}`)
        continue
      }
      const folderName = root.split("/").pop() || skillFile.file.name
      const assets: StagedAsset[] = []
      for (const sibling of files) {
        if (sibling === skillFile) continue
        // Drop other SKILL.md entries — they belong to a deeper skill root
        // and were already (or will be) added under their own group.
        if (SKILL_MD_RE.test(sibling.file.name)) continue
        if (sibling.file.size > MAX_ASSET_BYTES) {
          warnings.push(`已跳过 ${sibling.relpath}：单文件超过 ${(MAX_ASSET_BYTES / 1024 / 1024).toFixed(0)}MB 上限`)
          continue
        }
        if (totalAssetBytes + sibling.file.size > MAX_TOTAL_ASSET_BYTES) {
          warnings.push(`已跳过 ${sibling.relpath}：附件总大小超过 ${(MAX_TOTAL_ASSET_BYTES / 1024 / 1024).toFixed(0)}MB`)
          continue
        }
        const isText = TEXT_EXT_RE.test(sibling.file.name)
        try {
          const data = isText
            ? await readFileText(sibling.file)
            : await readFileBase64(sibling.file)
          // Path relative to the skill root (strip the root prefix).
          const rel = root === "" ? sibling.relpath : sibling.relpath.slice(root.length + 1)
          assets.push({ path: rel, content: data, encoding: isText ? "text" : "base64" })
          totalAssetBytes += sibling.file.size
        } catch (e) {
          warnings.push(`读取 ${sibling.relpath} 失败：${e instanceof Error ? e.message : String(e)}`)
        }
      }
      entries.push({
        id: `${folderName}-${skillFile.file.size}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        name: skillFile.file.name,
        size: skillFile.file.size,
        content,
        folder: folderName,
        assets: assets.length > 0 ? assets : undefined,
      })
    }

    // Standalone .md files dropped without a SKILL.md ancestor.
    for (const x of standalone) {
      const f = x.file
      if (!/\.(md|markdown|txt)$/i.test(f.name) && f.type && !f.type.startsWith("text/")) {
        warnings.push(`已跳过 ${x.relpath || f.name}：仅支持 Markdown / 文本文件`)
        continue
      }
      try {
        const content = await readFileText(f)
        entries.push({
          id: `${f.name}-${f.size}-${f.lastModified}-${Math.random().toString(36).slice(2, 8)}`,
          name: f.name,
          size: f.size,
          content,
        })
      } catch (e) {
        warnings.push(`读取 ${x.relpath || f.name} 失败：${e instanceof Error ? e.message : String(e)}`)
      }
    }

    return { entries, warnings }
  }

  const stageFromInputs = async (inputs: FileWithPath[]) => {
    setImportError("")
    if (inputs.length === 0) return
    const { entries, warnings } = await groupAsSkills(inputs)
    if (entries.length > 0) {
      setStaged((prev) => [...prev, ...entries])
    }
    if (warnings.length > 0) {
      setImportError(warnings.join(" · "))
    } else if (entries.length === 0) {
      setImportError("未找到任何 SKILL.md 文件")
    }
  }

  const onPickFiles = async (e: Event) => {
    const input = e.currentTarget as HTMLInputElement
    if (!input.files) return
    // For the folder picker, the browser populates webkitRelativePath like
    // "my-skill/SKILL.md". Fall back to bare filename for the plain picker.
    const inputs: FileWithPath[] = Array.from(input.files).map((f) => ({
      file: f,
      relpath: (f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name,
    }))
    await stageFromInputs(inputs)
    input.value = ""
  }

  const onDrop = async (e: DragEvent) => {
    e.preventDefault()
    setDragOver(false)
    if (!e.dataTransfer) return
    // Prefer the items API so we can detect directories. `dataTransfer.files`
    // alone returns folders as zero-byte File entries that FileReader
    // can't read — that's the original "读取 ... 失败" error.
    const items = Array.from(e.dataTransfer.items ?? [])
    const collected: FileWithPath[] = []
    const dirJobs: Promise<FileWithPath[]>[] = []
    for (const item of items) {
      if (item.kind !== "file") continue
      const entry = item.webkitGetAsEntry?.()
      if (entry) {
        if (entry.isDirectory) {
          dirJobs.push(readEntry(entry, ""))
        } else {
          const f = item.getAsFile()
          if (f) collected.push({ file: f, relpath: f.name })
        }
        continue
      }
      // No entry API (very old browsers): fall back to plain file.
      const f = item.getAsFile()
      if (f) collected.push({ file: f, relpath: f.name })
    }
    for (const list of await Promise.all(dirJobs)) collected.push(...list)
    // Last-resort fallback when neither items nor entries were available.
    if (collected.length === 0) {
      for (const f of Array.from(e.dataTransfer.files ?? [])) {
        collected.push({ file: f, relpath: f.name })
      }
    }
    if (collected.length) await stageFromInputs(collected)
  }

  const removeStaged = (id: string) => setStaged((s) => s.filter((x) => x.id !== id))
  const clearStaged = () => setStaged([])

  const submitImport = async () => {
    const list = staged()
    if (list.length === 0) {
      setImportError("请先选择 SKILL.md 文件")
      return
    }
    setImporting(true)
    setImportError("")
    try {
      const current = server.current
      if (!current) throw new Error("无可用服务器")
      const headers: Record<string, string> = { "Content-Type": "application/json" }
      if (current.http.password) {
        headers["Authorization"] = basicAuth(current.http.username ?? "hivehack", current.http.password)
      }
      const res = await fetch(`${current.http.url}/skill/upload`, {
        method: "POST",
        headers,
        body: JSON.stringify({
          files: list.map((f) => ({
            filename: f.folder ? `${f.folder}/${f.name}` : f.name,
            content: f.content,
            // Only include assets when there are any — keeps the request
            // identical to the legacy single-file format for plain uploads.
            ...(f.assets && f.assets.length > 0 ? { assets: f.assets } : {}),
          })),
        }),
      })
      if (!res.ok) {
        const text = await res.text().catch(() => "")
        throw new Error(`服务器返回 ${res.status}：${text || res.statusText}`)
      }
      const data = (await res.json()) as {
        installed?: string[]
        skipped?: Array<{ filename: string; reason: string }>
      }
      const installed = data.installed ?? []
      const skipped = data.skipped ?? []
      if (installed.length > 0) {
        showToast({
          variant: "success",
          title: `已导入 ${installed.length} 项技能`,
          description: installed.join(", "),
        })
      }
      if (skipped.length > 0) {
        showToast({
          variant: "error",
          title: `跳过 ${skipped.length} 个文件`,
          description: skipped.map((x) => `${x.filename}：${x.reason}`).join("\n"),
        })
      }
      if (installed.length === 0 && skipped.length === 0) {
        showToast({ variant: "error", title: "未安装任何技能", description: "请检查文件内容是否为标准 SKILL.md" })
      }
      setShowImport(false)
      setStaged([])
      await refresh()
    } catch (e) {
      setImportError(e instanceof Error ? e.message : String(e))
    } finally {
      setImporting(false)
    }
  }

  const toggleDetail = (name: string) => {
    if (detail() === name) {
      setDetail(null)
      setDetailContent(null)
      return
    }
    setDetail(name)
    setDetailContent(null)
    setDetailLoading(true)
    sdk.client.skill
      .get({ name })
      .then((x) => {
        if (detail() !== name) return
        setDetailContent((x.data as { content?: string } | null)?.content ?? null)
      })
      .catch(() => {})
      .finally(() => setDetailLoading(false))
  }

  const selectAll = () => {
    setSelectedSource(null)
    setSelectedGroup(null)
    setSelectedCategory(null)
  }
  const selectSource = (s: SkillSource) => {
    // Clicking the same source toggles back to "all".
    setSelectedSource((prev) => (prev === s ? null : s))
    setSelectedGroup(null)
    setSelectedCategory(null)
  }
  const selectGroup = (g: GroupNode) => {
    setSelectedGroup(g.id)
    setSelectedCategory(null)
    setExpandedGroups((prev) => ({ ...prev, [g.id]: true }))
  }
  const selectCategory = (g: GroupNode, c: CategoryNode) => {
    setSelectedGroup(g.id)
    setSelectedCategory(c.id)
  }
  const toggleGroupExpand = (id: string) =>
    setExpandedGroups((prev) => ({ ...prev, [id]: !prev[id] }))

  const initialLoading = createMemo(() => (skills.loading && skills.latest === undefined) || (config.loading && config.latest === undefined))

  return (
    <div class="flex flex-col h-full overflow-hidden">
      {/* Hidden file input — triggered by the dropzone or the toolbar button */}
      <input
        ref={(el) => (fileInputRef = el)}
        type="file"
        accept=".md,.markdown,text/markdown,text/plain"
        multiple
        class="hidden"
        onChange={onPickFiles}
      />
      {/* Hidden folder picker — webkitdirectory tells Chromium/Electron to
          open the OS directory chooser. The browser then yields every file
          under the picked tree with `webkitRelativePath` populated, which
          our group logic uses to detect SKILL.md + sibling assets. */}
      <input
        ref={(el) => {
          folderInputRef = el
          // Non-standard attributes — TS lib.dom doesn't include them, but
          // Electron/Chrome support them. Set them imperatively after mount
          // so the JSX prop typing isn't violated.
          el.setAttribute("webkitdirectory", "")
          el.setAttribute("directory", "")
        }}
        type="file"
        multiple
        class="hidden"
        onChange={onPickFiles}
      />

      <Show when={initialLoading()}>
        <div class="flex-1 min-h-0 flex flex-col items-center justify-center gap-4 text-text-base">
          <Spinner class="size-10 text-icon-brand-base" />
          <div class="flex flex-col items-center gap-1">
            <span class="text-14-medium text-text-strong">正在扫描技能库</span>
            <span class="text-12-regular text-text-weaker">读取本地技能与远程缓存…</span>
          </div>
        </div>
      </Show>

      <Show when={!initialLoading()}>
      {/* Toolbar */}
      <div class="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-8 py-3 border-b border-border-weak-base">
        <div class="flex items-center gap-2 text-12-regular">
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-surface-raised-base border border-border-weak-base">
            <span class="text-text-weaker">共</span>
            <span class="text-text-strong font-semibold tabular-nums">{allSkills().length}</span>
            <span class="text-text-weaker">项</span>
          </span>
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-icon-success-base/10 border border-icon-success-base/20">
            <span class="size-1.5 rounded-full bg-icon-success-base" />
            <span class="text-icon-success-base font-medium tabular-nums">{enabledCount()}</span>
            <span class="text-icon-success-base/80">启用</span>
          </span>
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-surface-raised-base border border-border-weak-base">
            <span class="size-1.5 rounded-full bg-icon-weaker" />
            <span class="text-text-weak font-medium tabular-nums">{disabledCount()}</span>
            <span class="text-text-weaker">禁用</span>
          </span>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <Button
            variant="ghost"
            size="small"
            onClick={() => setAnalyticsExpanded(!analyticsExpanded())}
          >
            <Icon name={analyticsExpanded() ? "chevron-down" : "chevron-right"} size="small" />
            <span>{analyticsExpanded() ? "收起统计" : "统计概览"}</span>
          </Button>

          <Button variant="primary" size="small" onClick={() => setShowImport((v) => !v)}>
            <Icon name="plus-small" size="small" />
            <span>导入 SKILL.md</span>
          </Button>
        </div>
      </div>

      <Show when={analyticsExpanded()}>
        <SkillAnalyticsPanel data={analyticsData()} refetch={refetchAnalytics} loading={analyticsData.loading} />
      </Show>

      <Show when={showImport()}>
        <div class="shrink-0 mx-4 sm:mx-8 mt-3 rounded-lg border border-border-base bg-surface-raised-base p-4 flex flex-col gap-3">
          <div class="flex items-start justify-between gap-3">
            <div class="flex flex-col gap-0.5">
              <div class="text-13-medium text-text-strong">从本地导入 SKILL.md</div>
              <div class="text-11-regular text-text-weaker">
                选择或拖入符合标准的 SKILL.md 文件（Frontmatter 必须包含 <code class="px-1 py-0.5 rounded bg-surface-inset-base">name</code> 与 <code class="px-1 py-0.5 rounded bg-surface-inset-base">description</code>）。文件会复制到本地缓存目录。
              </div>
            </div>
            <IconButton
              icon="close-small"
              variant="ghost"
              size="small"
              aria-label="关闭导入面板"
              disabled={importing()}
              onClick={() => {
                setShowImport(false)
                clearStaged()
                setImportError("")
              }}
            />
          </div>

          {/* Dropzone — accepts both single .md files AND whole skill
              folders. Drag-in uses webkitGetAsEntry to walk dir trees;
              click triggers the plain file picker. The "选择文件夹" button
              switches to the OS directory chooser. */}
          <div
            role="button"
            tabindex="0"
            class="flex flex-col items-center justify-center gap-2 rounded-lg border border-dashed px-6 py-7 text-text-weak transition-colors cursor-pointer"
            classList={{
              "border-border-interactive-base bg-surface-interactive-base/40": dragOver(),
              "border-border-weak-base bg-surface-inset-base hover:border-border-base hover:bg-surface-base-hover": !dragOver(),
            }}
            onClick={() => fileInputRef?.click()}
            onKeyDown={(e) => {
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault()
                fileInputRef?.click()
              }
            }}
            onDragEnter={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragOver={(e) => {
              e.preventDefault()
              setDragOver(true)
            }}
            onDragLeave={(e) => {
              e.preventDefault()
              setDragOver(false)
            }}
            onDrop={onDrop}
          >
            <Icon name="plus-small" size="large" />
            <div class="text-13-medium text-text-strong">
              点击选择文件 · 或拖入 SKILL.md 文件 / 整个技能文件夹
            </div>
            <div class="text-11-regular text-text-weaker">
              支持批量导入 · 文件夹中的 SKILL.md 会连同同目录附件一并导入
            </div>
            {/* The wrapping div absorbs the click so the inner buttons don't
                also trigger the outer dropzone's onClick (which opens the
                plain file picker). */}
            <div class="flex items-center gap-2 mt-1" onClick={(e) => e.stopPropagation()}>
              <Button variant="ghost" size="small" onClick={() => fileInputRef?.click()}>
                <Icon name="checklist" size="small" />
                <span>选择文件</span>
              </Button>
              <Button variant="ghost" size="small" onClick={() => folderInputRef?.click()}>
                <Icon name="folder" size="small" />
                <span>选择文件夹</span>
              </Button>
            </div>
          </div>

          {/* Staged file list */}
          <Show when={staged().length > 0}>
            <div class="flex flex-col gap-1.5">
              <div class="flex items-center justify-between">
                <div class="text-11-medium text-text-weaker uppercase tracking-wider">
                  已选择 {staged().length} 个文件
                </div>
                <Button variant="ghost" size="small" disabled={importing()} onClick={clearStaged}>
                  全部清除
                </Button>
              </div>
              <ul class="flex flex-col divide-y divide-border-weak-base bg-surface-inset-base rounded border border-border-weak-base max-h-44 overflow-y-auto">
                <For each={staged()}>
                  {(f) => {
                    const assetCount = () => f.assets?.length ?? 0
                    const assetBytes = () =>
                      (f.assets ?? []).reduce(
                        (n, a) =>
                          n + (a.encoding === "base64"
                            ? Math.floor((a.content.length * 3) / 4)
                            : a.content.length),
                        0,
                      )
                    return (
                      <li class="flex items-center gap-3 px-3 py-1.5">
                        <Icon name={f.folder ? "folder" : "checklist"} size="small" />
                        <div class="flex flex-col min-w-0 flex-1">
                          <span class="text-12-regular text-text-strong truncate">
                            <Show when={f.folder} fallback={f.name}>
                              <span class="text-text-interactive-base">{f.folder}</span>
                              <span class="text-text-weaker"> / </span>
                              <span>{f.name}</span>
                            </Show>
                          </span>
                          <span class="text-10-regular text-text-weaker">
                            {(f.size / 1024).toFixed(1)} KB · {f.content.split("\n").length} 行
                            <Show when={assetCount() > 0}>
                              {" · "}
                              <span class="text-text-interactive-base">
                                附件 {assetCount()} · {(assetBytes() / 1024).toFixed(1)} KB
                              </span>
                            </Show>
                          </span>
                        </div>
                        <IconButton
                          icon="close-small"
                          variant="ghost"
                          size="small"
                          disabled={importing()}
                          aria-label="移除"
                          onClick={() => removeStaged(f.id)}
                        />
                      </li>
                    )
                  }}
                </For>
              </ul>
            </div>
          </Show>

          <div class="flex items-center justify-end gap-2">
            <Button
              variant="ghost"
              size="small"
              disabled={importing()}
              onClick={() => {
                setShowImport(false)
                clearStaged()
                setImportError("")
              }}
            >
              取消
            </Button>
            <Button
              variant="primary"
              size="small"
              disabled={importing() || staged().length === 0}
              onClick={submitImport}
            >
              <Show when={importing()} fallback={<span>导入 {staged().length || ""} 个文件</span>}>
                <Spinner />
                <span>导入中…</span>
              </Show>
            </Button>
          </div>
          <Show when={importError()}>
            <div class="text-12-regular text-icon-critical-base">{importError()}</div>
          </Show>
        </div>
      </Show>

      {/* Master-Detail body */}
      <div class="flex-1 min-h-0 flex">
        {/* Left: category tree */}
        <aside class="hidden md:flex flex-col w-64 lg:w-72 shrink-0 border-r border-border-weak-base overflow-y-auto">
          <div class="px-3 pt-3 pb-2 text-11-medium text-text-weaker uppercase tracking-wider">来源</div>
          <button
            type="button"
            class="mx-2 flex items-center justify-between px-3 py-2 text-13-regular rounded transition-colors text-left"
            classList={{
              "bg-surface-interactive-base text-text-interactive-base":
                !selectedSource() && !selectedGroup() && !selectedCategory(),
              "hover:bg-surface-base-hover text-text-base":
                !!(selectedSource() || selectedGroup() || selectedCategory()),
            }}
            onClick={selectAll}
          >
            <span class="flex items-center gap-2">
              <Icon name="checklist" size="small" />
              <span>全部技能</span>
            </span>
            <span class="text-11-regular text-text-weaker">{allSkills().length}</span>
          </button>
          <button
            type="button"
            class="mx-2 flex items-center justify-between px-3 py-2 text-13-regular rounded transition-colors text-left"
            classList={{
              "bg-surface-interactive-base text-text-interactive-base":
                selectedSource() === "builtin" && !selectedGroup() && !selectedCategory(),
              "hover:bg-surface-base-hover text-text-base":
                !(selectedSource() === "builtin" && !selectedGroup() && !selectedCategory()),
            }}
            onClick={() => selectSource("builtin")}
          >
            <span class="flex items-center gap-2">
              <Icon name="checklist" size="small" />
              <span>内置技能</span>
            </span>
            <span class="text-11-regular text-text-weaker">{builtinCount()}</span>
          </button>
          <button
            type="button"
            class="mx-2 flex items-center justify-between px-3 py-2 text-13-regular rounded transition-colors text-left"
            classList={{
              "bg-surface-interactive-base text-text-interactive-base":
                selectedSource() === "external" && !selectedGroup() && !selectedCategory(),
              "hover:bg-surface-base-hover text-text-base":
                !(selectedSource() === "external" && !selectedGroup() && !selectedCategory()),
            }}
            onClick={() => selectSource("external")}
          >
            <span class="flex items-center gap-2">
              <Icon name="checklist" size="small" />
              <span>外部技能</span>
              <span class="text-10-regular text-text-weaker">(导入)</span>
            </span>
            <span class="text-11-regular text-text-weaker">{externalCount()}</span>
          </button>

          <div class="mx-3 mt-3 mb-1 border-t border-border-weak-base" />
          <div class="px-3 pb-2 text-11-medium text-text-weaker uppercase tracking-wider">分类</div>

          <div class="flex flex-col gap-0.5 mt-2 pb-3">
            <For each={groups()}>
              {(g) => {
                const expanded = () => !!expandedGroups()[g.id]
                const groupActive = () => selectedGroup() === g.id && !selectedCategory()
                return (
                  <div class="flex flex-col">
                    <div
                      class="mx-2 flex items-center gap-1 rounded transition-colors"
                      classList={{
                        "bg-surface-interactive-base": groupActive(),
                        "hover:bg-surface-base-hover": !groupActive(),
                      }}
                    >
                      <button
                        type="button"
                        class="size-7 flex items-center justify-center text-text-weaker"
                        aria-label={expanded() ? "收起" : "展开"}
                        onClick={() => toggleGroupExpand(g.id)}
                      >
                        <span
                          class="text-[10px] inline-block transition-transform"
                          style={{ transform: expanded() ? "rotate(90deg)" : "rotate(0deg)" }}
                        >
                          {"\u25B6"}
                        </span>
                      </button>
                      <button
                        type="button"
                        class="flex-1 flex items-center justify-between gap-2 px-1 py-1.5 text-13-regular text-left"
                        classList={{
                          "text-text-interactive-base font-medium": groupActive(),
                          "text-text-base": !groupActive(),
                        }}
                        onClick={() => selectGroup(g)}
                      >
                        <span class="truncate">{g.label}</span>
                        <span class="text-11-regular text-text-weaker">{g.total}</span>
                      </button>
                    </div>
                    <Show when={expanded()}>
                      <div class="mx-2 ml-7 flex flex-col gap-px">
                        <For each={g.categories}>
                          {(c) => {
                            const active = () => selectedCategory() === c.id
                            return (
                              <button
                                type="button"
                                class="flex items-center justify-between gap-2 px-2.5 py-1 text-12-regular rounded text-left capitalize"
                                classList={{
                                  "bg-surface-interactive-base text-text-interactive-base": active(),
                                  "hover:bg-surface-base-hover text-text-weak": !active(),
                                }}
                                onClick={() => selectCategory(g, c)}
                              >
                                <span class="truncate">{c.label}</span>
                                <span class="text-11-regular text-text-weaker">{c.total}</span>
                              </button>
                            )
                          }}
                        </For>
                      </div>
                    </Show>
                  </div>
                )
              }}
            </For>
          </div>
        </aside>

        {/* Right: list */}
        <section class="flex-1 min-w-0 flex flex-col overflow-hidden">
          {/* Mobile category select */}
          <div class="md:hidden px-4 pt-3">
            <select
              class="w-full px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded"
              value={selectedCategory() ?? selectedGroup() ?? "__all__"}
              onChange={(e) => {
                const v = e.currentTarget.value
                if (v === "__all__") {
                  selectAll()
                  return
                }
                // Try to find as category first
                for (const g of groups()) {
                  if (v === g.id) {
                    selectGroup(g)
                    return
                  }
                  for (const c of g.categories) {
                    if (v === `${g.id}::${c.id}`) {
                      selectCategory(g, c)
                      return
                    }
                  }
                }
              }}
            >
              <option value="__all__">全部技能 ({allSkills().length})</option>
              <For each={groups()}>
                {(g) => (
                  <>
                    <option value={g.id}>
                      {g.label} ({g.total})
                    </option>
                    <For each={g.categories}>
                      {(c) => (
                        <option value={`${g.id}::${c.id}`}>
                          &nbsp;&nbsp;{c.label} ({c.total})
                        </option>
                      )}
                    </For>
                  </>
                )}
              </For>
            </select>
          </div>

          {/* Toolbar */}
          <div class="shrink-0 px-4 sm:px-6 pt-3 pb-2 flex flex-col gap-2">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-14-medium text-text-strong mr-1 capitalize">{selectionLabel()}</h3>
              <span class="text-11-regular text-text-weaker">{filtered().length} 项</span>
            </div>
            <div class="flex flex-wrap items-center gap-2">
              <input
                type="text"
                placeholder="搜索名称 / 描述 / OWASP 编号…"
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
                class="flex-1 min-w-[180px] px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong placeholder:text-text-weaker"
              />
            </div>
          </div>

          {/* List */}
          <div class="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 pb-10">
            <Switch>
              <Match when={skills.loading && allSkills().length === 0}>
                <div class="flex items-center justify-center py-12 text-13-regular text-text-weak">
                  {language.t("common.loading.ellipsis")}
                </div>
              </Match>
              <Match when={filtered().length === 0}>
                <div class="flex flex-col items-center gap-2 py-12 text-text-weaker">
                  <Icon name="checklist" size="large" />
                  <span class="text-13-regular">未匹配到技能</span>
                </div>
              </Match>
              <Match when={true}>
                <ul class="flex flex-col divide-y divide-border-weak-base bg-surface-raised-base rounded-lg overflow-hidden">
                  <For each={filtered().slice(0, shown())}>
                    {(s) => {
                      const disabled = () => isDisabled(s.name)
                      const cached = () => isCached(s)
                      const src = () => sourceOf(s)
                      const rowBusy = () => busy() === s.name
                      const expanded = () => detail() === s.name
                      return (
                        <li class="flex flex-col">
                          <div
                            class="flex items-center gap-3 px-4 py-2.5 group"
                            classList={{
                              "bg-surface-dimmer/30": expanded(),
                              "opacity-60": disabled(),
                            }}
                          >
                            <button
                              type="button"
                              class="flex items-center gap-3 min-w-0 flex-1 text-left cursor-pointer"
                              onClick={() => toggleDetail(s.name)}
                            >
                              <span class="size-1.5 rounded-full shrink-0 bg-icon-weak" />
                              <div class="flex flex-col min-w-0 flex-1">
                                <div class="flex items-center gap-2 min-w-0">
                                  <span class="text-13-regular text-text-strong truncate">{s.name}</span>
                                  <Show when={s.owasp_id}>
                                    <span class="shrink-0 px-1.5 py-0.5 rounded bg-surface-raised-stronger text-10-regular text-text-weak">
                                      {s.owasp_id}
                                    </span>
                                  </Show>
                                  <Show when={disabled()}>
                                    <span class="shrink-0 px-1.5 py-0.5 rounded bg-surface-raised-stronger text-10-regular text-text-weaker">
                                      已禁用
                                    </span>
                                  </Show>
                                  <span
                                    class="shrink-0 px-1.5 py-0.5 rounded text-10-regular"
                                    classList={{
                                      "bg-surface-info-base text-icon-info-base": src() === "external",
                                      "bg-surface-raised-stronger text-text-weak": src() === "builtin",
                                    }}
                                  >
                                    {src() === "external" ? "外部" : "内置"}
                                  </span>
                                </div>
                                <span class="text-11-regular text-text-weaker truncate">{s.description}</span>
                              </div>
                            </button>
                            <div class="flex items-center gap-1 shrink-0 opacity-60 group-hover:opacity-100 transition-opacity">
                              <IconButton
                                icon={disabled() ? "circle-ban-sign" : "circle-check"}
                                variant="ghost"
                                size="small"
                                disabled={rowBusy()}
                                aria-label={disabled() ? "启用" : "禁用"}
                                onClick={() => toggleEnabled(s)}
                              />
                              <IconButton
                                icon="trash"
                                variant="ghost"
                                size="small"
                                disabled={rowBusy() || !cached()}
                                aria-label={cached() ? "删除" : "内置技能不可删除"}
                                onClick={() => removeSkill(s)}
                              />
                            </div>
                          </div>
                          <Show when={expanded()}>
                            <div class="px-6 pb-4 bg-surface-inset-base text-11-regular">
                              <Show when={s.category}>
                                <div class="flex flex-wrap gap-x-3 gap-y-1 text-text-weak my-2">
                                  <span class="capitalize">{formatCategoryName(s.category!)}</span>
                                </div>
                              </Show>
                              <Show when={s.tech_stack?.length}>
                                <div class="flex flex-wrap gap-1 mb-2">
                                  <For each={s.tech_stack}>
                                    {(t) => (
                                      <span class="px-1.5 py-0.5 rounded bg-surface-dimmer-base text-10-regular text-text-weak">
                                        {t}
                                      </span>
                                    )}
                                  </For>
                                </div>
                              </Show>
                              <Show when={s.cwe_ids?.length}>
                                <div class="flex flex-wrap gap-1 mb-2">
                                  <For each={s.cwe_ids}>
                                    {(c) => (
                                      <span class="px-1.5 py-0.5 rounded bg-surface-dimmer-base text-10-regular text-text-weak">
                                        {c}
                                      </span>
                                    )}
                                  </For>
                                </div>
                              </Show>
                              <Show when={detailLoading()}>
                                <div class="text-text-weaker">加载中…</div>
                              </Show>
                              <Show when={detailContent()}>
                                <div class="mt-1 text-text-base whitespace-pre-wrap break-words text-11-regular leading-relaxed max-h-[320px] overflow-y-auto">
                                  {detailContent()}
                                </div>
                              </Show>
                            </div>
                          </Show>
                        </li>
                      )
                    }}
                  </For>
                </ul>
                <Show when={filtered().length > shown()}>
                  <div class="flex items-center justify-center py-4">
                    <Button variant="ghost" size="small" onClick={() => setShown((n) => n + PAGE_SIZE)}>
                      加载更多（剩 {filtered().length - shown()} 项）
                    </Button>
                  </div>
                </Show>
              </Match>
            </Switch>
          </div>
        </section>
      </div>
      </Show>
    </div>
  )
}

function SummaryChip(props: { label: string; value: number | string; hint?: string; accent?: string }) {
  return (
    <div class="bg-surface-raised-base px-4 py-2.5 flex flex-col gap-0.5">
      <span class="text-11-regular text-text-weaker">{props.label}</span>
      <div class="flex items-baseline gap-1.5">
        <span
          class="text-[20px] font-bold tracking-tight leading-none"
          style={props.accent ? { color: props.accent } : undefined}
        >
          {props.value}
        </span>
        <Show when={props.hint}>
          <span class="text-11-regular text-text-weaker truncate">{props.hint}</span>
        </Show>
      </div>
    </div>
  )
}

function SkillAnalyticsPanel(props: {
  data: {
    skillStats: SkillStat[]
    sessionStats: SessionStat[]
    totalCallsSum: number
    uniqueSkillsInvoked: number
    coveredSessions: number
  } | undefined
  refetch: () => void
  loading: boolean
}) {
  const [activeTab, setActiveTab] = createSignal<"skills" | "sessions">("skills")

  // Local signals to track active item selection for nested detail display.
  // Defaults to the first item once loaded.
  const [selectedSkill, setSelectedSkill] = createSignal<string | null>(null)
  const [selectedSession, setSelectedSession] = createSignal<string | null>(null)

  // Reactive computed value to always get a valid active skill or session
  const activeSkillName = () => selectedSkill() || props.data?.skillStats[0]?.skillName
  const activeSessionId = () => selectedSession() || props.data?.sessionStats[0]?.sessionId

  return (
    <div class="shrink-0 mx-4 sm:mx-8 mt-3 rounded-lg border border-border-weak-base bg-surface-raised-base flex flex-col overflow-hidden">
      {/* Summary Counters */}
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border-weak-base rounded-t-lg overflow-hidden border-b border-border-weak-base">
        <SummaryChip
          label="SKILL 总调用次数"
          value={props.loading ? "..." : props.data?.totalCallsSum ?? 0}
          hint="跨所有会话累计"
        />
        <SummaryChip
          label="已调用技能数"
          value={props.loading ? "..." : props.data?.uniqueSkillsInvoked ?? 0}
          hint="占全部可用技能占比"
          accent="var(--text-interactive-base)"
        />
        <SummaryChip
          label="覆盖会话数"
          value={props.loading ? "..." : props.data?.coveredSessions ?? 0}
          hint="曾调用过技能的会话"
          accent="var(--text-interactive-base)"
        />
        <SummaryChip
          label="最活跃安全技能"
          value={props.loading ? "..." : props.data?.skillStats[0]?.skillName ?? "无"}
          hint={props.loading ? "" : props.data?.skillStats[0] ? `调用 ${props.data.skillStats[0].totalCalls} 次` : "无"}
          accent="var(--icon-success-base)"
        />
      </div>

      <div class="flex flex-col p-4 gap-3 bg-surface-raised-base">
        {/* Tab Switcher & Refresh Button */}
        <div class="flex items-center justify-between border-b border-border-weak-base pb-2">
          <div class="flex items-center gap-1.5">
            <button
              type="button"
              class="px-2.5 py-1 text-12-medium rounded transition-colors cursor-pointer font-medium"
              classList={{
                "bg-surface-interactive-base text-text-interactive-base": activeTab() === "skills",
                "text-text-weak hover:text-text-base hover:bg-surface-base-hover": activeTab() !== "skills",
              }}
              onClick={() => setActiveTab("skills")}
            >
              按 SKILL 统计
            </button>
            <button
              type="button"
              class="px-2.5 py-1 text-12-medium rounded transition-colors cursor-pointer font-medium"
              classList={{
                "bg-surface-interactive-base text-text-interactive-base": activeTab() === "sessions",
                "text-text-weak hover:text-text-base hover:bg-surface-base-hover": activeTab() !== "sessions",
              }}
              onClick={() => setActiveTab("sessions")}
            >
              按 会话 统计
            </button>
          </div>

          <Button variant="ghost" size="small" onClick={() => props.refetch()} disabled={props.loading}>
            <Show when={props.loading} fallback={<Icon name="check-small" size="small" />}>
              <Spinner />
            </Show>
            <span class="text-11-medium ml-1">刷新数据</span>
          </Button>
        </div>

        {/* Loading State */}
        <Show when={props.loading}>
          <div class="flex flex-col items-center justify-center py-10 gap-2">
            <Spinner />
            <span class="text-12-regular text-text-weaker">正在从所有历史会话中提取并汇总技能调用数据...</span>
          </div>
        </Show>

        {/* Empty State */}
        <Show when={!props.loading && (!props.data || props.data.totalCallsSum === 0)}>
          <div class="flex flex-col items-center justify-center py-12 text-text-weaker gap-2">
            <Icon name="circle-ban-sign" size="large" />
            <span class="text-13-medium">暂无 SKILL 调用记录</span>
            <span class="text-11-regular">在任意渗透会话中调用安全技能后，统计概览将会自动呈现。</span>
          </div>
        </Show>

        {/* Dynamic Dual-Column Stats Grid */}
        <Show when={!props.loading && props.data && props.data.totalCallsSum > 0}>
          <div class="grid grid-cols-1 md:grid-cols-2 gap-4 h-[260px] min-h-0">
            {/* Left Column: Aggregated list (with scroll) */}
            <div class="border border-border-weak-base rounded bg-surface-inset-base flex flex-col min-h-0 overflow-y-auto">
              <Show when={activeTab() === "skills"}>
                <div class="shrink-0 p-2 border-b border-border-weak-base text-[11px] font-bold text-text-weaker bg-surface-raised-base flex justify-between">
                  <span>技能名称</span>
                  <span>调用总频次</span>
                </div>
                <div class="flex flex-col">
                  <For each={props.data!.skillStats}>
                    {(stat) => (
                      <button
                        type="button"
                        class="px-3 py-2 flex items-center justify-between text-left text-12-regular border-b border-border-weak-base/50 transition-colors hover:bg-surface-base-hover cursor-pointer w-full"
                        classList={{
                          "bg-surface-interactive-base/20 font-semibold border-l-2 border-l-border-interactive-base": activeSkillName() === stat.skillName
                        }}
                        onClick={() => {
                          setSelectedSkill(stat.skillName)
                          setSelectedSession(null)
                        }}
                      >
                        <span class="text-text-base truncate max-w-[200px]">{stat.skillName}</span>
                        <div class="flex items-center gap-2">
                          <div class="w-24 h-1.5 rounded-full bg-border-weak-base overflow-hidden hidden sm:block">
                            <div
                              class="h-full rounded-full bg-border-interactive-base"
                              style={{ width: `${Math.round((stat.totalCalls / props.data!.skillStats[0].totalCalls) * 100)}%` }}
                            />
                          </div>
                          <span class="text-text-strong font-medium tabular-nums min-w-[36px] text-right">{stat.totalCalls} 次</span>
                        </div>
                      </button>
                    )}
                  </For>
                </div>
              </Show>

              <Show when={activeTab() === "sessions"}>
                <div class="shrink-0 p-2 border-b border-border-weak-base text-[11px] font-bold text-text-weaker bg-surface-raised-base flex justify-between">
                  <span>会话标题 / 项目</span>
                  <span>调用技能总数</span>
                </div>
                <div class="flex flex-col">
                  <For each={props.data!.sessionStats}>
                    {(stat) => (
                      <button
                        type="button"
                        class="px-3 py-2 flex flex-col text-left text-12-regular border-b border-border-weak-base/50 transition-colors hover:bg-surface-base-hover cursor-pointer w-full gap-0.5"
                        classList={{
                          "bg-surface-interactive-base/20 font-semibold border-l-2 border-l-border-interactive-base": activeSessionId() === stat.sessionId
                        }}
                        onClick={() => {
                          setSelectedSession(stat.sessionId)
                          setSelectedSkill(null)
                        }}
                      >
                        <div class="flex items-center justify-between">
                          <span class="text-text-base truncate max-w-[200px]">{stat.sessionTitle}</span>
                          <span class="text-text-strong font-medium tabular-nums shrink-0">{stat.totalCalls} 次</span>
                        </div>
                        <span class="text-[10px] text-text-weaker truncate">{stat.projectName} · {stat.sessionId.slice(0, 8)}</span>
                      </button>
                    )}
                  </For>
                </div>
              </Show>
            </div>

            {/* Right Column: Detailed Drilldown (with scroll) */}
            <div class="border border-border-weak-base rounded bg-surface-inset-base flex flex-col min-h-0 overflow-y-auto p-3 gap-2">
              <Show when={activeTab() === "skills"}>
                {(() => {
                  const currentStat = () => props.data!.skillStats.find(s => s.skillName === activeSkillName())
                  return (
                    <Show when={currentStat()} fallback={<div class="text-center py-6 text-text-weaker text-12-regular">未选择技能</div>}>
                      <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between border-b border-border-weak-base/50 pb-1.5">
                          <span class="text-12-medium text-text-strong">技能: <span class="text-text-interactive-base font-semibold">{activeSkillName()}</span></span>
                          <span class="text-[10px] text-text-weaker">在 {currentStat()!.sessions.length} 个会话中被调用</span>
                        </div>
                        <div class="flex flex-col gap-1.5">
                          <For each={currentStat()!.sessions}>
                            {(sess) => (
                              <div class="flex items-center justify-between p-2 rounded bg-surface-raised-base/50 text-11-regular border border-border-weak-base/30">
                                <div class="flex flex-col gap-0.5 min-w-0">
                                  <span class="text-text-base font-medium truncate max-w-[200px]">{sess.sessionTitle}</span>
                                  <span class="text-[10px] text-text-weaker truncate">{sess.projectName}</span>
                                </div>
                                <span class="text-text-strong font-medium shrink-0 bg-surface-interactive-base/10 px-1.5 py-0.5 rounded text-text-interactive-base tabular-nums">{sess.count} 次</span>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>
                  )
                })()}
              </Show>

              <Show when={activeTab() === "sessions"}>
                {(() => {
                  const currentStat = () => props.data!.sessionStats.find(s => s.sessionId === activeSessionId())
                  return (
                    <Show when={currentStat()} fallback={<div class="text-center py-6 text-text-weaker text-12-regular">未选择会话</div>}>
                      <div class="flex flex-col gap-2">
                        <div class="flex items-center justify-between border-b border-border-weak-base/50 pb-1.5">
                          <span class="text-12-medium text-text-strong">会话: <span class="text-text-interactive-base font-semibold truncate max-w-[150px] inline-block align-bottom">{currentStat()!.sessionTitle}</span></span>
                          <span class="text-[10px] text-text-weaker">调用了 {currentStat()!.skills.length} 种不同技能</span>
                        </div>
                        <div class="flex flex-col gap-1.5">
                          <For each={currentStat()!.skills}>
                            {(sk) => (
                              <div class="flex items-center justify-between p-2 rounded bg-surface-raised-base/50 text-11-regular border border-border-weak-base/30">
                                <span class="text-text-base font-medium truncate max-w-[200px]">{sk.skillName}</span>
                                <span class="text-text-strong font-medium shrink-0 bg-surface-interactive-base/10 px-1.5 py-0.5 rounded text-text-interactive-base tabular-nums">{sk.count} 次</span>
                              </div>
                            )}
                          </For>
                        </div>
                      </div>
                    </Show>
                  )
                })()}
              </Show>
            </div>
          </div>
        </Show>
      </div>
    </div>
  )
}
