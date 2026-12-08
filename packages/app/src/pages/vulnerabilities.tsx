import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  onMount,
} from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { DateTime } from "luxon"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { Dialog } from "@hivehack-io/ui/dialog"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { ContextMenu } from "@hivehack-io/ui/context-menu"
import { base64Encode } from "@hivehack-io/util/encode"
import type { JSX } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"
import { buildVulnMarkdown, buildVulnReportHtml } from "@/utils/vuln-report"
import { useMarked, vulnMarkKey } from "@/utils/vuln-marked"

type Severity = "critical" | "high" | "medium" | "low" | "info"
type Status = "open" | "fixed" | "ignored"

type Vuln = {
  id?: string
  severity: Severity
  title: string
  description: string
  cwe_id?: string
  file?: string
  line_start?: number
  line_end?: number
  steps_to_reproduce?: string
  business_impact?: string
  recommendation?: string
  poc?: string
  endpoint?: string
  attack_vector?: string
  status: Status
  message_id?: string
  time?: { created: number; updated: number }
}

type SessionInfo = {
  id: string
  title?: string
  parentID?: string
  time: { created: number; updated: number; archived?: number }
}

type Row = {
  // Stable top-level key for `reconcile({ key: "_id" })`. Format:
  //   sessionID|vuln.id            — normal case (id is unique per session)
  //   sessionID|t:title|f:file     — fallback when backend omitted id
  _id: string
  vuln: Vuln
  sessionID: string
  sessionTitle: string
  directory: string
  projectName: string
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"]

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "严重",
  high: "高危",
  medium: "中危",
  low: "低危",
  info: "信息",
}

// Resolved as CSS values (var(...) or hex). Applied via `style` so they are
// not subject to Tailwind JIT pruning — the project theme strips the default
// `orange-*` palette, so writing `border-l-orange-500` simply produces no
// CSS rule and the "high" severity bar disappears.
const SEVERITY_BAR_CSS: Record<Severity, string> = {
  critical: "var(--icon-critical-base)",
  high: "#f97316", // tailwind orange-500
  medium: "var(--icon-warning-base)",
  low: "var(--icon-success-base)",
  info: "var(--border-base)",
}

const SEVERITY_TEXT_CSS: Record<Severity, string> = {
  critical: "var(--icon-critical-base)",
  high: "#f97316",
  medium: "var(--icon-warning-base)",
  low: "var(--icon-success-base)",
  info: "var(--text-weak)",
}

const SEVERITY_BADGE_STYLE: Record<Severity, { background: string; color: string }> = {
  critical: { background: "var(--surface-critical-base)", color: "var(--text-critical-base)" },
  high: { background: "rgba(249, 115, 22, 0.2)", color: "#f97316" },
  medium: { background: "var(--surface-warning-base)", color: "var(--text-warning-base)" },
  low: { background: "var(--surface-success-base)", color: "var(--icon-success-base)" },
  info: { background: "var(--surface-raised-stronger)", color: "var(--text-weak)" },
}

const STATUS_LABEL: Record<Status, string> = {
  open: "未修复",
  fixed: "已修复",
  ignored: "已忽略",
}

export default function VulnerabilitiesPage() {
  const sdk = useGlobalSDK()
  const layout = useLayout()
  const navigate = useNavigate()
  const dialog = useDialog()
  const server = useServer()

  const [marked, setMarked] = useMarked()
  const isMarked = (id: string) => marked[id] ?? false
  const toggleMark = (id: string) => setMarked(id, (prev) => !prev)

  // ── Reactive store of all rows (key by `_id`) ──
  // We deliberately avoid `createResource` here. Its `loading` flag flips on
  // every refetch and pulls the entire reactive subtree (filtered/stats/
  // For body) into a re-evaluation pass — hence the visible flicker even
  // when the underlying data is unchanged. Instead we keep a plain reactive
  // store and feed it via `reconcile({ key: "_id", merge: true })` which is
  // the official SolidJS primitive for fine-grained list diffing: unchanged
  // fields keep their proxy identity → no DOM churn.
  const [rows, setRows] = createStore<Row[]>([])
  const [loaded, setLoaded] = createSignal(false)
  const [refreshing, setRefreshing] = createSignal(false)
  let inflight: Promise<void> | null = null

  const fetchAll = async (): Promise<Row[]> => {
    const pr = await sdk.client.project.list().catch(() => null)
    type RawProject = { id?: string; worktree?: string; name?: string }
    const projects = ((pr?.data ?? []) as RawProject[]).filter(
      (p) => !!p.worktree && !p.worktree.includes("hivehack-test"),
    ) as Array<Required<Pick<RawProject, "worktree">> & RawProject>
    if (projects.length === 0) return []

    type ProjectMeta = { directory: string; projectName: string; sessions: SessionInfo[] }
    const projectMeta: ProjectMeta[] = await Promise.all(
      projects.map(async (p) => {
        const r = await sdk.client.session.list({ directory: p.worktree }).catch(() => null)
        const sessions = ((r?.data ?? []) as SessionInfo[]).filter(
          (s) => !s.parentID && !s.time?.archived,
        )
        const projectName = p.name || p.worktree.split(/[\\/]/).filter(Boolean).pop() || p.worktree
        return { directory: p.worktree, projectName, sessions }
      }),
    )

    const tasks: Array<{ meta: ProjectMeta; session: SessionInfo }> = []
    for (const meta of projectMeta) {
      for (const s of meta.sessions) tasks.push({ meta, session: s })
    }

    const concurrency = 6
    const out: Row[] = []
    let cursor = 0
    const worker = async () => {
      while (cursor < tasks.length) {
        const i = cursor++
        const { meta, session } = tasks[i]
        const r = await sdk.client.session
          .vulnerability({ sessionID: session.id, directory: meta.directory })
          .catch(() => null)
        const vulns = (r?.data ?? []) as Vuln[]
        for (const v of vulns) {
          out.push({
            _id: vulnMarkKey(session.id, v),
            vuln: v,
            sessionID: session.id,
            sessionTitle: session.title ?? "(未命名)",
            directory: meta.directory,
            projectName: meta.projectName,
          })
        }
      }
    }
    await Promise.all(Array.from({ length: concurrency }, worker))

    const order = (s: Severity) => SEVERITY_ORDER.indexOf(s)
    out.sort((a, b) => {
      const sd = order(a.vuln.severity) - order(b.vuln.severity)
      if (sd !== 0) return sd
      const at = a.vuln.time?.created ?? 0
      const bt = b.vuln.time?.created ?? 0
      return bt - at
    })
    return out
  }

  // Coalesces concurrent triggers (e.g. a burst of SSE events) into a single
  // in-flight request, preventing duplicate fans of session.* requests.
  const refresh = async (opts?: { silent?: boolean }) => {
    if (inflight) return inflight
    if (!opts?.silent) setRefreshing(true)
    inflight = (async () => {
      try {
        const fresh = await fetchAll()
        // reconcile diffs by `_id` and patches in place — fine-grained.
        setRows(reconcile(fresh, { key: "_id", merge: true }))
      } finally {
        setLoaded(true)
        setRefreshing(false)
        inflight = null
      }
    })()
    return inflight
  }

  // Coalesce SSE bursts: many vulnerability.updated events can arrive in
  // quick succession (one per row when an agent batch-writes). Schedule a
  // single silent refresh on the next tick.
  let pending: ReturnType<typeof setTimeout> | undefined
  const scheduleRefresh = () => {
    if (pending) return
    pending = setTimeout(() => {
      pending = undefined
      void refresh({ silent: true })
    }, 250)
  }

  // Ingest pipeline visibility. Polls /session/ingest/stats so the
  // operator can see "正在分析 N · 等待 M" instead of staring at a
  // frozen VULNERABILITIES (0) while proxy-agent + subagents chew
  // through captured requests. Numbers can be high during a hackbrowser
  // burst and settle back to 0 once the LLM pipeline drains.
  type IngestStat = { pending: number; inflight: number }
  const [ingestInflight, setIngestInflight] = createSignal(0)
  const [ingestPending, setIngestPending] = createSignal(0)
  const [ingestSessions, setIngestSessions] = createSignal(0)
  const [ingestUnreachable, setIngestUnreachable] = createSignal(false)
  const refreshIngestStats = async () => {
    const conn = server.current
    const headers: Record<string, string> = { Accept: "application/json" }
    if (conn?.http.password) {
      headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }
    try {
      const r = await fetch(`${sdk.url.replace(/\/+$/, "")}/session/ingest/stats`, { headers })
      if (!r.ok) {
        // 404 → server build doesn't expose the endpoint yet; stay quiet
        // rather than painting a bogus "unreachable" banner.
        if (r.status !== 404) setIngestUnreachable(true)
        return
      }
      setIngestUnreachable(false)
      const stats = (await r.json()) as Record<string, IngestStat>
      const keys = Object.keys(stats)
      let inflight = 0
      let pending = 0
      for (const k of keys) {
        inflight += stats[k]?.inflight ?? 0
        pending += stats[k]?.pending ?? 0
      }
      setIngestInflight(inflight)
      setIngestPending(pending)
      setIngestSessions(keys.length)
    } catch {
      setIngestUnreachable(true)
    }
  }

  onMount(() => {
    void refresh()
    void refreshIngestStats()
    const unsub = sdk.event.listen((e) => {
      const ev = e.details
      if (!ev || typeof ev !== "object") return
      const type = (ev as { type?: string }).type
      // Pick up writes from add / update / delete on any session.
      if (type === "vulnerability.updated") scheduleRefresh()
    })
    // Poll ingest stats every 2s. Cheap (in-memory snapshot on the
    // server) and only relevant when the pipeline is actively chewing,
    // which is typically short bursts during a hackbrowser crawl.
    const ingestTimer = setInterval(() => {
      void refreshIngestStats()
    }, 2000)
    onCleanup(() => {
      unsub()
      if (pending) clearTimeout(pending)
      clearInterval(ingestTimer)
    })
  })

  // Filters
  const [search, setSearch] = createSignal("")
  const [filterProject, setFilterProject] = createSignal("")
  const [filterSession, setFilterSession] = createSignal("")
  const [filterSeverity, setFilterSeverity] = createSignal<Severity | "">("")
  const [filterStatus, setFilterStatus] = createSignal<Status | "">("")
  const [filterTimeRange, setFilterTimeRange] = createSignal<string>("")
  const [mobileFiltersExpanded, setMobileFiltersExpanded] = createSignal(false)

  // Sorting
  type SortKey = "severity" | "title" | "project" | "cwe" | "status" | "time"
  const [sortKey, setSortKey] = createSignal<SortKey>("time")
  const [sortDir, setSortDir] = createSignal<"asc" | "desc">("desc")
  const STATUS_ORDER: Status[] = ["open", "fixed", "ignored"]
  const sortValue = (r: Row, key: SortKey): number | string => {
    switch (key) {
      case "severity":
        return SEVERITY_ORDER.indexOf(r.vuln.severity)
      case "title":
        return r.vuln.title.toLowerCase()
      case "project":
        return `${r.projectName}\u0000${r.sessionTitle}`.toLowerCase()
      case "cwe":
        return (r.vuln.cwe_id || "").toLowerCase()
      case "status":
        return STATUS_ORDER.indexOf(r.vuln.status)
      case "time":
        return r.vuln.time?.created ?? 0
    }
  }
  const toggleSort = (key: SortKey) => {
    if (sortKey() === key) {
      setSortDir(sortDir() === "asc" ? "desc" : "asc")
      return
    }
    setSortKey(key)
    // Default direction: time/severity descending (newest/highest first), text columns ascending.
    setSortDir(key === "time" || key === "severity" ? "desc" : "asc")
  }

  const SortHeader = (p: {
    skey: SortKey
    label: string
    sortKey: () => SortKey
    sortDir: () => "asc" | "desc"
    onClick: (key: SortKey) => void
    extra?: string
    align?: "left" | "center" | "right"
  }) => {
    const active = () => p.sortKey() === p.skey
    const alignClass = () => {
      if (p.align === "center") return "text-center"
      if (p.align === "right") return "text-right"
      return "text-left"
    }
    const justifyClass = () => {
      if (p.align === "center") return "justify-center"
      if (p.align === "right") return "justify-end"
      return "justify-start"
    }
    return (
      <th
        class={`font-normal py-2 border-b border-border-weak-base cursor-pointer hover:text-text-base select-none ${alignClass()} ${p.extra ?? "px-3"}`}
        classList={{ "text-text-base": active() }}
        onClick={() => p.onClick(p.skey)}
      >
        <span class={`inline-flex items-center gap-1 w-full ${justifyClass()}`}>
          <span>{p.label}</span>
          <Show
            when={active()}
            fallback={<Icon name="selector" size="small" class="opacity-30" />}
          >
            <Icon
              name={p.sortDir() === "asc" ? "arrow-up" : "arrow-up"}
              size="small"
              class={p.sortDir() === "desc" ? "rotate-180" : ""}
            />
          </Show>
        </span>
      </th>
    )
  }

  // Refs to each filter control. We reset the underlying DOM `value`
  // property directly in addition to clearing the signals, because
  // SolidJS's `value={signal()}` binding on native `<input>`/`<select>`
  // is not guaranteed to flush through to the displayed value in every
  // build target (ref: prior reports of the "清除" button appearing to
  // do nothing — signals updated, but the input box kept its text).
  let searchInputRef: HTMLInputElement | undefined
  let projectSelectRef: HTMLSelectElement | undefined
  let sessionSelectRef: HTMLSelectElement | undefined
  let severitySelectRef: HTMLSelectElement | undefined
  let statusSelectRef: HTMLSelectElement | undefined
  let timeSelectRef: HTMLSelectElement | undefined

  const clearFilters = () => {
    setSearch("")
    setFilterProject("")
    setFilterSession("")
    setFilterSeverity("")
    setFilterStatus("")
    setFilterTimeRange("")
    if (searchInputRef) searchInputRef.value = ""
    if (projectSelectRef) projectSelectRef.value = ""
    if (sessionSelectRef) sessionSelectRef.value = ""
    if (severitySelectRef) severitySelectRef.value = ""
    if (statusSelectRef) statusSelectRef.value = ""
    if (timeSelectRef) timeSelectRef.value = ""
  }

  const projectOptions = createMemo(() => {
    const set = new Set<string>()
    for (const r of rows) {
      if (r.projectName) set.add(r.projectName)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b))
  })

  const sessionOptions = createMemo(() => {
    const map = new Map<string, string>()
    const proj = filterProject()
    for (const r of rows) {
      if (proj && r.projectName !== proj) continue
      if (!map.has(r.sessionID)) map.set(r.sessionID, r.sessionTitle || r.sessionID)
    }
    return Array.from(map.entries()).sort((a, b) => a[1].localeCompare(b[1]))
  })

  createEffect(() => {
    const proj = filterProject()
    const sess = filterSession()
    if (proj && sess) {
      const exists = rows.some((r) => r.projectName === proj && r.sessionID === sess)
      if (!exists) {
        setFilterSession("")
        if (sessionSelectRef) sessionSelectRef.value = ""
      }
    }
  })

  const filtered = createMemo(() => {
    const list = rows
    const q = search().trim().toLowerCase()
    const proj = filterProject()
    const sid = filterSession()
    const sev = filterSeverity()
    const st = filterStatus()
    const timeRange = filterTimeRange()
    const now = Date.now()
    const timeThreshold = timeRange === "1h" ? now - 3600_000
      : timeRange === "today" ? DateTime.now().startOf("day").toMillis()
      : timeRange === "7d" ? now - 7 * 86400_000
      : timeRange === "30d" ? now - 30 * 86400_000
      : 0
    const out = list.filter((r) => {
      if (proj && r.projectName !== proj) return false
      if (sev && r.vuln.severity !== sev) return false
      if (st && r.vuln.status !== st) return false
      if (sid && r.sessionID !== sid) return false
      if (timeThreshold) {
        const t = r.vuln.time?.created ?? r.vuln.time?.updated ?? 0
        if (t < timeThreshold) return false
      }
      if (!q) return true
      const hay = [
        r.vuln.title,
        r.vuln.description,
        r.vuln.file,
        r.vuln.cwe_id,
        r.projectName,
        r.sessionTitle,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase()
      return hay.includes(q)
    })
    const key = sortKey()
    const dir = sortDir() === "asc" ? 1 : -1
    return [...out].sort((a, b) => {
      const av = sortValue(a, key)
      const bv = sortValue(b, key)
      if (av < bv) return -1 * dir
      if (av > bv) return 1 * dir
      return 0
    })
  })

  // Stats: count by severity (over filtered list to react to filter selection where useful)
  const stats = createMemo(() => {
    const acc: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
    for (const r of rows) acc[r.vuln.severity]++
    return acc
  })
  const total = createMemo(() => rows.length)

  // Expandable analytics panel: time trend (last 14 days) + status breakdown
  // + top projects. Collapsed by default so the page stays compact for users
  // who only need the severity counters.
  const [analyticsExpanded, setAnalyticsExpanded] = createSignal(false)

  const TREND_DAYS = 14
  const trendData = createMemo(() => {
    const today = DateTime.now().startOf("day")
    const buckets: Array<{
      day: DateTime
      label: string
      counts: Record<Severity, number>
      total: number
    }> = []
    for (let i = TREND_DAYS - 1; i >= 0; i--) {
      const day = today.minus({ days: i })
      buckets.push({
        day,
        label: day.toFormat("MM-dd"),
        counts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
        total: 0,
      })
    }
    const start = today.minus({ days: TREND_DAYS - 1 }).toMillis()
    for (const r of rows) {
      const t = r.vuln.time?.created
      if (!t || t < start) continue
      const idx = Math.floor((t - start) / 86400_000)
      if (idx < 0 || idx >= TREND_DAYS) continue
      buckets[idx].counts[r.vuln.severity]++
      buckets[idx].total++
    }
    const max = buckets.reduce((m, b) => Math.max(m, b.total), 0)
    return { buckets, max }
  })

  const statusBreakdown = createMemo(() => {
    const acc: Record<Status, number> = { open: 0, fixed: 0, ignored: 0 }
    for (const r of rows) acc[r.vuln.status]++
    return acc
  })

  const topProjects = createMemo(() => {
    const map = new Map<string, { name: string; total: number; critical: number; high: number }>()
    for (const r of rows) {
      const cur = map.get(r.projectName) ?? { name: r.projectName, total: 0, critical: 0, high: 0 }
      cur.total++
      if (r.vuln.severity === "critical") cur.critical++
      else if (r.vuln.severity === "high") cur.high++
      map.set(r.projectName, cur)
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total).slice(0, 5)
  })

  const recentStats = createMemo(() => {
    const now = Date.now()
    const d24 = now - 86400_000
    const d7 = now - 7 * 86400_000
    let last24 = 0
    let last7 = 0
    for (const r of rows) {
      const t = r.vuln.time?.created ?? 0
      if (t >= d24) last24++
      if (t >= d7) last7++
    }
    return { last24, last7 }
  })

  const onRefresh = async () => {
    try {
      await refresh()
    } catch (err) {
      showToast({
        variant: "error",
        title: "刷新失败",
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const openSession = (r: Row) => {
    layout.projects.open(r.directory)
    navigate(`/${base64Encode(r.directory)}/session/${r.sessionID}`)
  }

  const showDetail = (r: Row) => {
    dialog.show(() => <DialogVulnDetail row={r} onJumpSession={() => openSession(r)} />)
  }

  const showExport = () => {
    dialog.show(() => (
      <DialogExportReport currentRows={filtered()} allRows={[...rows]} />
    ))
  }

  const [deletingId, setDeletingId] = createSignal<string | null>(null)
  const performDelete = async (r: Row) => {
    const id = r.vuln.id
    if (!id) return
    const conn = server.current
    if (!conn) {
      showToast({ variant: "error", title: "未连接服务" })
      return
    }
    setDeletingId(id)
    try {
      const headers: Record<string, string> = { Accept: "application/json" }
      if (conn.http.password) {
        headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
      }
      const url = `${sdk.url.replace(/\/+$/, "")}/session/${encodeURIComponent(r.sessionID)}/vulnerability/${encodeURIComponent(id)}?directory=${encodeURIComponent(r.directory)}`
      const res = await fetch(url, { method: "DELETE", headers })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { errors?: Array<{ message?: string }> } | null
        throw new Error(data?.errors?.[0]?.message || `删除失败 (${res.status})`)
      }
      await refresh({ silent: true })
      showToast({ variant: "success", title: "已删除", description: r.vuln.title })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "删除失败", description: message })
    } finally {
      setDeletingId(null)
    }
  }
  const deleteVuln = (r: Row) => {
    if (!r.vuln.id) {
      showToast({ variant: "error", title: "无法删除", description: "该漏洞缺少 id 字段。" })
      return
    }
    dialog.show(() => <DialogConfirmDelete row={r} onConfirm={() => void performDelete(r)} />)
  }

  const [clearing, setClearing] = createSignal(false)
  const clearAllVulns = async () => {
    // 清空 = delete every vulnerability currently shown (respects active
    // filters; with no filters this is the entire table). Rows missing a
    // backend `id` can't be deleted via the API and are skipped.
    const targets = filtered().filter((r) => !!r.vuln.id)
    if (targets.length === 0) {
      showToast({ variant: "default", title: "没有可清空的漏洞" })
      return
    }
    const conn = server.current
    if (!conn) {
      showToast({ variant: "error", title: "未连接服务" })
      return
    }
    if (!confirm(`确定清空当前 ${targets.length} 条漏洞记录？\n此操作不可恢复。`)) return
    setClearing(true)
    const headers: Record<string, string> = { Accept: "application/json" }
    if (conn.http.password) {
      headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }
    const base = sdk.url.replace(/\/+$/, "")
    // Sequential to avoid hammering the SQLite write lock (parallel deletes
    // produced spurious 500s on the project clear path).
    let okCount = 0
    let failCount = 0
    for (const r of targets) {
      const url = `${base}/session/${encodeURIComponent(r.sessionID)}/vulnerability/${encodeURIComponent(r.vuln.id!)}?directory=${encodeURIComponent(r.directory)}`
      const res = await fetch(url, { method: "DELETE", headers }).catch(() => null)
      if (res?.ok) okCount++
      else failCount++
    }
    setClearing(false)
    await refresh({ silent: true })
    if (failCount === 0) {
      showToast({ variant: "success", title: `已清空 ${okCount} 条漏洞` })
    } else {
      showToast({ variant: "error", title: `已清空 ${okCount} 条，失败 ${failCount} 条` })
    }
  }

  const [retestingId, setRetestingId] = createSignal<string | null>(null)
  const retestVuln = async (r: Row) => {
    const v = r.vuln
    setRetestingId(v.id ?? null)
    try {
      const prompt = [
        `## 漏洞复测任务`,
        ``,
        `请对以下漏洞进行复测验证，确认该漏洞是否仍然存在：`,
        ``,
        `- **标题**: ${v.title}`,
        `- **严重程度**: ${v.severity}`,
        `- **状态**: ${v.status ?? "open"}`,
        v.endpoint ? `- **端点**: ${v.endpoint}` : "",
        v.cwe_id ? `- **CWE**: ${v.cwe_id}` : "",
        v.file ? `- **文件/路径**: ${v.file}` : "",
        ``,
        `### 漏洞描述`,
        v.description ?? "(无描述)",
        v.steps_to_reproduce ? `\n### 复现步骤\n${v.steps_to_reproduce}` : "",
        v.poc ? `\n### PoC\n\`\`\`\n${v.poc}\n\`\`\`` : "",
        v.attack_vector ? `\n### 攻击向量\n${v.attack_vector}` : "",
        ``,
        `### 复测要求`,
        `1. 使用相同的攻击路径重新验证该漏洞`,
        `2. 如果漏洞已修复，请更新状态为 "fixed" 并说明修复方式`,
        `3. 如果漏洞仍存在，请确认并补充最新的复现证据`,
        `4. 如果发现新的变体或绕过方式，请报告为新漏洞`,
      ].filter(Boolean).join("\n")

      await sdk.client.session.promptAsync({
        sessionID: r.sessionID,
        directory: r.directory,
        parts: [{ type: "text", text: prompt }],
      })

      showToast({ variant: "success", title: "复测任务已发送", description: `已发送到会话: ${r.sessionTitle}` })
      // Navigate to the session so user can see the retest in progress
      openSession(r)
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "复测发送失败", description: message })
    } finally {
      setRetestingId(null)
    }
  }

  const [updatingId, setUpdatingId] = createSignal<string | null>(null)
  const updateStatus = async (r: Row, status: Status) => {
    const id = r.vuln.id
    if (!id) {
      showToast({ variant: "error", title: "无法更新", description: "该漏洞缺少 id 字段。" })
      return
    }
    if (r.vuln.status === status) return
    const conn = server.current
    if (!conn) {
      showToast({ variant: "error", title: "未连接服务" })
      return
    }
    setUpdatingId(id)
    try {
      const headers: Record<string, string> = {
        Accept: "application/json",
        "Content-Type": "application/json",
      }
      if (conn.http.password) {
        headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
      }
      const url = `${sdk.url.replace(/\/+$/, "")}/session/${encodeURIComponent(r.sessionID)}/vulnerability/${encodeURIComponent(id)}?directory=${encodeURIComponent(r.directory)}`
      const res = await fetch(url, { method: "PATCH", headers, body: JSON.stringify({ status }) })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { errors?: Array<{ message?: string }> } | null
        throw new Error(data?.errors?.[0]?.message || `更新失败 (${res.status})`)
      }
      await refresh({ silent: true })
      showToast({ variant: "success", title: "状态已更新", description: `${r.vuln.title} → ${STATUS_LABEL[status]}` })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "更新失败", description: message })
    } finally {
      setUpdatingId(null)
    }
  }

  const fmtTime = (v: Vuln) => {
    const t = v.time?.created
    if (!t) return "—"
    return DateTime.fromMillis(t).toFormat("MM-dd HH:mm")
  }

  // Stat card colours are driven by inline styles for the same reason as
  // SEVERITY_BAR_CSS — the orange palette is pruned from the build so any
  // `*-orange-500` Tailwind class would silently disappear.
  const STAT_VARIANT: Record<
    "total" | Severity,
    { border: string; value: string }
  > = {
    total: { border: "var(--border-base)", value: "var(--text-strong)" },
    critical: { border: SEVERITY_BAR_CSS.critical, value: SEVERITY_TEXT_CSS.critical },
    high: { border: SEVERITY_BAR_CSS.high, value: SEVERITY_TEXT_CSS.high },
    medium: { border: SEVERITY_BAR_CSS.medium, value: SEVERITY_TEXT_CSS.medium },
    low: { border: SEVERITY_BAR_CSS.low, value: SEVERITY_TEXT_CSS.low },
    info: { border: SEVERITY_BAR_CSS.info, value: SEVERITY_TEXT_CSS.info },
  }

  const StatCard = (props: { label: string; value: number; variant: keyof typeof STAT_VARIANT }) => {
    const v = STAT_VARIANT[props.variant]
    return (
      <div
        class="flex flex-col gap-1 rounded-lg bg-surface-raised-base px-5 py-3 border-l-4"
        style={{ "border-left-color": v.border }}
      >
        <span class="text-11-regular text-text-weaker">{props.label}</span>
        <span class="text-[24px] font-bold leading-tight" style={{ color: v.value }}>
          {props.value}
        </span>
      </div>
    )
  }

  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      {/* Header */}
      <div class="shrink-0 px-4 py-3 sm:px-6 sm:py-4 border-b border-border-weak-base flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between w-full lg:w-auto">
          <div>
            <h1 class="text-[20px] font-bold text-text-strong leading-tight tracking-wider">VULN</h1>
            <p class="text-[13px] text-text-weak mt-0.5 hidden sm:block">汇总所有任务中智能体发现的漏洞，支持按严重程度、状态、会话筛选。</p>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 shrink-0 w-full lg:w-auto">
          <Button
            variant="ghost"
            size="small"
            onClick={() => setAnalyticsExpanded(!analyticsExpanded())}
          >
            <Icon name={analyticsExpanded() ? "chevron-down" : "chevron-right"} size="small" />
            <span>{analyticsExpanded() ? "收起统计" : "统计概览"}</span>
          </Button>
          <Button variant="ghost" size="small" onClick={() => void onRefresh()} disabled={refreshing()}>
            <Show when={refreshing()} fallback={<Icon name="check-small" size="small" />}>
              <Spinner />
            </Show>
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {/* Expandable analytics panel — time trend, status breakdown, top projects.
          Rendered above the severity counters so the operator can drill from
          "how many" → "when / where / what status" without leaving the page. */}
      <Show when={analyticsExpanded()}>
        <AnalyticsPanel
          trend={trendData()}
          status={statusBreakdown()}
          topProjects={topProjects()}
          recent={recentStats()}
          total={total()}
        />
      </Show>

      {/* Ingest pipeline visibility. Only rendered when the proxy-agent
          pipeline is actually busy (inflight + pending > 0) so it doesn't
          clutter the page in the common idle case. Shows aggregate counts
          across all sessions — the operator's typical question is "is
          the system busy or stuck?" not "which session?" */}
      <Show when={ingestInflight() + ingestPending() > 0}>
        <div
          class="shrink-0 mx-6 mt-3 rounded-md border border-text-interactive-base/30 bg-text-interactive-base/10 px-3 py-2 flex items-center gap-3 text-[12.5px]"
          aria-live="polite"
        >
          <span class="inline-flex size-5 items-center justify-center">
            <Spinner />
          </span>
          <div class="flex-1 min-w-0 flex items-center gap-4 flex-wrap">
            <span class="text-text-strong font-medium">正在分析捕获的请求</span>
            <span class="text-text-weak">
              分析中 <span class="font-mono font-semibold text-text-interactive-base">{ingestInflight()}</span>
              <span class="mx-2 text-text-weaker">·</span>
              等待 <span class="font-mono font-semibold text-text-interactive-base">{ingestPending()}</span>
              <Show when={ingestSessions() > 1}>
                <span class="mx-2 text-text-weaker">·</span>
                <span>
                  跨 <span class="font-mono font-semibold text-text-interactive-base">{ingestSessions()}</span> 个会话
                </span>
              </Show>
            </span>
          </div>
          <span class="text-text-weaker text-[11px] hidden sm:inline">
            智能体正通过 proxy-agent 分发到 analyzer / tester — 漏洞会逐步出现
          </span>
        </div>
      </Show>
      <Show when={ingestUnreachable() && ingestInflight() + ingestPending() === 0}>
        <div
          class="shrink-0 mx-4 sm:mx-6 mt-3 rounded-md border border-border-weak-base bg-surface-raised-base px-3 py-1.5 text-[11.5px] text-text-weaker flex items-center gap-2"
          role="status"
        >
          <Icon name="help" size="small" />
          <span>无法获取分析队列状态（服务端可能未暴露 /session/ingest/stats 端点）。漏洞刷新仍正常工作。</span>
        </div>
      </Show>

      {/* Mobile Ultra-Compact Stats Row */}
      <div class="block sm:hidden shrink-0 px-4 py-2 overflow-x-auto whitespace-nowrap scrollbar-none flex items-center gap-1.5 bg-surface-base border-b border-border-weak-base/30">
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-surface-raised-base text-text-base border border-border-weak-base">
          总数: <span class="font-bold">{total()}</span>
        </span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-surface-critical-base/10 text-icon-critical-base border border-border-critical-base/20">
          严重: <span class="font-bold">{stats().critical}</span>
        </span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-orange-500/10 text-[#f97316] border border-orange-500/20">
          高危: <span class="font-bold">{stats().high}</span>
        </span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-surface-warning-base text-icon-warning-base border border-border-warning-base/20">
          中危: <span class="font-bold">{stats().medium}</span>
        </span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-surface-success-base text-icon-success-base border border-border-success-base/20">
          低危: <span class="font-bold">{stats().low}</span>
        </span>
        <span class="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[11px] bg-surface-raised-stronger text-text-weak border border-border-weak-base/20">
          信息: <span class="font-bold">{stats().info}</span>
        </span>
      </div>

      {/* Desktop Dense Stats Grid */}
      <div class="hidden sm:grid shrink-0 grid-cols-3 lg:grid-cols-6 gap-3 px-6 py-4">
        <StatCard label="总漏洞数" value={total()} variant="total" />
        <StatCard label="严重" value={stats().critical} variant="critical" />
        <StatCard label="高危" value={stats().high} variant="high" />
        <StatCard label="中危" value={stats().medium} variant="medium" />
        <StatCard label="低危" value={stats().low} variant="low" />
        <StatCard label="信息" value={stats().info} variant="info" />
      </div>

      {/* Filters */}
      <div class="shrink-0 px-4 pb-3 sm:px-6 flex flex-col gap-2">
        {/* Mobile Search & Filter toggle row, Desktop normal row */}
        <div class="flex items-center gap-2 w-full">
          <div class="flex flex-col gap-1 flex-1 min-w-0">
            <label class="text-11-regular text-text-weaker hidden sm:block">搜索（资产 / 标题 / 文件 / CWE）</label>
            <div class="relative w-full">
              <input
                ref={searchInputRef}
                type="text"
                placeholder="搜索漏洞…"
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
                class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong placeholder:text-text-weaker w-full pr-8"
              />
              <Show when={search()}>
                <button
                  type="button"
                  class="absolute right-2.5 top-1/2 -translate-y-1/2 text-text-weaker hover:text-text-strong cursor-pointer"
                  onClick={() => setSearch("")}
                >
                  <Icon name="close-small" size="small" />
                </button>
              </Show>
            </div>
          </div>
          <button
            type="button"
            class="sm:hidden px-3 py-1.5 text-13-medium border rounded bg-surface-raised-base hover:bg-surface-base-hover flex items-center gap-1.5 h-[34px] self-end cursor-pointer"
            classList={{
              "border-border-strong text-text-strong": mobileFiltersExpanded(),
              "border-border-base text-text-weak": !mobileFiltersExpanded(),
            }}
            onClick={() => setMobileFiltersExpanded(!mobileFiltersExpanded())}
          >
            <Icon name="sliders" size="small" />
            <span>筛选</span>
            <Show when={
              !!filterProject() || !!filterSession() || !!filterSeverity() || !!filterStatus() || !!filterTimeRange()
            }>
              <span class="size-2 rounded-full bg-icon-interactive-base" />
            </Show>
          </button>
        </div>

        {/* Collapsible Dropdowns container */}
        <div
          classList={{
            "hidden sm:flex flex-row flex-wrap items-end gap-2": true,
            "flex flex-col items-stretch gap-2 mt-1": mobileFiltersExpanded(),
          }}
        >
          <div class="flex flex-col gap-1 min-w-[180px] w-full sm:w-auto sm:flex-1">
            <label class="text-11-regular text-text-weaker">项目</label>
            <select
              ref={projectSelectRef}
              value={filterProject()}
              onChange={(e) => setFilterProject(e.currentTarget.value)}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none w-full"
            >
              <option value="">全部</option>
              <For each={projectOptions()}>
                {(p) => <option value={p}>{p}</option>}
              </For>
            </select>
          </div>
          <div class="flex flex-col gap-1 min-w-[180px] w-full sm:w-auto sm:flex-1">
            <label class="text-11-regular text-text-weaker">会话</label>
            <select
              ref={sessionSelectRef}
              value={filterSession()}
              onChange={(e) => setFilterSession(e.currentTarget.value)}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none w-full"
            >
              <option value="">全部</option>
              <For each={sessionOptions()}>
                {([id, title]) => <option value={id}>{title}</option>}
              </For>
            </select>
          </div>
          <div class="flex flex-col gap-1 min-w-[120px] w-full sm:w-auto sm:flex-initial">
            <label class="text-11-regular text-text-weaker">严重程度</label>
            <select
              ref={severitySelectRef}
              value={filterSeverity()}
              onChange={(e) => setFilterSeverity(e.currentTarget.value as Severity | "")}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none w-full"
            >
              <option value="">全部</option>
              <For each={SEVERITY_ORDER}>
                {(s) => <option value={s}>{SEVERITY_LABEL[s]}</option>}
              </For>
            </select>
          </div>
          <div class="flex flex-col gap-1 min-w-[120px] w-full sm:w-auto sm:flex-initial">
            <label class="text-11-regular text-text-weaker">状态</label>
            <select
              ref={statusSelectRef}
              value={filterStatus()}
              onChange={(e) => setFilterStatus(e.currentTarget.value as Status | "")}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none w-full"
            >
              <option value="">全部</option>
              <option value="open">未修复</option>
              <option value="fixed">已修复</option>
              <option value="ignored">已忽略</option>
            </select>
          </div>
          <div class="flex flex-col gap-1 min-w-[120px] w-full sm:w-auto sm:flex-initial">
            <label class="text-11-regular text-text-weaker">时间范围</label>
            <select
              ref={timeSelectRef}
              value={filterTimeRange()}
              onChange={(e) => setFilterTimeRange(e.currentTarget.value)}
              class="px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none w-full"
            >
              <option value="">全部</option>
              <option value="1h">最近 1 小时</option>
              <option value="today">今天</option>
              <option value="7d">最近 7 天</option>
              <option value="30d">最近 30 天</option>
            </select>
          </div>
          <div class="flex items-center gap-1.5 mt-2 sm:mt-0 w-full sm:w-auto shrink-0">
            <Button class="flex-1 sm:flex-initial text-12-medium" variant="ghost" size="small" onClick={() => void clearAllVulns()} disabled={clearing() || filtered().length === 0}>
              {clearing() ? "清空中…" : "清空"}
            </Button>
            <Button class="flex-1 sm:flex-initial text-12-medium" variant="ghost" size="small" onClick={showExport} disabled={rows.length === 0}>
              <Icon name="cloud-upload" size="small" />
              <span>导出</span>
            </Button>
            <Show when={mobileFiltersExpanded()}>
              <Button
                class="flex-1 sm:hidden text-12-medium border-border-strong text-text-strong"
                variant="ghost"
                size="small"
                onClick={() => setMobileFiltersExpanded(false)}
              >
                收起筛选
              </Button>
            </Show>
          </div>
        </div>
      </div>

      {/* List */}
      <div class="flex-1 min-h-0 overflow-y-auto">
        <Switch>
          <Match when={!loaded()}>
            <div class="flex flex-col items-center justify-center gap-2 py-16 text-13-regular text-text-weak">
              <Spinner />
              <span>加载中…</span>
            </div>
          </Match>
          <Match when={rows.length === 0}>
            <div class="flex flex-col items-center gap-3 py-16 text-text-weaker">
              <Icon name="circle-ban-sign" size="large" />
              <span class="text-13-regular">暂无漏洞记录</span>
              <span class="text-11-regular">智能体在任务中发现的漏洞将在此处汇总。</span>
            </div>
          </Match>
          <Match when={filtered().length === 0}>
            <div class="flex flex-col items-center gap-2 py-16 text-text-weaker">
              <Icon name="magnifying-glass" size="large" />
              <span class="text-13-regular">未匹配到漏洞</span>
              <Button variant="ghost" size="small" onClick={clearFilters}>
                清除筛选
              </Button>
            </div>
          </Match>
          <Match when={true}>
            {/* Mobile Card List */}
            <div class="block sm:hidden flex flex-col gap-3 p-4">
              <For each={filtered()}>
                {(r) => {
                  const sev = () => r.vuln.severity
                  return (
                    <ContextMenu>
                      <ContextMenu.Trigger
                        as="div"
                        class="rounded-lg border border-border-weak-base bg-surface-raised-base p-4 flex flex-col gap-3 hover:bg-surface-base-hover cursor-pointer border-l-4"
                        classList={{ "!bg-icon-critical-base/20": isMarked(r._id) }}
                        style={{ "border-left-color": SEVERITY_BAR_CSS[sev()] }}
                        onClick={() => showDetail(r)}
                      >
                        <div class="flex items-center justify-between gap-3">
                          <span
                            class="px-2 py-0.5 rounded-full text-[10px] font-semibold uppercase whitespace-nowrap"
                            style={SEVERITY_BADGE_STYLE[sev()]}
                          >
                            {SEVERITY_LABEL[sev()]}
                          </span>
                          <div onClick={(e) => e.stopPropagation()}>
                            <select
                              value={r.vuln.status}
                              disabled={updatingId() === r.vuln.id}
                              onChange={(e) =>
                                void updateStatus(r, e.currentTarget.value as Status)
                              }
                              class="text-[11px] bg-transparent border border-border-weak-base rounded px-1.5 py-0.5 cursor-pointer hover:bg-surface-base-hover focus:outline-none"
                              classList={{
                                "text-icon-critical-base": r.vuln.status === "open",
                                "text-icon-success-base": r.vuln.status === "fixed",
                                "text-text-weaker": r.vuln.status === "ignored",
                              }}
                            >
                              <option value="open">{STATUS_LABEL.open}</option>
                              <option value="fixed">{STATUS_LABEL.fixed}</option>
                              <option value="ignored">{STATUS_LABEL.ignored}</option>
                            </select>
                          </div>
                        </div>

                        <div class="flex flex-col gap-1 min-w-0">
                          <span class="font-bold text-[14px] text-text-strong truncate">
                            {r.vuln.title}
                          </span>
                          <span class="text-[11px] text-text-weaker truncate">
                            项目: <span class="text-text-base font-medium">{r.projectName}</span> · <span class="font-mono text-[10px]">{r.sessionTitle}</span>
                          </span>
                          <Show when={r.vuln.cwe_id}>
                            <span class="text-[10px] text-text-weak font-mono bg-surface-inset-base px-1.5 py-0.5 rounded self-start mt-0.5">
                              CWE: {r.vuln.cwe_id}
                            </span>
                          </Show>
                        </div>

                        <div class="flex items-center justify-between text-[11px] text-text-weaker pt-1 border-t border-border-weak-base/40">
                          <span>{fmtTime(r.vuln)}</span>
                          <div class="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                            <button
                              type="button"
                              class="text-text-base hover:text-text-strong font-medium px-2 py-1 text-[11px] rounded hover:bg-surface-base-hover transition-colors cursor-pointer"
                              onClick={() => showDetail(r)}
                            >
                              查看
                            </button>
                            <button
                              type="button"
                              class="font-medium px-2 py-1 text-[11px] rounded hover:bg-surface-base-hover transition-colors cursor-pointer inline-flex items-center gap-1"
                              classList={{
                                "text-icon-critical-base": isMarked(r._id),
                                "text-text-base hover:text-text-strong": !isMarked(r._id),
                              }}
                              onClick={() => toggleMark(r._id)}
                              title={isMarked(r._id) ? "取消标记" : "标记"}
                            >
                              <Icon name={isMarked(r._id) ? "bookmark-filled" : "bookmark"} size="small" />
                              <span>{isMarked(r._id) ? "已标记" : "标记"}</span>
                            </button>
                            <button
                              type="button"
                              class="text-text-interactive-base hover:text-text-strong font-medium px-2 py-1 text-[11px] rounded hover:bg-surface-base-hover transition-colors cursor-pointer"
                              onClick={() => void retestVuln(r)}
                              disabled={retestingId() === r.vuln.id}
                            >
                              <Show when={retestingId() === r.vuln.id} fallback={<span>复测</span>}>
                                <Spinner />
                              </Show>
                            </button>
                            <button
                              type="button"
                              class="text-icon-critical-base hover:text-text-strong font-medium px-2 py-1 text-[11px] rounded hover:bg-surface-base-hover transition-colors cursor-pointer"
                              onClick={() => void deleteVuln(r)}
                              disabled={deletingId() === r.vuln.id}
                            >
                              <Show when={deletingId() === r.vuln.id} fallback={<span>删除</span>}>
                                <Spinner />
                              </Show>
                            </button>
                          </div>
                        </div>
                      </ContextMenu.Trigger>
                      <ContextMenu.Portal>
                        <ContextMenu.Content>
                          <ContextMenu.Item onSelect={() => toggleMark(r._id)}>
                            <ContextMenu.ItemLabel>
                              {isMarked(r._id) ? "取消标记" : "标记"}
                            </ContextMenu.ItemLabel>
                          </ContextMenu.Item>
                        </ContextMenu.Content>
                      </ContextMenu.Portal>
                    </ContextMenu>
                  )
                }}
              </For>
            </div>

            {/* Desktop Dense Table */}
            <table class="hidden sm:table w-full text-13-regular">
              <thead class="sticky top-0 bg-background-base z-10">
                <tr class="text-text-weaker text-11-medium uppercase tracking-wider">
                  <SortHeader skey="severity" label="严重" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="center" extra="px-6 w-[110px] min-w-[110px]" />
                  <SortHeader skey="title" label="标题" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="center" extra="max-w-[600px]" />
                  <SortHeader skey="project" label="项目 / 会话" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="center" />
                  <SortHeader skey="cwe" label="CWE" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="center" extra="w-[85px] min-w-[85px]" />
                  <SortHeader skey="status" label="状态" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="center" extra="w-[110px] min-w-[110px]" />
                  <SortHeader skey="time" label="时间" sortKey={sortKey} sortDir={sortDir} onClick={toggleSort} align="center" extra="w-[130px] min-w-[130px]" />
                  <th class="text-center font-normal px-3 py-2 border-b border-border-weak-base w-[120px] min-w-[120px]">操作</th>
                </tr>
              </thead>
              <tbody>
                <For each={filtered()}>
                  {(r) => {
                    const sev = () => r.vuln.severity
                    return (
                      <ContextMenu>
                        <ContextMenu.Trigger
                          as="tr"
                          class="border-b border-border-weak-base hover:bg-surface-base-hover border-l-4 select-none"
                          classList={{ "!bg-icon-critical-base/20": isMarked(r._id) }}
                          style={{ "border-left-color": SEVERITY_BAR_CSS[sev()] }}
                          onDblClick={() => showDetail(r)}
                          title="双击查看详情"
                        >
                          <td class="px-6 py-2.5 w-[110px] min-w-[110px]">
                            <span
                              class="px-2 py-0.5 rounded-full text-11-medium uppercase whitespace-nowrap"
                              style={SEVERITY_BADGE_STYLE[sev()]}
                            >
                              {SEVERITY_LABEL[sev()]}
                            </span>
                          </td>
                          <td class="px-3 py-2.5 max-w-[600px]">
                            <div class="flex flex-col gap-0.5 min-w-0">
                              <span class="truncate text-text-strong" title={r.vuln.title}>
                                {r.vuln.title}
                              </span>
                              <span class="truncate text-11-regular text-text-weaker">
                                {r.vuln.description}
                              </span>
                            </div>
                          </td>
                          <td class="px-3 py-2.5 max-w-[200px]">
                            <div class="flex flex-col gap-0.5 min-w-0">
                              <span class="truncate text-text-base">{r.projectName}</span>
                              <span class="truncate text-11-regular text-text-weaker font-mono">
                                {r.sessionTitle}
                              </span>
                            </div>
                          </td>
                          <td class="px-3 py-2.5 text-11-regular text-text-weak text-center w-[85px] min-w-[85px]">
                            <Show when={r.vuln.cwe_id} fallback={<span class="text-text-weaker">—</span>}>
                              <span class="font-mono">{r.vuln.cwe_id}</span>
                            </Show>
                          </td>
                          <td
                            class="px-3 py-2.5 text-center w-[110px] min-w-[110px]"
                            onClick={(e) => e.stopPropagation()}
                            onDblClick={(e) => e.stopPropagation()}
                          >
                            <select
                              value={r.vuln.status}
                              disabled={updatingId() === r.vuln.id}
                              onChange={(e) =>
                                void updateStatus(r, e.currentTarget.value as Status)
                              }
                              class="text-11-regular bg-transparent border border-border-weak-base rounded px-1.5 py-0.5 cursor-pointer hover:bg-surface-base-hover focus:outline-none focus:ring-1 focus:ring-border-base"
                              classList={{
                                "text-icon-critical-base": r.vuln.status === "open",
                                "text-icon-success-base": r.vuln.status === "fixed",
                                "text-text-weaker": r.vuln.status === "ignored",
                              }}
                              title="点击修改状态"
                            >
                              <option value="open">{STATUS_LABEL.open}</option>
                              <option value="fixed">{STATUS_LABEL.fixed}</option>
                              <option value="ignored">{STATUS_LABEL.ignored}</option>
                            </select>
                          </td>
                          <td class="px-3 py-2.5 text-11-regular text-text-weaker w-[130px] min-w-[130px]">{fmtTime(r.vuln)}</td>
                          <td
                            class="px-3 py-2.5 text-center w-[120px] min-w-[120px]"
                            onClick={(e) => e.stopPropagation()}
                            onDblClick={(e) => e.stopPropagation()}
                          >
                            <div class="flex items-center justify-center gap-0">
                              <Button variant="ghost" size="small" onClick={() => showDetail(r)}>
                                <Icon name="eye" size="small" />
                                <span>查看</span>
                              </Button>
                              <Button
                                variant="ghost"
                                size="small"
                                onClick={() => toggleMark(r._id)}
                                title={isMarked(r._id) ? "取消标记" : "标记"}
                                classList={{ "text-icon-critical-base": isMarked(r._id) }}
                              >
                                <span class="inline-flex items-center gap-1">
                                  <Icon name={isMarked(r._id) ? "bookmark-filled" : "bookmark"} size="small" />
                                  <span>{isMarked(r._id) ? "已标记" : "标记"}</span>
                                </span>
                              </Button>
                              <Button
                                variant="ghost"
                                size="small"
                                onClick={() => void retestVuln(r)}
                                disabled={retestingId() === r.vuln.id}
                                title="将漏洞详情发送到原会话进行复测"
                              >
                                <Show when={retestingId() === r.vuln.id} fallback={
                                  <span class="text-icon-interactive-base inline-flex items-center gap-1">
                                    <Icon name="play" size="small" />
                                    <span>复测</span>
                                  </span>
                                }>
                                  <Spinner />
                                </Show>
                              </Button>
                              <Button
                                variant="ghost"
                                size="small"
                                onClick={() => void deleteVuln(r)}
                                disabled={deletingId() === r.vuln.id}
                                title="删除该漏洞"
                              >
                                <Show when={deletingId() === r.vuln.id} fallback={
                                  <span class="text-icon-critical-base inline-flex items-center gap-1">
                                    <Icon name="trash" size="small" />
                                    <span>删除</span>
                                  </span>
                                }>
                                  <Spinner />
                                </Show>
                              </Button>
                            </div>
                          </td>
                        </ContextMenu.Trigger>
                        <ContextMenu.Portal>
                          <ContextMenu.Content>
                            <ContextMenu.Item onSelect={() => toggleMark(r._id)}>
                              <ContextMenu.ItemLabel>
                                {isMarked(r._id) ? "取消标记" : "标记"}
                              </ContextMenu.ItemLabel>
                            </ContextMenu.Item>
                          </ContextMenu.Content>
                        </ContextMenu.Portal>
                      </ContextMenu>
                    )
                  }}
                </For>
              </tbody>
            </table>
          </Match>
        </Switch>
      </div>
    </div>
  )
}

function DetailField(props: { label: string; mono?: boolean; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-0.5 min-w-0">
      <span class="text-11-regular text-text-weaker uppercase tracking-wider">{props.label}</span>
      <div
        class="text-12-regular text-text-base break-words"
        classList={{ "font-mono": props.mono === true }}
      >
        {props.children}
      </div>
    </div>
  )
}

function DialogConfirmDelete(props: { row: Row; onConfirm: () => void }) {
  const dlg = useDialog()
  const v = () => props.row.vuln
  const sev = () => v().severity
  return (
    <Dialog title="删除漏洞" data-fit class="w-full max-w-[460px] mx-auto">
      <div class="flex flex-col gap-0">
        <div class="px-6 pb-4 flex flex-col gap-3">
          <div class="flex items-start gap-3">
            <div class="shrink-0 w-9 h-9 rounded-full bg-surface-critical-base flex items-center justify-center">
              <Icon name="trash" size="medium" class="text-icon-critical-base" />
            </div>
            <div class="flex flex-col gap-1 min-w-0">
              <p class="text-13-regular text-text-base leading-relaxed">
                此操作将永久删除以下漏洞记录，且不可撤销。
              </p>
            </div>
          </div>

          <div class="rounded-md border border-border-weak-base bg-surface-inset-base px-3 py-2 flex items-center gap-2 min-w-0">
            <span
              class="shrink-0 px-2 py-0.5 rounded-full text-11-medium uppercase"
              style={SEVERITY_BADGE_STYLE[sev()]}
            >
              {SEVERITY_LABEL[sev()]}
            </span>
            <span class="text-13-regular text-text-strong truncate" title={v().title}>
              {v().title}
            </span>
          </div>

          <p class="text-12-regular text-text-weaker">
            来自项目 <span class="text-text-weak">{props.row.projectName}</span> · 会话{" "}
            <span class="text-text-weak font-mono">{props.row.sessionTitle}</span>
          </p>
        </div>

        <div class="border-t border-border-weak-base">
          <div class="flex items-center justify-end gap-2 px-6 pt-4 pb-3">
            <Button type="button" variant="ghost" size="large" onClick={() => dlg.close()}>
              取消
            </Button>
            <Button
              type="button"
              variant="primary"
              size="large"
              onClick={() => {
                dlg.close()
                props.onConfirm()
              }}
            >
              <span class="inline-flex items-center gap-1">
                <Icon name="trash" size="small" />
                <span>确认删除</span>
              </span>
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

function Section(props: { label: string; mono?: boolean; children: JSX.Element }) {
  return (
    <div class="flex flex-col gap-1.5">
      <span class="text-11-regular text-text-weaker uppercase tracking-wider">{props.label}</span>
      <div
        class="text-13-regular text-text-base whitespace-pre-wrap leading-relaxed break-words"
        classList={{ "font-mono text-12-regular bg-surface-inset-base rounded-md px-3 py-2 border border-border-weak-base": props.mono === true }}
      >
        {props.children}
      </div>
    </div>
  )
}

function DialogVulnDetail(props: { row: Row; onJumpSession: () => void }) {
  const dlg = useDialog()
  const v = () => props.row.vuln
  const sev = () => v().severity
  const fmtFull = (t?: number) => (t ? DateTime.fromMillis(t).toFormat("yyyy-MM-dd HH:mm:ss") : "—")
  const location = () => {
    const f = v().file
    if (!f) return "—"
    const ls = v().line_start
    const le = v().line_end
    if (!ls) return f
    if (le && le !== ls) return `${f}:${ls}-${le}`
    return `${f}:${ls}`
  }
  return (
    <Dialog title="漏洞详情" size="x-large">
      <div class="flex flex-col h-full min-h-0">
        <div class="flex-1 min-h-0 overflow-y-auto px-6 pb-5 flex flex-col gap-5">
          {/* Title + severity */}
          <div class="flex items-start gap-3">
            <span
              class="shrink-0 px-2 py-0.5 rounded-full text-11-medium uppercase"
              style={SEVERITY_BADGE_STYLE[sev()]}
            >
              {SEVERITY_LABEL[sev()]}
            </span>
            <span class="text-14-medium text-text-strong leading-snug break-words">
              {v().title}
            </span>
          </div>

          {/* Two-column body: compact meta on the left, long-form sections on
              the right. Collapses to a single column on narrow viewports so
              the dialog stays usable even when shrunk to 92vw. */}
          <div class="grid grid-cols-1 lg:grid-cols-[240px_1fr] gap-x-6 gap-y-5">
            {/* Left: meta fields */}
            <div class="flex flex-col gap-3 lg:pr-6 lg:border-r lg:border-border-weak-base">
              <DetailField label="项目">{props.row.projectName}</DetailField>
              <DetailField label="会话">{props.row.sessionTitle}</DetailField>
              <DetailField label="CWE" mono>
                {v().cwe_id || "—"}
              </DetailField>
              <DetailField label="状态">
                <span
                  classList={{
                    "text-icon-critical-base": v().status === "open",
                    "text-icon-success-base": v().status === "fixed",
                    "text-text-weaker": v().status === "ignored",
                  }}
                >
                  {STATUS_LABEL[v().status]}
                </span>
              </DetailField>
              <DetailField label="位置" mono>
                {location()}
              </DetailField>
              <DetailField label="发现时间">{fmtFull(v().time?.created)}</DetailField>
              <DetailField label="更新时间">{fmtFull(v().time?.updated)}</DetailField>
            </div>

            {/* Right: long-form sections */}
            <div class="flex flex-col gap-4 min-w-0">
              <Section label="描述">{v().description || "—"}</Section>
              <Show when={v().steps_to_reproduce}>
                <Section label="复现步骤">{v().steps_to_reproduce!}</Section>
              </Show>
              <Show when={v().poc}>
                <Section label="验证依据 (PoC)" mono>
                  {v().poc!}
                </Section>
              </Show>
              <Show when={v().business_impact}>
                <Section label="业务影响">{v().business_impact!}</Section>
              </Show>
              <Show when={v().recommendation}>
                <Section label="处置建议">{v().recommendation!}</Section>
              </Show>
            </div>
          </div>
        </div>

        {/* Footer */}
        <div class="shrink-0 border-t border-border-weak-base">
          <div class="flex items-center justify-end gap-2 px-6 pt-4 pb-3">
            <Button type="button" variant="ghost" size="large" onClick={() => dlg.close()}>
              关闭
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="large"
              onClick={() => {
                try {
                  const r = props.row
                  const md = buildVulnMarkdown(r)
                  const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
                  const url = URL.createObjectURL(blob)
                  const a = document.createElement("a")
                  a.href = url
                  const ts = DateTime.now().toFormat("yyyyMMdd-HHmmss")
                  const safeTitle = r.vuln.title.replace(/[\\/:*?"<>|]/g, "_").slice(0, 40)
                  a.download = `HiveHack漏洞报告-${safeTitle}-${ts}.md`
                  document.body.appendChild(a)
                  a.click()
                  document.body.removeChild(a)
                  setTimeout(() => URL.revokeObjectURL(url), 1000)
                  showToast({ variant: "success", title: "已导出", description: a.download })
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err)
                  showToast({ variant: "error", title: "导出失败", description: message })
                }
              }}
            >
              <Icon name="cloud-upload" size="small" />
              <span>导出</span>
            </Button>
            <Button
              type="button"
              variant="primary"
              size="large"
              onClick={() => {
                dlg.close()
                props.onJumpSession()
              }}
            >
              <span>跳转到会话</span>
              <Icon name="chevron-right" size="small" />
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

function DialogExportReport(props: { currentRows: Row[]; allRows: Row[] }) {
  const dlg = useDialog()
  const exportRows = (rows: Row[], scopeLabel: string) => {
    if (rows.length === 0) {
      showToast({ variant: "error", title: "无数据可导出" })
      return
    }
    try {
      const html = buildVulnReportHtml(rows, scopeLabel)
      const blob = new Blob([html], { type: "text/html;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      const ts = DateTime.now().toFormat("yyyyMMdd-HHmmss")
      a.download = `HiveHack漏洞报告-${scopeLabel}-${ts}.html`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      dlg.close()
      showToast({ variant: "success", title: "已导出", description: a.download })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "导出失败", description: message })
    }
  }

  const ScopeOption = (p: { label: string; sub: string; count: number; onClick: () => void }) => (
    <button
      type="button"
      class="text-left px-4 py-3 rounded-md border border-border-base hover:border-border-strong bg-surface-inset-base hover:bg-surface-base transition-colors disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-between gap-3"
      onClick={p.onClick}
      disabled={p.count === 0}
    >
      <div class="flex flex-col gap-0.5 min-w-0">
        <div class="text-13-medium text-text-strong">{p.label}</div>
        <div class="text-11-regular text-text-weaker">{p.sub}</div>
      </div>
      <div class="shrink-0 px-2 py-0.5 rounded-full bg-surface-raised-stronger text-11-medium tabular-nums">
        {p.count} 条
      </div>
    </button>
  )

  return (
    <Dialog title="导出 HTML 报告" data-fit class="w-full max-w-[480px] mx-auto">
      <div class="flex flex-col gap-0">
        <div class="px-6 pb-4 flex flex-col gap-3">
          <p class="text-13-regular text-text-base">
            选择导出范围。报告样式参考 AI-Vanguard，含目录、统计与代码块复制按钮，可直接在浏览器中打开。
          </p>
          <div class="flex flex-col gap-2">
            <ScopeOption
              label="导出当前筛选结果"
              sub="按当前的搜索词与筛选条件导出"
              count={props.currentRows.length}
              onClick={() => exportRows(props.currentRows, "当前筛选")}
            />
            <ScopeOption
              label="导出全部漏洞"
              sub="不受筛选影响，导出所有项目下的全部漏洞"
              count={props.allRows.length}
              onClick={() => exportRows(props.allRows, "全部")}
            />
          </div>
        </div>
        <div class="border-t border-border-weak-base">
          <div class="flex items-center justify-end gap-2 px-6 pt-4 pb-3">
            <Button type="button" variant="ghost" size="large" onClick={() => dlg.close()}>
              取消
            </Button>
          </div>
        </div>
      </div>
    </Dialog>
  )
}

// ============================================================
// Analytics panel (collapsible header section)
// ============================================================
//
// Pure presentational component — all aggregation happens in the parent
// (`VulnerabilitiesPage`) via createMemo so this stays a thin SolidJS view.

type TrendBucket = {
  day: DateTime
  label: string
  counts: Record<Severity, number>
  total: number
}

function AnalyticsPanel(props: {
  trend: { buckets: TrendBucket[]; max: number }
  status: Record<Status, number>
  topProjects: Array<{ name: string; total: number; critical: number; high: number }>
  recent: { last24: number; last7: number }
  total: number
}): JSX.Element {
  // Stacked bar chart. Each day = a column; within the column severities
  // stack from critical → info (top → bottom in render order so critical
  // sits visually at the top of the bar). Height is proportional to the
  // global max across the 14-day window so peaks are easy to spot.
  const maxHeight = 96
  const safeMax = () => Math.max(1, props.trend.max)
  // Order critical → info so the bar bottom-to-top reads info → critical
  // when we render via flex-col-reverse (most severe on top of stack).
  const stackOrder: Severity[] = ["info", "low", "medium", "high", "critical"]
  // Status palette: open is critical-tinted, fixed is success, ignored is muted.
  const STATUS_COLOR: Record<Status, string> = {
    open: SEVERITY_BAR_CSS.critical,
    fixed: SEVERITY_BAR_CSS.low,
    ignored: SEVERITY_BAR_CSS.info,
  }
  const statusTotal = () => props.status.open + props.status.fixed + props.status.ignored
  const statusPct = (s: Status) => {
    const t = statusTotal()
    if (t === 0) return 0
    return Math.round((props.status[s] / t) * 100)
  }
  return (
    <div class="shrink-0 mx-6 mt-4 rounded-lg border border-border-weak-base bg-surface-raised-base">
      {/* Summary chips row */}
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border-weak-base rounded-t-lg overflow-hidden">
        <SummaryChip label="总漏洞数" value={props.total} hint="累计所有任务" />
        <SummaryChip
          label="近 24 小时"
          value={props.recent.last24}
          hint="最新发现速率"
          accent="var(--text-interactive-base)"
        />
        <SummaryChip
          label="近 7 天"
          value={props.recent.last7}
          hint="本周新增"
          accent="var(--text-interactive-base)"
        />
        <SummaryChip
          label="未修复"
          value={props.status.open}
          hint={`占比 ${statusPct("open")}%`}
          accent={SEVERITY_BAR_CSS.critical}
        />
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 p-4">
        {/* Time trend — last 14 days */}
        <div class="lg:col-span-2 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <Icon name="arrow-up" size="small" />
              <span class="text-13-medium text-text-strong">漏洞发现趋势</span>
              <span class="text-11-regular text-text-weaker">最近 14 天</span>
            </div>
            <div class="flex items-center gap-2 flex-wrap">
              <For each={SEVERITY_ORDER}>
                {(s) => (
                  <span class="inline-flex items-center gap-1 text-11-regular text-text-weak">
                    <span
                      class="inline-block size-2 rounded-sm"
                      style={{ "background-color": SEVERITY_BAR_CSS[s] }}
                    />
                    {SEVERITY_LABEL[s]}
                  </span>
                )}
              </For>
            </div>
          </div>
          <div
            class="flex items-end gap-1.5 px-1"
            style={{ height: `${maxHeight + 28}px` }}
          >
            <For each={props.trend.buckets}>
              {(b) => {
                const tooltip = () => {
                  const parts = [`${b.label}: 共 ${b.total} 条`]
                  for (const s of SEVERITY_ORDER) {
                    if (b.counts[s] > 0) parts.push(`${SEVERITY_LABEL[s]} ${b.counts[s]}`)
                  }
                  return parts.join("\n")
                }
                return (
                  <div class="flex-1 flex flex-col items-center gap-1 min-w-0">
                    <div
                      class="w-full flex flex-col-reverse rounded-sm overflow-hidden bg-surface-inset-base"
                      style={{ height: `${maxHeight}px` }}
                      title={tooltip()}
                    >
                      <Show when={b.total > 0}>
                        <For each={stackOrder}>
                          {(s) => {
                            const c = b.counts[s]
                            if (c === 0) return null
                            const h = (c / safeMax()) * maxHeight
                            return (
                              <div
                                style={{
                                  height: `${h}px`,
                                  "background-color": SEVERITY_BAR_CSS[s],
                                  "min-height": "2px",
                                }}
                              />
                            )
                          }}
                        </For>
                      </Show>
                    </div>
                    <span class="text-[10px] text-text-weaker tabular-nums truncate w-full text-center">
                      {b.label}
                    </span>
                  </div>
                )
              }}
            </For>
          </div>

          {/* Line chart — daily total vs cumulative running total. Uses
              percentage-based SVG coords (preserveAspectRatio="none") so the
              chart fills whatever width its parent column happens to be. */}
          <TrendLineChart buckets={props.trend.buckets} />
        </div>

        {/* Right column: status breakdown + top projects */}
        <div class="flex flex-col gap-4">
          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <Icon name="sliders" size="small" />
              <span class="text-13-medium text-text-strong">状态分布</span>
            </div>
            <Show
              when={statusTotal() > 0}
              fallback={<div class="text-11-regular text-text-weaker">暂无数据</div>}
            >
              <div class="flex h-2 w-full rounded-full overflow-hidden bg-surface-inset-base">
                <For each={["open", "fixed", "ignored"] as Status[]}>
                  {(s) => {
                    const pct = statusPct(s)
                    if (pct === 0) return null
                    return (
                      <div
                        style={{ width: `${pct}%`, "background-color": STATUS_COLOR[s] }}
                        title={`${STATUS_LABEL[s]} ${props.status[s]} (${pct}%)`}
                      />
                    )
                  }}
                </For>
              </div>
              <div class="flex flex-col gap-1 mt-1">
                <For each={["open", "fixed", "ignored"] as Status[]}>
                  {(s) => (
                    <div class="flex items-center justify-between text-11-regular">
                      <span class="inline-flex items-center gap-1.5 text-text-weak">
                        <span
                          class="inline-block size-2 rounded-sm"
                          style={{ "background-color": STATUS_COLOR[s] }}
                        />
                        {STATUS_LABEL[s]}
                      </span>
                      <span class="tabular-nums text-text-base">
                        {props.status[s]}
                        <span class="text-text-weaker ml-1">({statusPct(s)}%)</span>
                      </span>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </div>

          <div class="flex flex-col gap-2">
            <div class="flex items-center gap-2">
              <Icon name="models" size="small" />
              <span class="text-13-medium text-text-strong">Top 项目</span>
              <span class="text-11-regular text-text-weaker">按漏洞数</span>
            </div>
            <Show
              when={props.topProjects.length > 0}
              fallback={<div class="text-11-regular text-text-weaker">暂无数据</div>}
            >
              <div class="flex flex-col gap-1.5">
                <For each={props.topProjects}>
                  {(p) => {
                    const pct = Math.max(
                      4,
                      Math.round((p.total / props.topProjects[0].total) * 100),
                    )
                    return (
                      <div class="flex flex-col gap-0.5" title={`严重 ${p.critical} · 高危 ${p.high}`}>
                        <div class="flex items-center justify-between text-11-regular">
                          <span class="truncate text-text-base">{p.name}</span>
                          <span class="tabular-nums text-text-weak ml-2 shrink-0">
                            {p.total}
                            <Show when={p.critical + p.high > 0}>
                              <span
                                class="ml-1.5"
                                style={{ color: SEVERITY_TEXT_CSS.critical }}
                              >
                                ●{p.critical + p.high}
                              </span>
                            </Show>
                          </span>
                        </div>
                        <div class="h-1 w-full rounded-full bg-surface-inset-base overflow-hidden">
                          <div
                            class="h-full"
                            style={{
                              width: `${pct}%`,
                              "background-color":
                                p.critical > 0
                                  ? SEVERITY_BAR_CSS.critical
                                  : p.high > 0
                                    ? SEVERITY_BAR_CSS.high
                                    : "var(--text-interactive-base)",
                            }}
                          />
                        </div>
                      </div>
                    )
                  }}
                </For>
              </div>
            </Show>
          </div>
        </div>
      </div>
    </div>
  )
}

function TrendLineChart(props: { buckets: TrendBucket[] }): JSX.Element {
  // SVG geometry — using a fixed viewBox keeps the math simple while
  // `preserveAspectRatio="none"` lets the chart stretch to the container
  // width. Height is fixed in the parent so the line keeps its proportions.
  const W = 600
  const H = 120
  const PAD_X = 8
  const PAD_TOP = 14
  const PAD_BOTTOM = 22

  const series = () => {
    const buckets = props.buckets
    const n = buckets.length
    const daily = buckets.map((b) => b.total)
    const cumulative: number[] = []
    let acc = 0
    for (const v of daily) {
      acc += v
      cumulative.push(acc)
    }
    const maxDaily = Math.max(1, ...daily)
    const maxCum = Math.max(1, ...cumulative)
    const x = (i: number) => PAD_X + (i * (W - 2 * PAD_X)) / Math.max(1, n - 1)
    const yFor = (v: number, max: number) => {
      const usable = H - PAD_TOP - PAD_BOTTOM
      return PAD_TOP + usable - (v / max) * usable
    }
    const dailyPts = daily.map((v, i) => ({ x: x(i), y: yFor(v, maxDaily), v, label: buckets[i].label }))
    const cumPts = cumulative.map((v, i) => ({ x: x(i), y: yFor(v, maxCum), v, label: buckets[i].label }))
    const baseline = H - PAD_BOTTOM
    const path = (pts: { x: number; y: number }[]) =>
      pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")
    const area = (pts: { x: number; y: number }[]) => {
      if (pts.length === 0) return ""
      const head = `M${pts[0].x.toFixed(2)},${baseline.toFixed(2)}`
      const line = pts.map((p) => `L${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(" ")
      const tail = `L${pts[pts.length - 1].x.toFixed(2)},${baseline.toFixed(2)} Z`
      return `${head} ${line} ${tail}`
    }
    return {
      daily: dailyPts,
      cumulative: cumPts,
      dailyPath: path(dailyPts),
      dailyArea: area(dailyPts),
      cumPath: path(cumPts),
      maxDaily,
      maxCum,
      total: acc,
    }
  }

  const colorDaily = "var(--text-interactive-base)"
  const colorCum = SEVERITY_BAR_CSS.high
  const gradientId = `vuln-trend-area-${Math.random().toString(36).slice(2, 8)}`

  return (
    <div class="flex flex-col gap-2 mt-2">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <Icon name="arrow-up" size="small" />
          <span class="text-13-medium text-text-strong">发现速率折线</span>
          <span class="text-11-regular text-text-weaker">每日 / 累计</span>
        </div>
        <div class="flex items-center gap-3 text-11-regular text-text-weak">
          <span class="inline-flex items-center gap-1">
            <span class="inline-block w-3 h-[2px]" style={{ "background-color": colorDaily }} />
            每日
          </span>
          <span class="inline-flex items-center gap-1">
            <span
              class="inline-block w-3 h-[2px]"
              style={{ "background-color": colorCum, "border-top": `1px dashed ${colorCum}` }}
            />
            累计
          </span>
        </div>
      </div>
      <div class="rounded-md bg-surface-inset-base p-2">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          class="w-full"
          style={{ height: "120px", display: "block" }}
        >
          <defs>
            <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color={colorDaily} stop-opacity="0.35" />
              <stop offset="100%" stop-color={colorDaily} stop-opacity="0" />
            </linearGradient>
          </defs>

          {/* Horizontal grid lines (3 bands) for visual reference. */}
          <For each={[0.25, 0.5, 0.75]}>
            {(p) => {
              const usable = H - PAD_TOP - PAD_BOTTOM
              const y = PAD_TOP + usable * p
              return (
                <line
                  x1={PAD_X}
                  x2={W - PAD_X}
                  y1={y}
                  y2={y}
                  stroke="var(--border-weak-base)"
                  stroke-width="1"
                  stroke-dasharray="2 4"
                  vector-effect="non-scaling-stroke"
                />
              )
            }}
          </For>

          {/* Daily area + line */}
          <path d={series().dailyArea} fill={`url(#${gradientId})`} />
          <path
            d={series().dailyPath}
            fill="none"
            stroke={colorDaily}
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
          />

          {/* Cumulative line — dashed so it reads as the secondary series */}
          <path
            d={series().cumPath}
            fill="none"
            stroke={colorCum}
            stroke-width="1.5"
            stroke-dasharray="4 3"
            stroke-linejoin="round"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
          />

          {/* Daily data points */}
          <For each={series().daily}>
            {(p) => (
              <g>
                <circle cx={p.x} cy={p.y} r="2.5" fill={colorDaily}>
                  <title>{`${p.label}: ${p.v} 条`}</title>
                </circle>
              </g>
            )}
          </For>

          {/* X-axis labels (every other day to avoid crowding) */}
          <For each={series().daily}>
            {(p, i) => {
              if (i() % 2 !== 0 && i() !== series().daily.length - 1) return null
              return (
                <text
                  x={p.x}
                  y={H - 6}
                  text-anchor="middle"
                  fill="var(--text-weaker)"
                  font-size="10"
                  style={{ "font-variant-numeric": "tabular-nums" }}
                >
                  {p.label}
                </text>
              )
            }}
          </For>
        </svg>
      </div>
    </div>
  )
}

function SummaryChip(props: { label: string; value: number; hint?: string; accent?: string }): JSX.Element {
  return (
    <div class="bg-surface-raised-base px-4 py-2.5 flex flex-col gap-0.5">
      <span class="text-11-regular text-text-weaker">{props.label}</span>
      <span
        class="text-[20px] font-bold leading-tight tabular-nums"
        style={{ color: props.accent ?? "var(--text-strong)" }}
      >
        {props.value}
      </span>
      <Show when={props.hint}>
        <span class="text-[10.5px] text-text-weaker">{props.hint}</span>
      </Show>
    </div>
  )
}
