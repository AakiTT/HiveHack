import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  onCleanup,
} from "solid-js"
import { produce } from "solid-js/store"
import { type Session } from "@hivehack-io/sdk/v2/client"
import { useNavigate } from "@solidjs/router"
import { DateTime } from "luxon"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { base64Encode } from "@hivehack-io/util/encode"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLayout, type LocalProject } from "@/context/layout"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"
import { buildVulnReportHtml, type VulnReportRow } from "@/utils/vuln-report"
import { DialogCreateTask, DialogBatchTasks } from "@/components/dialog-create-task"
import { DialogCreateScheduledTask, DialogScheduledTasks } from "@/components/dialog-create-scheduled-task"
import { DialogCreateProject } from "@/components/dialog-create-project"
import { DialogEditProject } from "@/components/dialog-edit-project"
import { displayName as projectDisplayName } from "@/pages/layout/helpers"

type TabType = "tasks" | "projects"

type SessionInfo = {
  id: string
  title?: string
  parentID?: string
  directory: string
  projectID?: string
  time: { created: number; updated: number; archived?: number }
}

type TaskRow = {
  session: SessionInfo
  directory: string
  projectName: string
}

type TaskStats = {
  tokens: number
  cost: number
  vulns: number
  agent?: string
  agents: string[]
  loaded: boolean
  error?: string
  prompt?: string
}

type FilterStatus = "all" | "active" | "idle"

// Metrics survive page unmounts — revisiting the tasks page reuses the
// previously fetched stats instead of re-pulling every task's full message
// history (each pull reads the entire session transcript), which is a large
// part of why the page felt frozen right after opening it.
const metricsCache = new Map<string, TaskStats>()

export default function TasksPage() {
  const sdk = useGlobalSDK()
  const sync = useGlobalSync()
  const layout = useLayout()
  const dialog = useDialog()
  const navigate = useNavigate()
  const language = useLanguage()
  const server = useServer()

  const [tab, setTab] = createSignal<TabType>("tasks")
  const [expanded, setExpanded] = createSignal<Set<string>>(new Set())

  // Mirror of Session.isDefaultTitle() in packages/hivehack: brand-new sessions
  // carry an auto-generated title like "New session - 2026-04-25T02:14:52.157Z"
  // until the agent renames them after the first turn. We DO NOT filter these
  // out at the data layer — a session that is currently busy/retry obviously
  // matters even if its title hasn't been replaced yet (otherwise the running
  // task disappears from the TASK page entirely). The filter is applied in
  // filteredTasks() with a status-aware bypass.
  const DEFAULT_TITLE_RE =
    /^(New session - |Child session - )\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

  const [taskVersion, setTaskVersion] = createSignal(0)
  createEffect(() => {
    sync.data.project.length
    setTaskVersion((v) => v + 1)
  })

  // Stable mirror of `tasks()` — reuses row references for unchanged sessions
  // so <For>'s identity-based keying does not unmount/remount every <tr>
  // each 6 s poll. Only changed rows get a new reference; same-id rows keep
  // their old object so the DOM stays put → no flicker.
  const [stableTasks, setStableTasks] = createSignal<TaskRow[]>([])

  const sameRow = (a: TaskRow, b: TaskRow) =>
    a.session.id === b.session.id &&
    a.session.title === b.session.title &&
    a.session.parentID === b.session.parentID &&
    a.session.time.created === b.session.time.created &&
    a.session.time.updated === b.session.time.updated &&
    a.session.time.archived === b.session.time.archived &&
    a.directory === b.directory &&
    a.projectName === b.projectName

  const mergeStable = (prev: TaskRow[], next: TaskRow[]): TaskRow[] => {
    if (prev.length === 0) return next
    const map = new Map(prev.map((r) => [r.session.id, r]))
    let reused = 0
    const merged = next.map((n) => {
      const old = map.get(n.session.id)
      if (old && sameRow(old, n)) {
        reused++
        return old
      }
      return n
    })
    // If everything reused AND lengths match, return previous array reference
    // entirely so memos that compare arrays by ref don't recompute.
    if (reused === next.length && reused === prev.length) return prev
    return merged
  }

  const [tasks, { refetch: refetchTasks }] = createResource(
    taskVersion,
    async () => {
      // Pull the canonical project list from SQLite — the session list query
      // is scoped to a single project on the server side, so we must fan out
      // per project to gather sessions across the entire workspace.
      const pr = await sdk.client.project.list().catch(() => null)
      type RawProject = { id?: string; worktree?: string; name?: string }
      const rawProjects = ((pr?.data ?? []) as RawProject[]).filter(
        (p) => !!p.worktree && !p.worktree.includes("hivehack-test"),
      ) as Array<Required<Pick<RawProject, "worktree">> & RawProject>

      const nameMap = new Map<string, string>()
      for (const p of rawProjects) {
        nameMap.set(p.worktree, projectDisplayName({ name: p.name, worktree: p.worktree }))
      }
      // Also seed name fallbacks from the locally-tracked sync.data.project
      // (covers projects opened in the sidebar but not yet present in the
      // canonical list).
      for (const p of sync.data.project) {
        if (!nameMap.has(p.worktree)) {
          nameMap.set(p.worktree, projectDisplayName({ name: p.name, worktree: p.worktree }))
        }
      }

      const directories = Array.from(nameMap.keys())
      if (directories.length === 0) return [] as TaskRow[]

      const lists = await Promise.all(
        directories.map((dir) =>
          sdk.client.session.list({ directory: dir, roots: true }).catch(() => null),
        ),
      )

      const rows: TaskRow[] = []
      directories.forEach((dir, i) => {
        const sessions = ((lists[i]?.data ?? []) as SessionInfo[]).filter((s) => !s.time?.archived)
        for (const s of sessions) {
          rows.push({
            session: s,
            directory: s.directory || dir,
            projectName: nameMap.get(s.directory || dir) || dir.split(/[\\/]/).filter(Boolean).pop() || "—",
          })
        }
      })

      return rows.sort(
        (a, b) =>
          (b.session.time.updated ?? b.session.time.created) -
          (a.session.time.updated ?? a.session.time.created),
      )
    },
  )

  // Pipe resource → stable mirror. Effect re-runs on every successful fetch.
  createEffect(() => {
    const fresh = tasks()
    if (!fresh) return
    setStableTasks((prev) => mergeStable(prev, fresh))
  })

  const [statuses, setStatuses] = createSignal<Record<string, string>>({})

  const refreshStatuses = async () => {
    // Fetch status from ALL project directories since tasks span multiple projects
    const directories = new Set<string>()
    for (const row of stableTasks()) {
      directories.add(row.directory)
    }
    const merged: Record<string, string> = {}
    await Promise.all(
      Array.from(directories).map(async (dir) => {
        const r = await sdk.client.session.status({ directory: dir }).catch(() => null)
        const map = (r?.data ?? {}) as Record<string, unknown>
        for (const [id, value] of Object.entries(map)) {
          if (typeof value === "string") merged[id] = value
          else if (value && typeof value === "object" && "type" in value) merged[id] = (value as { type: string }).type
        }
      }),
    )
    setStatuses(merged)
  }

  // Refresh status on mount + every 6s. While polling, also refresh metrics
  // for any task that is currently running so token/vuln counts grow live
  // without forcing the user to click "刷新统计".
  let statusTimer: ReturnType<typeof setInterval> | undefined
  let metricsBootstrapped = false
  let metricsIdle: number | undefined
  const refreshActiveMetrics = async () => {
    const list = stableTasks()
    const active = list.filter((t) => isActive(t.session))
    if (active.length === 0) return
    await fetchStats(active.map((t) => t.directory))
  }
  const tick = async () => {
    await refreshStatuses()
    void refetchTasks()
    void refreshActiveMetrics()
  }
  const startStatusPoll = () => {
    if (statusTimer) return
    void tick()
    statusTimer = setInterval(() => void tick(), 6000)
  }
  // Best-effort start once tasks are first available, plus a one-shot
  // metrics fetch so the table is populated immediately on first render.
  createEffect(() => {
    if (stableTasks().length === 0) return
    startStatusPoll()
    if (metricsBootstrapped) return
    metricsBootstrapped = true
    // Let the table render and become interactive first — pulling every
    // task's full message history immediately on open is what freezes the
    // page. Schedule the initial pull for an idle slot.
    const ric = window.requestIdleCallback?.bind(window)
    metricsIdle = ric
      ? ric(() => void refreshAll(true), { timeout: 3000 })
      : window.setTimeout(() => void refreshAll(true), 1000)
  })
  onCleanup(() => {
    if (statusTimer) clearInterval(statusTimer)
    if (metricsIdle !== undefined) {
      if (window.cancelIdleCallback) window.cancelIdleCallback(metricsIdle)
      else clearTimeout(metricsIdle)
    }
  })

  const [metrics, setMetrics] = createSignal<Record<string, TaskStats>>(
    Object.fromEntries([...metricsCache].filter(([, v]) => !v.error)),
  )
  const applyMetrics = (id: string, stats: TaskStats) => {
    metricsCache.set(id, stats)
    setMetrics((prev) => ({ ...prev, [id]: stats }))
  }
  const [refreshingId, setRefreshingId] = createSignal<string | null>(null)
  const [refreshingAll, setRefreshingAll] = createSignal(false)

  type Metric = {
    sessionID: string
    tokens: number
    cost: number
    agents: string[]
    prompt?: string
    vulns: number
  }

  // Pull aggregated stats for every session under the given directories via
  // the server-side session.metrics SQL aggregate — ONE request per project
  // instead of one full-transcript pull (session.messages) per task, which
  // is what froze the page when the workspace had many sessions.
  const fetchStats = async (directories: Iterable<string>) => {
    const dirs = [...new Set(directories)]
    await Promise.all(
      dirs.map(async (dir) => {
        const r = await sdk.client.session.metrics({ directory: dir }).catch(() => null)
        const list = (r?.data ?? []) as Metric[]
        for (const m of list) {
          if (!m?.sessionID) continue
          applyMetrics(m.sessionID, {
            tokens: m.tokens ?? 0,
            cost: m.cost ?? 0,
            vulns: m.vulns ?? 0,
            agent: m.agents?.[0],
            agents: m.agents ?? [],
            loaded: true,
            prompt: m.prompt,
          })
        }
      }),
    )
  }

  const refreshOne = async (row: TaskRow) => {
    if (refreshingId() === row.session.id) return
    setRefreshingId(row.session.id)
    await fetchStats([row.directory])
    setRefreshingId(null)
  }

  const [exportingId, setExportingId] = createSignal<string | null>(null)
  const exportTask = async (row: TaskRow) => {
    if (exportingId()) return
    setExportingId(row.session.id)
    try {
      const r = await sdk.client.session
        .vulnerability({ sessionID: row.session.id, directory: row.directory })
        .catch(() => null)
      const vulns = (r?.data ?? []) as VulnReportRow["vuln"][]
      if (vulns.length === 0) {
        showToast({ variant: "error", title: "该任务下没有漏洞可导出" })
        return
      }
      const sessionTitle = row.session.title || row.session.id
      const reportRows: VulnReportRow[] = vulns.map((v) => ({
        vuln: v,
        sessionTitle,
        projectName: row.projectName,
      }))
      const scope = `任务-${sessionTitle}`
      const html = buildVulnReportHtml(reportRows, scope)
      const blob = new Blob([html], { type: "text/html;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      const ts = DateTime.now().toFormat("yyyyMMdd-HHmmss")
      a.download = `HiveHack漏洞报告-${row.projectName}-${sessionTitle}-${ts}.html`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      showToast({ variant: "success", title: "已导出", description: a.download })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "导出失败", description: message })
    } finally {
      setExportingId(null)
    }
  }

  const refreshAll = async (uncachedOnly = false) => {
    if (refreshingAll()) return
    setRefreshingAll(true)
    const all = filteredTasks()
    // The automatic initial pull only fetches for projects that still have
    // uncached tasks; the manual "刷新统计" button forces a full refresh.
    const visible = uncachedOnly
      ? all.filter((row) => !metricsCache.has(row.session.id))
      : all
    await fetchStats(visible.map((row) => row.directory))
    setRefreshingAll(false)
  }

  const [search, setSearch] = createSignal("")
  const [filterDirectory, setFilterDirectory] = createSignal<string>("")
  const [filterStatus, setFilterStatus] = createSignal<FilterStatus>("all")
  // Filter by agent type — populated from each task's metrics().agents.
  // "" means 全部；__none__ matches tasks for which no agent is recorded yet.
  const [filterAgent, setFilterAgent] = createSignal<string>("")

  // Aggregate the set of agents observed across all loaded task metrics so the
  // dropdown only offers values that actually appear in the current workspace.
  const agentOptions = createMemo(() => {
    const set = new Set<string>()
    for (const m of Object.values(metrics())) {
      for (const a of m.agents ?? []) set.add(a)
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b))
  })

  // ── Sorting ──
  type SortKey = "title" | "project" | "status" | "elapsed" | "tokens" | "vulns" | "updated"
  const [sortKey, setSortKey] = createSignal<SortKey>("updated")
  const [sortDir, setSortDir] = createSignal<"asc" | "desc">("desc")

  // Lower number sorts first when ascending. Running tasks come before idle.
  const STATUS_RANK: Record<string, number> = { busy: 0, retry: 1, queued: 2, idle: 3 }
  const sortValue = (row: TaskRow, key: SortKey): number | string => {
    switch (key) {
      case "title":
        return (row.session.title ?? "").toLowerCase()
      case "project":
        return row.projectName.toLowerCase()
      case "status": {
        const v = statuses()[row.session.id] ?? "idle"
        return STATUS_RANK[v] ?? 99
      }
      case "elapsed": {
        const start = row.session.time.created
        const end = row.session.time.updated ?? Date.now()
        return Math.max(0, end - start)
      }
      case "tokens":
        return metrics()[row.session.id]?.tokens ?? 0
      case "vulns":
        return metrics()[row.session.id]?.vulns ?? 0
      case "updated":
        return row.session.time.updated ?? row.session.time.created
    }
  }
  const toggleSort = (key: SortKey) => {
    if (sortKey() === key) {
      setSortDir(sortDir() === "asc" ? "desc" : "asc")
      return
    }
    setSortKey(key)
    // Text columns default to ascending; numeric/time columns default to descending.
    setSortDir(key === "title" || key === "project" ? "asc" : "desc")
  }

  const SortHeader = (p: {
    skey: SortKey
    label: string
    align?: "left" | "right" | "center"
    extra?: string
  }) => {
    const active = () => sortKey() === p.skey
    const align = p.align ?? "left"
    const alignClass =
      align === "right" ? "text-right" : align === "center" ? "text-center" : "text-left"
    const wrapClass =
      align === "center"
        ? "inline-flex items-center justify-center gap-1"
        : "inline-flex items-center gap-1"
    return (
      <th
        class={`font-normal py-2 border-b border-border-weak-base cursor-pointer hover:text-text-base select-none ${p.extra ?? "px-3"} ${alignClass}`}
        classList={{ "text-text-base": active() }}
        onClick={() => toggleSort(p.skey)}
      >
        <span
          class={wrapClass}
          classList={{ "flex-row-reverse": align === "right" }}
        >
          <span>{p.label}</span>
          <Show
            when={active()}
            fallback={<Icon name="selector" size="small" class="opacity-30" />}
          >
            <Icon
              name="arrow-up"
              size="small"
              class={sortDir() === "desc" ? "rotate-180" : ""}
            />
          </Show>
        </span>
      </th>
    )
  }

  const projectOptions = createMemo(() => {
    const known = sync.data.project
    const dirs = new Set(known.map((p) => p.worktree))
    const extra: Array<{ worktree: string; name?: string }> = []
    for (const t of stableTasks()) {
      if (!dirs.has(t.directory)) {
        dirs.add(t.directory)
        extra.push({ worktree: t.directory, name: t.projectName })
      }
    }
    return [...known, ...extra]
  })

  // Status types from backend: "idle" | "busy" | "retry".
  const isActive = (s: SessionInfo) => {
    const v = statuses()[s.id]
    return v === "busy" || v === "retry"
  }
  const statusLabel = (s: SessionInfo) => {
    const v = statuses()[s.id]
    if (v === "busy") return "运行中"
    if (v === "retry") return "重试中"
    if (v === "queued") return "等待中"
    return "空闲"
  }

  const filteredTasks = createMemo(() => {
    const list = stableTasks()
    const q = search().trim().toLowerCase()
    const dir = filterDirectory()
    const fs = filterStatus()
    const fa = filterAgent()
    const met = metrics()
    const out = list.filter((t) => {
      if (dir && t.directory !== dir) return false
      // Agent filter: skip rows whose loaded metrics don't include the chosen
      // agent. Tasks whose metrics haven't loaded yet are kept visible to
      // avoid hiding fresh sessions during the first poll.
      if (fa) {
        const m = met[t.session.id]
        if (m?.loaded) {
          if (fa === "__none__") {
            if ((m.agents?.length ?? 0) > 0) return false
          } else if (!(m.agents ?? []).includes(fa)) {
            return false
          }
        }
      }
      const active = isActive(t.session)
      // Hide brand-new placeholder sessions whose title hasn't been replaced
      // yet — UNLESS they're currently running. Otherwise live tasks disappear
      // because the agent only renames after the first turn completes.
      if (
        !active &&
        t.session.title &&
        DEFAULT_TITLE_RE.test(t.session.title)
      ) {
        return false
      }
      if (fs === "active" && !active) return false
      if (fs === "idle" && active) return false
      if (!q) return true
      const title = (t.session.title ?? "").toLowerCase()
      return (
        title.includes(q) ||
        t.projectName.toLowerCase().includes(q) ||
        t.session.id.toLowerCase().includes(q)
      )
    })
    const key = sortKey()
    const dir2 = sortDir() === "asc" ? 1 : -1
    return [...out].sort((a, b) => {
      const av = sortValue(a, key)
      const bv = sortValue(b, key)
      if (av < bv) return -1 * dir2
      if (av > bv) return 1 * dir2
      return 0
    })
  })

  const totalTokens = createMemo(() =>
    Object.values(metrics()).reduce((sum, m) => sum + (m.tokens ?? 0), 0),
  )
  const totalCost = createMemo(() =>
    Object.values(metrics()).reduce((sum, m) => sum + (m.cost ?? 0), 0),
  )
  const totalVulns = createMemo(() =>
    Object.values(metrics()).reduce((sum, m) => sum + (m.vulns ?? 0), 0),
  )
  const activeCount = createMemo(() => filteredTasks().filter((t) => isActive(t.session)).length)

  // ── Expandable analytics panel (mirrors VULN page) ──────────────────────
  // Collapsed by default so the existing 4-card stats row stays the primary
  // view. Aggregations run off `stableTasks()` so trend / breakdown numbers
  // include the full workspace, NOT the filter-narrowed subset — operators
  // expect overview metrics to be invariant w.r.t. the filter bar.
  const [analyticsExpanded, setAnalyticsExpanded] = createSignal(false)

  const TREND_DAYS = 14
  const taskTrend = createMemo(() => {
    const today = DateTime.now().startOf("day")
    const buckets: Array<{
      day: DateTime
      label: string
      active: number
      idle: number
      total: number
    }> = []
    for (let i = TREND_DAYS - 1; i >= 0; i--) {
      const day = today.minus({ days: i })
      buckets.push({ day, label: day.toFormat("MM-dd"), active: 0, idle: 0, total: 0 })
    }
    const start = today.minus({ days: TREND_DAYS - 1 }).toMillis()
    for (const t of stableTasks()) {
      const ts = t.session.time.created
      if (!ts || ts < start) continue
      const idx = Math.floor((ts - start) / 86400_000)
      if (idx < 0 || idx >= TREND_DAYS) continue
      const b = buckets[idx]
      b.total++
      if (isActive(t.session)) b.active++
      else b.idle++
    }
    const max = buckets.reduce((m, b) => Math.max(m, b.total), 0)
    return { buckets, max }
  })

  const taskStatusBreakdown = createMemo(() => {
    const acc = { busy: 0, retry: 0, queued: 0, idle: 0 }
    const sts = statuses()
    for (const t of stableTasks()) {
      const v = sts[t.session.id] ?? "idle"
      if (v === "busy") acc.busy++
      else if (v === "retry") acc.retry++
      else if (v === "queued") acc.queued++
      else acc.idle++
    }
    return acc
  })

  const topProjectsByTasks = createMemo(() => {
    const map = new Map<string, { name: string; total: number; active: number }>()
    for (const t of stableTasks()) {
      const cur = map.get(t.projectName) ?? { name: t.projectName, total: 0, active: 0 }
      cur.total++
      if (isActive(t.session)) cur.active++
      map.set(t.projectName, cur)
    }
    return Array.from(map.values()).sort((a, b) => b.total - a.total).slice(0, 5)
  })

  const taskRecentStats = createMemo(() => {
    const now = Date.now()
    const d24 = now - 86400_000
    const d7 = now - 7 * 86400_000
    let last24 = 0
    let last7 = 0
    for (const t of stableTasks()) {
      const ts = t.session.time.created
      if (ts >= d24) last24++
      if (ts >= d7) last7++
    }
    return { last24, last7 }
  })

  const fmtNumber = (n: number) => {
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
    if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
    return String(n)
  }
  const fmtCost = (n: number) => (n > 0 ? `$${n.toFixed(4)}` : "—")

  const openTask = (row: TaskRow) => {
    layout.projects.open(row.directory)
    navigate(`/${base64Encode(row.directory)}/session/${row.session.id}`)
  }

  const abortTask = async (row: TaskRow) => {
    try {
      await sdk.client.session.abort({ sessionID: row.session.id, directory: row.directory })
      showToast({ variant: "success", title: "已中止任务" })
      void refreshStatuses()
    } catch (err) {
      showToast({
        variant: "error",
        title: "中止失败",
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const deleteTask = async (row: TaskRow) => {
    if (!confirm(`删除任务「${row.session.title ?? row.session.id}」？此操作不可恢复。`)) return
    try {
      await sdk.client.session.delete({ sessionID: row.session.id, directory: row.directory })
      showToast({ variant: "success", title: "已删除" })
      const [, setStore] = sync.child(row.directory, { bootstrap: false })
      setStore(
        "session",
        produce((arr: Session[]) => {
          const idx = arr.findIndex((s) => s.id === row.session.id)
          if (idx >= 0) arr.splice(idx, 1)
        }),
      )
      if (!row.session.parentID) {
        setStore("sessionTotal", (v: number) => Math.max(0, v - 1))
      }
      await refetchTasks()
    } catch (err) {
      showToast({
        variant: "error",
        title: "删除失败",
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const clearFilteredTasks = async () => {
    const targets = filteredTasks()
    if (targets.length === 0) {
      showToast({ variant: "default", title: "没有可清空的任务" })
      return
    }
    const statusLabel = filterStatus() === "all" ? "" : filterStatus() === "active" ? "运行中" : "已完成"
    if (!confirm(`确定清空当前 ${targets.length} 个${statusLabel}任务？\n此操作不可恢复。`)) return
    const ok: TaskRow[] = []
    const failed: { row: TaskRow; err: unknown }[] = []
    for (const row of targets) {
      try {
        await sdk.client.session.delete({ sessionID: row.session.id, directory: row.directory })
        ok.push(row)
      } catch (err) {
        failed.push({ row, err })
      }
    }
    const storeMap = new Map<string, [any, any]>()
    for (const row of ok) {
      if (!storeMap.has(row.directory)) {
        storeMap.set(row.directory, sync.child(row.directory, { bootstrap: false }))
      }
    }
    for (const row of ok) {
      const [, setStore] = storeMap.get(row.directory)!
      setStore(
        "session",
        produce((arr: Session[]) => {
          const idx = arr.findIndex((s) => s.id === row.session.id)
          if (idx >= 0) arr.splice(idx, 1)
        }),
      )
      if (!row.session.parentID) {
        setStore("sessionTotal", (v: number) => Math.max(0, v - 1))
      }
    }
    if (failed.length === 0) {
      showToast({ variant: "success", title: `已清空 ${ok.length} 个任务` })
    } else {
      showToast({
        variant: "error",
        title: `已清空 ${ok.length} 个，失败 ${failed.length} 个`,
        description: failed.map((f) => f.row.session.title ?? f.row.session.id).join("; "),
      })
    }
    await refetchTasks()
  }

  const onCreated = async () => {
    await refetchTasks()
    void refreshStatuses()
  }

  const showCreate = () =>
    dialog.show(() => (
      <DialogCreateTask defaultDirectory={filterDirectory() || undefined} onCreated={onCreated} />
    ))
  const showBatch = () =>
    dialog.show(() => (
      <DialogBatchTasks defaultDirectory={filterDirectory() || undefined} onCreated={onCreated} />
    ))
  const showSchedule = () =>
    dialog.show(() => (
      <DialogCreateScheduledTask defaultDirectory={filterDirectory() || undefined} onCreated={onCreated} />
    ))
  const showScheduleList = () => dialog.show(() => <DialogScheduledTasks onChanged={onCreated} />)

  const elapsed = (s: SessionInfo) => {
    const start = s.time.created
    const end = s.time.updated ?? Date.now()
    const ms = Math.max(0, end - start)
    if (ms < 60_000) return `${Math.round(ms / 1000)}秒`
    if (ms < 3_600_000) return `${Math.round(ms / 60_000)}分`
    if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}小时`
    return `${(ms / 86_400_000).toFixed(1)}天`
  }

  // ── Project tab helpers ──
  type ProjectStats = { total: number; active: number; tokens: number; cost: number; vulns: number }

  // Show ALL projects from the server (sync.data.project), not just the ones
  // currently opened in the sidebar. Otherwise projects deleted from sidebar
  // become "orphaned" (still in DB but invisible/un-deletable in UI).
  // The global project is the real default project now. Only legacy "/" rows
  // are treated as synthetic.
  const projectList = createMemo<LocalProject[]>(() => {
    const opened = layout.projects.list() as LocalProject[]
    const openedByWorktree = new Map(opened.map((p) => [p.worktree, p]))
    const all = sync.data.project ?? []
    const merged: LocalProject[] = []
    for (const p of all) {
      if (!p?.id) continue
      const existing = openedByWorktree.get(p.worktree)
      if (existing) {
        merged.push(existing)
        openedByWorktree.delete(p.worktree)
        continue
      }
      merged.push({
        id: p.id,
        worktree: p.worktree,
        name: p.name,
        icon: p.icon,
        expanded: false,
      } as LocalProject)
    }
    // Append any locally-tracked projects that aren't in server list (edge case).
    for (const remaining of openedByWorktree.values()) merged.push(remaining)
    // Pin the default project to the top.
    const rootIdx = merged.findIndex((p) => p.id === "global" || p.worktree === "/")
    if (rootIdx > 0) {
      const [root] = merged.splice(rootIdx, 1)
      merged.unshift(root)
    }
    return merged
  })

  const projectStats = createMemo(() => {
    const all = stableTasks()
    const sts = statuses()
    const met = metrics()
    const map: Record<string, ProjectStats> = {}
    for (const p of projectList()) {
      map[p.worktree] = { total: 0, active: 0, tokens: 0, cost: 0, vulns: 0 }
    }
    for (const row of all) {
      const s = map[row.directory]
      if (!s) continue
      s.total++
      const v = sts[row.session.id]
      if (v === "busy" || v === "retry") s.active++
      const m = met[row.session.id]
      if (m?.loaded) {
        s.tokens += m.tokens
        s.cost += m.cost
        s.vulns += m.vulns
      }
    }
    return map
  })

  const showCreateProject = () =>
    dialog.show(() => (
      <DialogCreateProject
        onCreated={(dir) => {
          layout.projects.open(dir)
          void refetchTasks()
        }}
      />
    ))

  const showEditProject = (p: LocalProject) =>
    dialog.show(() => <DialogEditProject project={p} />)

  const deleteProject = async (p: LocalProject) => {
    // The synthetic system-root project ("/" worktree) is the only one we
    // genuinely cannot delete — it represents "no project context" and is
    // never persisted to disk. Reject early with a clear toast.
    if (p.id === "global" || p.worktree === "/") {
      showToast({ variant: "error", title: "无法删除此项目", description: "默认项目由 HiveHack 内部使用。" })
      return
    }
    // Try to resolve a real backend project id. `p.id` may be missing or
    // synthetically "global" when metadata was never fetched (e.g. ghost
    // sidebar entry created by an old session). Look it up by worktree.
    let projectID = p.id && p.id !== "global" ? p.id : ""
    if (!projectID) {
      const real = (sync.data.project ?? []).find(
        (x) => x.worktree === p.worktree && x.id && x.id !== "global",
      )
      projectID = real?.id ?? ""
    }
    // No real backend record — this is a pure local sidebar entry. Offer
    // to remove it from the UI without hitting the server.
    if (!projectID) {
      if (!confirm(`项目「${p.name || p.worktree}」未在服务器注册，是否仅从列表移除？`)) return
      layout.projects.close(p.worktree)
      sync.set("project", (prev) => prev.filter((x) => x.worktree !== p.worktree))
      await refetchTasks()
      return
    }
    if (!confirm(`确定删除项目「${p.name || p.worktree}」？\n项目文件夹及所有任务数据将被永久删除，此操作不可恢复。`)) return
    const conn = server.current
    if (!conn) {
      showToast({ variant: "error", title: "未连接服务" })
      return
    }
    const headers: Record<string, string> = { Accept: "application/json" }
    if (conn.http.password) {
      headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }
    try {
      const res = await fetch(sdk.url.replace(/\/+$/, "") + `/project/${projectID}`, {
        method: "DELETE",
        headers,
      })
      if (!res.ok) {
        const data = await res.json().catch(() => null) as { errors?: Array<{ message?: string }> } | null
        const msg = data?.errors?.[0]?.message || `请求失败 (${res.status})`
        showToast({ variant: "error", title: "删除失败", description: msg })
        return
      }
      layout.projects.close(p.worktree)
      sync.set("project", (prev) => prev.filter((x) => x.id !== projectID))
      await refetchTasks()
    } catch (err) {
      showToast({ variant: "error", title: "删除失败", description: err instanceof Error ? err.message : String(err) })
    }
  }

  const clearAllProjects = async () => {
    const targets = projectList().filter((p) => p.id && p.id !== "global" && p.worktree !== "/")
    if (targets.length === 0) {
      showToast({ variant: "default", title: "没有可清空的项目" })
      return
    }
    if (!confirm(`确定一键清空全部 ${targets.length} 个项目？\n所有项目文件夹及对应任务数据将被永久删除，此操作不可恢复。`)) return
    const conn = server.current
    if (!conn) {
      showToast({ variant: "error", title: "未连接服务" })
      return
    }
    const headers: Record<string, string> = { Accept: "application/json" }
    if (conn.http.password) {
      headers.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }
    const base = sdk.url.replace(/\/+$/, "")
    // Delete sequentially. Parallel deletes hammer the SQLite write lock and
    // race on Windows filesystem handles, producing spurious 500s. One at a
    // time is slower but reliable. Retry each failure once after a short
    // delay to absorb transient EBUSY/lock errors.
    const ok: typeof targets = []
    const failed: { p: (typeof targets)[number]; status: number }[] = []
    const del = async (p: (typeof targets)[number]) => {
      const res = await fetch(base + `/project/${p.id}`, { method: "DELETE", headers })
      return res.ok ? true : res.status
    }
    for (const p of targets) {
      let outcome = await del(p)
      if (outcome !== true) {
        await new Promise((r) => setTimeout(r, 600))
        outcome = await del(p)
      }
      if (outcome === true) {
        ok.push(p)
        layout.projects.close(p.worktree)
        sync.set("project", (prev) => prev.filter((x) => x.id !== p.id))
      } else {
        failed.push({ p, status: outcome })
      }
    }
    if (failed.length === 0) {
      showToast({ variant: "success", title: `已清空 ${ok.length} 个项目` })
    } else {
      showToast({
        variant: "error",
        title: `已清空 ${ok.length} 个，失败 ${failed.length} 个`,
        description: failed.map((r) => `${r.p.name || r.p.worktree} (${r.status})`).join("; "),
      })
    }
    await refetchTasks()
  }

  const toggleExpand = (worktree: string) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(worktree)) next.delete(worktree)
      else next.add(worktree)
      return next
    })
  }

  const tasksForProject = (worktree: string) =>
    stableTasks().filter((t) => t.directory === worktree)

  const fmtTime = (ts: number) => DateTime.fromMillis(ts).toRelative()

  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      {/* Header with tabs */}
      <div class="shrink-0 px-4 py-3 sm:px-6 sm:py-4 border-b border-border-weak-base flex flex-col lg:flex-row lg:items-center justify-between gap-4">
        <div class="flex flex-col sm:flex-row sm:items-center gap-3 sm:gap-6 justify-between w-full lg:w-auto">
          <div>
            <h1 class="text-[20px] font-bold text-text-strong leading-tight tracking-wider">TASK</h1>
            <p class="text-[13px] text-text-weak mt-0.5 hidden sm:block">跨项目管理与监控所有智能体任务与项目。</p>
          </div>
          <div class="flex items-center gap-1 self-start sm:self-auto">
            <button
              type="button"
              class="px-3 py-1 text-13-medium rounded transition-colors cursor-pointer"
              classList={{
                "bg-surface-interactive-base text-text-interactive-base": tab() === "tasks",
                "text-text-weak hover:text-text-base hover:bg-surface-base-hover": tab() !== "tasks",
              }}
              onClick={() => setTab("tasks")}
            >
              任务
            </button>
            <button
              type="button"
              class="px-3 py-1 text-13-medium rounded transition-colors cursor-pointer"
              classList={{
                "bg-surface-interactive-base text-text-interactive-base": tab() === "projects",
                "text-text-weak hover:text-text-base hover:bg-surface-base-hover": tab() !== "projects",
              }}
              onClick={() => setTab("projects")}
            >
              项目
            </button>
          </div>
        </div>
        <div class="flex flex-wrap items-center gap-1.5 shrink-0 w-full lg:w-auto">
          <Show when={tab() === "tasks"}>
            <Button
              variant="ghost"
              size="small"
              onClick={() => setAnalyticsExpanded(!analyticsExpanded())}
            >
              <Icon name={analyticsExpanded() ? "chevron-down" : "chevron-right"} size="small" />
              <span>{analyticsExpanded() ? "收起统计" : "统计概览"}</span>
            </Button>
            <Button variant="ghost" size="small" onClick={() => void refreshAll()} disabled={refreshingAll()}>
              <Show when={refreshingAll()} fallback={<Icon name="check-small" size="small" />}>
                <Spinner />
              </Show>
              <span>刷新统计</span>
            </Button>
            <Button variant="ghost" size="small" onClick={showBatch}>
              <Icon name="checklist" size="small" />
              <span>批量任务</span>
            </Button>
            <Button variant="ghost" size="small" onClick={showScheduleList}>
              <Icon name="refresh" size="small" />
              <span>定时任务</span>
            </Button>
            <Button variant="ghost" size="small" onClick={showSchedule}>
              <Icon name="plus-small" size="small" />
              <span>新建定时</span>
            </Button>
            <Button variant="primary" size="small" onClick={showCreate}>
              <Icon name="plus-small" size="small" />
              <span>新建任务</span>
            </Button>
          </Show>
          <Show when={tab() === "projects"}>
            <Button variant="ghost" size="small" onClick={() => void clearAllProjects()}>
              <Icon name="trash" size="small" />
              <span>一键清空</span>
            </Button>
            <Button variant="primary" size="small" onClick={showCreateProject}>
              <Icon name="plus-small" size="small" />
              <span>新建项目</span>
            </Button>
          </Show>
        </div>
      </div>

      {/* ── Tasks Tab ── */}
      <Show when={tab() === "tasks"}>
        {/* Expandable analytics panel — time trend + status breakdown +
            top projects. Mirrors the VULN page pattern; collapsed by
            default to keep the page compact. */}
        <Show when={analyticsExpanded()}>
          <TaskAnalyticsPanel
            trend={taskTrend()}
            status={taskStatusBreakdown()}
            topProjects={topProjectsByTasks()}
            recent={taskRecentStats()}
            total={stableTasks().length}
            active={Object.values(statuses()).filter((v) => v === "busy" || v === "retry").length}
          />
        </Show>

        {/* Stats summary */}
        <div class="shrink-0 flex sm:grid sm:grid-cols-4 overflow-x-auto sm:overflow-x-visible gap-2 px-4 py-3 sm:px-6 sm:py-4 scrollbar-none whitespace-nowrap">
          <div class="rounded-lg border border-border-weak-base bg-surface-raised-base px-3 py-2.5 sm:px-4 sm:py-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:bg-surface-base-hover flex-shrink-0 w-[145px] sm:w-auto">
            <div class="size-8 sm:size-9 shrink-0 rounded-md bg-surface-interactive-base/30 flex items-center justify-center text-icon-interactive-base">
              <Icon name="task" size="medium" />
            </div>
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] tracking-wide uppercase text-text-weaker">任务总数</span>
              <span class="text-[18px] sm:text-[20px] font-semibold leading-none tabular-nums text-text-strong">
                {filteredTasks().length}
              </span>
            </div>
          </div>

          <div class="rounded-lg border border-border-weak-base bg-surface-raised-base px-3 py-2.5 sm:px-4 sm:py-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:bg-surface-base-hover flex-shrink-0 w-[145px] sm:w-auto">
            <div
              class="size-8 sm:size-9 shrink-0 rounded-md flex items-center justify-center"
              classList={{
                "bg-icon-success-base/15 text-icon-success-base": activeCount() > 0,
                "bg-surface-inset-base text-text-weaker": activeCount() === 0,
              }}
            >
              <Icon name="console" size="medium" />
            </div>
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] tracking-wide uppercase text-text-weaker">运行中</span>
              <div class="flex items-center gap-1.5">
                <span
                  class="text-[18px] sm:text-[20px] font-semibold leading-none tabular-nums"
                  classList={{
                    "text-icon-success-base": activeCount() > 0,
                    "text-text-strong": activeCount() === 0,
                  }}
                >
                  {activeCount()}
                </span>
                <Show when={activeCount() > 0}>
                  <span class="size-1.5 rounded-full bg-icon-success-base a31-pulse" />
                </Show>
              </div>
            </div>
          </div>

          <div class="rounded-lg border border-border-weak-base bg-surface-raised-base px-3 py-2.5 sm:px-4 sm:py-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:bg-surface-base-hover flex-shrink-0 w-[165px] sm:w-auto">
            <div class="size-8 sm:size-9 shrink-0 rounded-md bg-surface-inset-base text-text-weak flex items-center justify-center">
              <Icon name="brain" size="medium" />
            </div>
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] tracking-wide uppercase text-text-weaker">Token 消耗</span>
              <div class="flex items-baseline gap-2">
                <span class="text-[18px] sm:text-[20px] font-semibold leading-none tabular-nums text-text-strong">
                  {totalTokens() > 0 ? fmtNumber(totalTokens()) : "—"}
                </span>
                <Show when={totalCost() > 0}>
                  <span class="text-[10px] sm:text-[11px] text-text-weaker tabular-nums">{fmtCost(totalCost())}</span>
                </Show>
              </div>
            </div>
          </div>

          <div class="rounded-lg border border-border-weak-base bg-surface-raised-base px-3 py-2.5 sm:px-4 sm:py-3 flex items-center gap-2.5 sm:gap-3 transition-colors hover:bg-surface-base-hover flex-shrink-0 w-[145px] sm:w-auto">
            <div
              class="size-8 sm:size-9 shrink-0 rounded-md flex items-center justify-center"
              classList={{
                "bg-icon-warning-base/15 text-icon-warning-base": totalVulns() > 0,
                "bg-surface-inset-base text-text-weaker": totalVulns() === 0,
              }}
            >
              <Icon name="circle-ban-sign" size="medium" />
            </div>
            <div class="flex flex-col gap-0.5 min-w-0">
              <span class="text-[10px] sm:text-[11px] tracking-wide uppercase text-text-weaker">发现漏洞</span>
              <span
                class="text-[18px] sm:text-[20px] font-semibold leading-none tabular-nums"
                classList={{
                  "text-icon-warning-base": totalVulns() > 0,
                  "text-text-strong": totalVulns() === 0,
                }}
              >
                {totalVulns()}
              </span>
            </div>
          </div>
        </div>

        {/* Toolbar */}
        <div class="shrink-0 px-4 py-3 sm:px-6 sm:py-3 border-b border-border-weak-base flex flex-wrap items-center gap-2">
          <input
            type="text"
            placeholder="搜索标题 / 项目 / ID…"
            value={search()}
            onInput={(e) => setSearch(e.currentTarget.value)}
            class="flex-1 min-w-[200px] w-full px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong placeholder:text-text-weaker"
          />
          <select
            class="w-full sm:w-auto px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none"
            value={filterDirectory()}
            onChange={(e) => setFilterDirectory(e.currentTarget.value)}
          >
            <option value="">全部项目</option>
            <For each={projectOptions()}>
              {(p) => {
                const name = projectDisplayName({ name: p.name, worktree: p.worktree })
                return <option value={p.worktree}>{name}</option>
              }}
            </For>
          </select>
          <select
            class="w-full sm:w-auto px-3 py-1.5 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none"
            value={filterAgent()}
            onChange={(e) => setFilterAgent(e.currentTarget.value)}
            title="按智能体类型筛选"
          >
            <option value="">全部智能体</option>
            <Show when={agentOptions().length > 0}>
              <For each={agentOptions()}>
                {(name) => <option value={name}>{name}</option>}
              </For>
              <option value="__none__">未记录智能体</option>
            </Show>
          </select>
          <div class="flex items-center gap-1">
            <For each={[
              { id: "all", label: "全部" },
              { id: "active", label: "运行中" },
              { id: "idle", label: "已完成" },
            ] as const}>
              {(opt) => {
                const active = () => filterStatus() === opt.id
                return (
                  <button
                    type="button"
                    class="px-2.5 py-1 text-11-regular rounded-full border transition-colors cursor-pointer"
                    classList={{
                      "border-border-interactive-base bg-surface-interactive-base text-text-interactive-base":
                        active(),
                      "border-border-base bg-surface-inset-base text-text-weak hover:bg-surface-base-hover":
                        !active(),
                    }}
                    onClick={() => setFilterStatus(opt.id)}
                  >
                    {opt.label}
                  </button>
                )
              }}
            </For>
          </div>
        </div>

        {/* Task list */}
        <div class="flex-1 min-h-0 overflow-y-auto">
          <Switch>
            <Match when={tasks.state === "pending" && stableTasks().length === 0}>
              <div class="flex items-center justify-center py-12 text-13-regular text-text-weak">
                {language.t("common.loading.ellipsis")}
              </div>
            </Match>
            <Match when={filteredTasks().length === 0}>
              <div class="flex flex-col items-center gap-3 py-16 text-text-weaker">
                <Icon name="checklist" size="large" />
                <span class="text-13-regular">暂无任务</span>
                <Button variant="primary" size="small" onClick={showCreate}>
                  <Icon name="plus-small" size="small" />
                  <span>新建任务</span>
                </Button>
              </div>
            </Match>
            <Match when={true}>
              {/* Mobile Card List */}
              <div class="block sm:hidden flex flex-col gap-3 p-4">
                <For each={filteredTasks()}>
                  {(row) => {
                    const m = () => metrics()[row.session.id]
                    const active = () => isActive(row.session)
                    const status = () => statuses()[row.session.id]
                    const refreshing = () => refreshingId() === row.session.id
                    return (
                      <div
                        class="rounded-lg border border-border-weak-base bg-surface-raised-base p-4 flex flex-col gap-3 hover:bg-surface-base-hover cursor-pointer"
                        onClick={() => openTask(row)}
                      >
                        <div class="flex items-start justify-between gap-3">
                          <div class="flex flex-col gap-1 min-w-0">
                            <span class="font-bold text-[14px] text-text-strong truncate">
                              {row.session.title || "(未命名任务)"}
                            </span>
                            <span class="text-[11px] text-text-weaker truncate">
                              项目: <span class="text-text-base font-medium">{row.projectName}</span>
                            </span>
                          </div>
                          <span
                            classList={{
                              "px-2 py-0.5 rounded-full text-[10px] font-semibold shrink-0": true,
                              "bg-surface-success-base text-icon-success-base": status() === "busy",
                              "bg-surface-warning-base text-icon-warning-base": status() === "retry",
                              "bg-surface-info-base text-text-interactive-base": status() === "queued",
                              "bg-surface-raised-stronger text-text-weak":
                                status() !== "busy" && status() !== "retry" && status() !== "queued",
                            }}
                          >
                            {statusLabel(row.session)}
                          </span>
                        </div>

                        <div class="grid grid-cols-3 gap-2 border-t border-b border-border-weak-base/40 py-2 text-center text-[12px] text-text-weak">
                          <div class="flex flex-col">
                            <span class="text-[9px] text-text-weaker uppercase font-medium">用时</span>
                            <span class="font-medium mt-0.5 text-text-strong">{elapsed(row.session)}</span>
                          </div>
                          <div class="flex flex-col">
                            <span class="text-[9px] text-text-weaker uppercase font-medium">Token</span>
                            <span class="font-medium mt-0.5 text-text-strong">
                              <Show when={m()?.loaded} fallback={<span class="text-text-weaker">—</span>}>
                                {fmtNumber(m()!.tokens)}
                              </Show>
                            </span>
                          </div>
                          <div class="flex flex-col">
                            <span class="text-[9px] text-text-weaker uppercase font-medium">漏洞</span>
                            <span
                              classList={{
                                "font-medium mt-0.5": true,
                                "text-icon-warning-base": (m()?.vulns ?? 0) > 0,
                                "text-text-weaker": (m()?.vulns ?? 0) === 0,
                              }}
                            >
                              <Show when={m()?.loaded} fallback={<span class="text-text-weaker">—</span>}>
                                {m()!.vulns}
                              </Show>
                            </span>
                          </div>
                        </div>

                        <div class="flex items-center justify-between text-[11px] text-text-weaker">
                          <span>
                            更新于 {DateTime.fromMillis(row.session.time.updated ?? row.session.time.created).toRelative()}
                          </span>
                          <div class="flex items-center gap-1.5" onClick={(e) => e.stopPropagation()}>
                            <IconButton
                              icon="cloud-upload"
                              variant="ghost"
                              size="small"
                              disabled={exportingId() === row.session.id}
                              aria-label="导出 HTML 报告"
                              title="导出该任务的漏洞 HTML 报告"
                              onClick={() => void exportTask(row)}
                            />
                            <Show when={active()}>
                              <IconButton
                                icon="stop"
                                variant="ghost"
                                size="small"
                                aria-label="中止"
                                title="中止智能体任务"
                                onClick={() => void abortTask(row)}
                              />
                            </Show>
                            <IconButton
                              icon="trash"
                              variant="ghost"
                              size="small"
                              aria-label="删除"
                              title="删除会话"
                              onClick={() => void deleteTask(row)}
                            />
                          </div>
                        </div>
                      </div>
                    )
                  }}
                </For>
              </div>

              {/* Desktop Dense Table */}
              <table class="hidden sm:table w-full text-13-regular">
                <thead class="sticky top-0 bg-background-base z-10">
                  <tr class="text-text-weaker text-11-medium uppercase tracking-wider">
                    <SortHeader skey="title" label="任务" extra="px-6" />
                    <SortHeader skey="project" label="项目" align="center" />
                    <SortHeader skey="status" label="状态" align="center" />
                    <SortHeader skey="elapsed" label="用时" align="center" />
                    <SortHeader skey="tokens" label="Token" align="center" />
                    <SortHeader skey="vulns" label="漏洞" align="center" />
                    <SortHeader skey="updated" label="最新运行" align="center" />
                    <th class="text-right font-normal px-6 py-2 border-b border-border-weak-base">操作</th>
                  </tr>
                </thead>
                <tbody>
                  <For each={filteredTasks()}>
                    {(row) => {
                      const m = () => metrics()[row.session.id]
                      const active = () => isActive(row.session)
                      const status = () => statuses()[row.session.id]
                      const refreshing = () => refreshingId() === row.session.id
                      return (
                        <tr
                          class="border-b border-border-weak-base hover:bg-surface-base-hover cursor-pointer"
                          onClick={() => openTask(row)}
                        >
                          <td class="px-6 py-2.5 max-w-[360px]">
                            <div class="flex flex-col gap-0.5 min-w-0">
                              <span class="truncate text-text-strong">
                                {row.session.title || "(未命名任务)"}
                              </span>
                              <span class="truncate text-11-regular text-text-weaker font-mono">
                                {m()?.prompt || row.session.id}
                              </span>
                              <Show when={(m()?.agents.length ?? 0) > 0}>
                                <div class="mt-1 flex flex-wrap gap-1">
                                  <For each={m()!.agents}>
                                    {(name) => <AgentTag name={name} />}
                                  </For>
                                </div>
                              </Show>
                            </div>
                          </td>
                          <td class="px-3 py-2.5 text-center">
                            <span class="truncate text-text-base">{row.projectName}</span>
                          </td>
                          <td class="px-3 py-2.5 text-center">
                            <span
                              classList={{
                                "px-2 py-0.5 rounded-full text-11-regular": true,
                                "bg-surface-success-base text-icon-success-base": status() === "busy",
                                "bg-surface-warning-base text-icon-warning-base": status() === "retry",
                                "bg-surface-info-base text-text-interactive-base": status() === "queued",
                                "bg-surface-raised-stronger text-text-weak":
                                  status() !== "busy" && status() !== "retry" && status() !== "queued",
                              }}
                            >
                              {statusLabel(row.session)}
                            </span>
                          </td>
                          <td class="px-3 py-2.5 text-center text-text-weak">
                            <span>{elapsed(row.session)}</span>
                          </td>
                          <td class="px-3 py-2.5 text-center text-text-base">
                            <Show when={m()?.loaded} fallback={<span class="text-text-weaker">—</span>}>
                              <div class="flex flex-col items-center">
                                <span>{fmtNumber(m()!.tokens)}</span>
                                <Show when={m()!.cost > 0}>
                                  <span class="text-11-regular text-text-weaker">{fmtCost(m()!.cost)}</span>
                                </Show>
                              </div>
                            </Show>
                          </td>
                          <td class="px-3 py-2.5 text-center">
                            <Show when={m()?.loaded} fallback={<span class="text-text-weaker">—</span>}>
                              <span
                                classList={{
                                  "text-icon-warning-base font-medium": (m()?.vulns ?? 0) > 0,
                                  "text-text-weaker": (m()?.vulns ?? 0) === 0,
                                }}
                              >
                                {m()!.vulns}
                              </span>
                            </Show>
                          </td>
                          <td class="px-3 py-2.5 text-center text-text-weak">
                            <div class="flex flex-col items-center">
                              <span>
                                {DateTime.fromMillis(
                                  row.session.time.updated ?? row.session.time.created,
                                ).toFormat("yyyy-MM-dd HH:mm")}
                              </span>
                              <span class="text-11-regular text-text-weaker">
                                {DateTime.fromMillis(
                                  row.session.time.updated ?? row.session.time.created,
                                ).toRelative()}
                              </span>
                            </div>
                          </td>
                          <td
                            class="px-6 py-2.5 text-right"
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div class="inline-flex items-center gap-1">
                              <IconButton
                                icon="cloud-upload"
                                variant="ghost"
                                size="small"
                                disabled={exportingId() === row.session.id}
                                aria-label="导出 HTML 报告"
                                title="导出该任务的漏洞 HTML 报告"
                                onClick={() => void exportTask(row)}
                              />
                              <Show when={active()}>
                                <IconButton
                                  icon="stop"
                                  variant="ghost"
                                  size="small"
                                  aria-label="中止"
                                  onClick={() => void abortTask(row)}
                                />
                              </Show>
                              <IconButton
                                icon="trash"
                                variant="ghost"
                                size="small"
                                aria-label="删除"
                                onClick={() => void deleteTask(row)}
                              />
                            </div>
                          </td>
                        </tr>
                      )
                    }}
                  </For>
                </tbody>
              </table>
            </Match>
          </Switch>
        </div>
      </Show>

      {/* ── Projects Tab ── */}
      <Show when={tab() === "projects"}>
        <div class="flex-1 min-h-0 overflow-y-auto">
          <Show
            when={projectList().length > 0}
            fallback={
              <div class="flex flex-col items-center gap-3 py-16 text-text-weaker">
                <Icon name="folder" size="large" />
                <span class="text-13-regular">暂无项目</span>
                <Button variant="primary" size="small" onClick={showCreateProject}>
                  <Icon name="plus-small" size="small" />
                  <span>新建项目</span>
                </Button>
              </div>
            }
          >
            <table class="w-full text-13-regular table-fixed">
              <thead class="sticky top-0 bg-background-base z-10">
                <tr class="text-text-weaker text-11-medium uppercase tracking-wider">
                  <th class="text-left font-normal px-6 py-2 border-b border-border-weak-base">项目名称</th>
                  <th class="text-right font-normal px-3 py-2 border-b border-border-weak-base w-16">任务数</th>
                  <th class="text-right font-normal px-3 py-2 border-b border-border-weak-base w-16">运行中</th>
                  <th class="text-right font-normal px-3 py-2 border-b border-border-weak-base w-28">Token</th>
                  <th class="text-right font-normal px-3 py-2 border-b border-border-weak-base w-14">漏洞</th>
                  <th class="text-left font-normal px-3 py-2 border-b border-border-weak-base w-24">创建时间</th>
                  <th class="text-right font-normal px-6 py-2 border-b border-border-weak-base w-20">操作</th>
                </tr>
              </thead>
              <tbody>
                <For each={projectList()}>
                  {(p) => {
                    const name = () => projectDisplayName({ name: p.name, worktree: p.worktree })
                    const stats = () => projectStats()[p.worktree] ?? { total: 0, active: 0, tokens: 0, cost: 0, vulns: 0 }
                    const isExpanded = () => expanded().has(p.worktree)
                    const rows = () => tasksForProject(p.worktree)
                    return (
                      <>
                        <tr
                          class="border-b border-border-weak-base hover:bg-surface-base-hover cursor-pointer"
                          onClick={() => toggleExpand(p.worktree)}
                        >
                          <td class="px-6 py-2.5 overflow-hidden">
                            <div class="flex items-center gap-2 min-w-0">
                              <Icon
                                name={isExpanded() ? "chevron-down" : "chevron-right"}
                                size="small"
                                class="text-text-weaker shrink-0"
                              />
                              <div class="flex flex-col gap-0.5 min-w-0">
                                <span class="text-text-strong font-medium truncate" title={name()}>{name()}</span>
                                <span class="truncate text-11-regular text-text-weaker font-mono" title={p.worktree}>
                                  {p.worktree}
                                </span>
                              </div>
                            </div>
                          </td>
                          <td class="px-3 py-2.5 text-right text-text-base">{stats().total}</td>
                          <td class="px-3 py-2.5 text-right">
                            <span classList={{
                              "text-icon-success-base font-medium": stats().active > 0,
                              "text-text-weaker": stats().active === 0,
                            }}>
                              {stats().active}
                            </span>
                          </td>
                          <td class="px-3 py-2.5 text-right text-text-base">
                            <div class="flex flex-col items-end">
                              <span>{stats().tokens > 0 ? fmtNumber(stats().tokens) : "—"}</span>
                              <Show when={stats().cost > 0}>
                                <span class="text-11-regular text-text-weaker">{fmtCost(stats().cost)}</span>
                              </Show>
                            </div>
                          </td>
                          <td class="px-3 py-2.5 text-right">
                            <span classList={{
                              "text-icon-warning-base font-medium": stats().vulns > 0,
                              "text-text-weaker": stats().vulns === 0,
                            }}>
                              {stats().vulns}
                            </span>
                          </td>
                          <td class="px-3 py-2.5 text-text-weak">
                            <span class="text-11-regular">{p.time?.created ? fmtTime(p.time.created) : "—"}</span>
                          </td>
                          <td class="px-6 py-2.5 text-right" onClick={(e) => e.stopPropagation()}>
                            <div class="inline-flex items-center gap-1">
                              <IconButton
                                icon="edit"
                                variant="ghost"
                                size="small"
                                aria-label="编辑项目"
                                onClick={() => showEditProject(p)}
                              />
                              <IconButton
                                icon="trash"
                                variant="ghost"
                                size="small"
                                aria-label="删除项目"
                                onClick={() => void deleteProject(p)}
                              />
                            </div>
                          </td>
                        </tr>
                        {/* Sub-task rows */}
                        <Show when={isExpanded()}>
                          <Show
                            when={rows().length > 0}
                            fallback={
                              <tr class="bg-surface-inset-base">
                                <td colspan="7" class="px-12 py-3 text-12-regular text-text-weaker">
                                  暂无任务
                                </td>
                              </tr>
                            }
                          >
                            <For each={rows()}>
                              {(row) => {
                                const m = () => metrics()[row.session.id]
                                const active = () => isActive(row.session)
                                const status = () => statuses()[row.session.id]
                                return (
                                  <tr
                                    class="bg-surface-inset-base border-b border-border-weak-base hover:bg-surface-base-hover cursor-pointer"
                                    onClick={() => openTask(row)}
                                  >
                                    <td class="pl-14 pr-6 py-2">
                                      <div class="flex flex-col gap-0.5 min-w-0">
                                        <div class="flex items-center gap-2">
                                          <span
                                            classList={{
                                              "inline-block w-1.5 h-1.5 rounded-full shrink-0": true,
                                              "bg-icon-success-base": status() === "busy",
                                              "bg-icon-warning-base": status() === "retry",
                                              "bg-border-base": status() !== "busy" && status() !== "retry",
                                            }}
                                          />
                                          <span class="truncate text-text-base text-12-regular">
                                            {row.session.title || "(未命名任务)"}
                                          </span>
                                        </div>
                                        <span class="truncate text-11-regular text-text-weaker font-mono pl-3.5">
                                          {row.session.id}
                                        </span>
                                      </div>
                                    </td>
                                    <td class="px-3 py-2 text-right text-12-regular text-text-weak">
                                      {statusLabel(row.session)}
                                    </td>
                                    <td class="px-3 py-2 text-right text-12-regular text-text-weak">
                                      {elapsed(row.session)}
                                    </td>
                                    <td class="px-3 py-2 text-right text-12-regular text-text-base">
                                      <Show when={m()?.loaded} fallback="—">
                                        {fmtNumber(m()!.tokens)}
                                      </Show>
                                    </td>
                                    <td class="px-3 py-2 text-right text-12-regular">
                                      <Show when={m()?.loaded} fallback="—">
                                        <span classList={{
                                          "text-icon-warning-base font-medium": (m()?.vulns ?? 0) > 0,
                                          "text-text-weaker": (m()?.vulns ?? 0) === 0,
                                        }}>
                                          {m()!.vulns}
                                        </span>
                                      </Show>
                                    </td>
                                    <td class="px-3 py-2 text-12-regular text-text-weaker">
                                      {DateTime.fromMillis(row.session.time.updated ?? row.session.time.created).toRelative()}
                                    </td>
                                    <td class="px-6 py-2 text-right" onClick={(e) => e.stopPropagation()}>
                                      <div class="inline-flex items-center gap-1">
                                        <Show when={active()}>
                                          <IconButton
                                            icon="stop"
                                            variant="ghost"
                                            size="small"
                                            aria-label="中止"
                                            onClick={() => void abortTask(row)}
                                          />
                                        </Show>
                                        <IconButton
                                          icon="trash"
                                          variant="ghost"
                                          size="small"
                                          aria-label="删除"
                                          onClick={() => void deleteTask(row)}
                                        />
                                      </div>
                                    </td>
                                  </tr>
                                )
                              }}
                            </For>
                          </Show>
                        </Show>
                      </>
                    )
                  }}
                </For>
              </tbody>
            </table>
          </Show>
        </div>
      </Show>
    </div>
  )
}

// ── Agent tag ─────────────────────────────────────────────────────────
// Visual chip that identifies which agent (or sub-agent) appeared in a session.
// Names are normalized to a friendly Chinese label and colour-coded by family
// so a glance at the TASK list reveals which testers ran in each task.

const AGENT_LABEL: Record<string, string> = {
  general: "通用",
  "web-application": "Web 应用",
  "mobile-application": "移动应用",
  "cloud-security": "云安全",
  "internal-network": "内网",
  explore: "代码探索",
  "proxy-agent": "Proxy",
  "proxy-analyzer": "Proxy-分析",
  "proxy-tester-idor": "IDOR",
  "proxy-tester-authz": "AUTHZ",
  "proxy-tester-authn": "AUTHN",
  "proxy-tester-mass-assignment": "Mass-Assign",
  "proxy-tester-injection": "注入",
  "proxy-tester-business-logic": "业务逻辑",
  "proxy-tester-ssrf": "SSRF",
  "proxy-tester-file-attacks": "文件攻击",
}

function agentLabel(name: string) {
  return AGENT_LABEL[name] ?? name
}

function agentClass(name: string) {
  if (name === "proxy-agent") return "bg-sky-500/15 text-sky-300 border-sky-500/30"
  if (name.startsWith("proxy-tester-")) return "bg-rose-500/15 text-rose-300 border-rose-500/30"
  if (name === "proxy-analyzer") return "bg-violet-500/15 text-violet-300 border-violet-500/30"
  if (name === "web-application") return "bg-rose-500/15 text-rose-300 border-rose-500/30"
  if (name === "mobile-application") return "bg-fuchsia-500/15 text-fuchsia-300 border-fuchsia-500/30"
  if (name === "cloud-security") return "bg-cyan-500/15 text-cyan-300 border-cyan-500/30"
  if (name === "internal-network") return "bg-amber-500/15 text-amber-300 border-amber-500/30"
  if (name === "explore") return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
  return "bg-surface-raised-stronger text-text-weak border-border-weak-base"
}

function AgentTag(props: { name: string }) {
  return (
    <span
      classList={{
        "inline-flex items-center px-1.5 py-0.5 rounded border text-[10.5px] font-medium leading-none tabular-nums":
          true,
        [agentClass(props.name)]: true,
      }}
      title={props.name}
    >
      {agentLabel(props.name)}
    </span>
  )
}

// ============================================================
// Task analytics panel (collapsible header section)
// ============================================================
//
// Pure presentational. Aggregations are pre-computed in `TasksPage` via
// `createMemo` so this stays a thin SolidJS view — same pattern as the
// VULN page's AnalyticsPanel.

type TaskTrendBucket = {
  day: DateTime
  label: string
  active: number
  idle: number
  total: number
}

type TaskStatusBreakdown = {
  busy: number
  retry: number
  queued: number
  idle: number
}

function TaskAnalyticsPanel(props: {
  trend: { buckets: TaskTrendBucket[]; max: number }
  status: TaskStatusBreakdown
  topProjects: Array<{ name: string; total: number; active: number }>
  recent: { last24: number; last7: number }
  total: number
  active: number
}) {
  const maxHeight = 96
  const safeMax = () => Math.max(1, props.trend.max)

  // Status palette aligned with the existing tasks page colour language:
  // running/retrying = success-green (matches activeCount card), queued =
  // warning-yellow, idle = muted.
  const STATUS_COLOR = {
    busy: "var(--icon-success-base)",
    retry: "#f97316",
    queued: "var(--icon-warning-base)",
    idle: "var(--border-base)",
  } as const
  const STATUS_LABEL = {
    busy: "运行中",
    retry: "重试中",
    queued: "等待中",
    idle: "空闲",
  } as const
  const STATUS_KEYS: Array<keyof TaskStatusBreakdown> = ["busy", "retry", "queued", "idle"]

  const statusTotal = () =>
    props.status.busy + props.status.retry + props.status.queued + props.status.idle
  const statusPct = (k: keyof TaskStatusBreakdown) => {
    const t = statusTotal()
    if (t === 0) return 0
    return Math.round((props.status[k] / t) * 100)
  }

  const COLOR_ACTIVE = "var(--icon-success-base)"
  const COLOR_IDLE = "var(--border-base)"

  return (
    <div class="shrink-0 mx-6 mt-4 rounded-lg border border-border-weak-base bg-surface-raised-base">
      {/* Summary chips */}
      <div class="grid grid-cols-2 sm:grid-cols-4 gap-px bg-border-weak-base rounded-t-lg overflow-hidden">
        <SummaryChip label="总任务数" value={props.total} hint="累计所有项目" />
        <SummaryChip
          label="近 24 小时"
          value={props.recent.last24}
          hint="新建任务速率"
          accent="var(--text-interactive-base)"
        />
        <SummaryChip
          label="近 7 天"
          value={props.recent.last7}
          hint="本周新增"
          accent="var(--text-interactive-base)"
        />
        <SummaryChip
          label="运行中"
          value={props.active}
          hint={`占比 ${statusPct("busy") + statusPct("retry")}%`}
          accent={COLOR_ACTIVE}
        />
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-3 gap-4 p-4">
        {/* Time trend (last 14 days) */}
        <div class="lg:col-span-2 flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <Icon name="arrow-up" size="small" />
              <span class="text-13-medium text-text-strong">任务创建趋势</span>
              <span class="text-11-regular text-text-weaker">最近 14 天</span>
            </div>
            <div class="flex items-center gap-3 text-11-regular text-text-weak">
              <span class="inline-flex items-center gap-1">
                <span class="inline-block size-2 rounded-sm" style={{ "background-color": COLOR_ACTIVE }} />
                运行中
              </span>
              <span class="inline-flex items-center gap-1">
                <span class="inline-block size-2 rounded-sm" style={{ "background-color": COLOR_IDLE }} />
                已完成 / 空闲
              </span>
            </div>
          </div>
          <div class="flex items-end gap-1.5 px-1" style={{ height: `${maxHeight + 28}px` }}>
            <For each={props.trend.buckets}>
              {(b) => {
                const tooltip = () =>
                  `${b.label}: 共 ${b.total} 个 | 运行中 ${b.active} · 已完成 ${b.idle}`
                return (
                  <div class="flex-1 flex flex-col items-center gap-1 min-w-0">
                    <div
                      class="w-full flex flex-col-reverse rounded-sm overflow-hidden bg-surface-inset-base"
                      style={{ height: `${maxHeight}px` }}
                      title={tooltip()}
                    >
                      <Show when={b.idle > 0}>
                        <div
                          style={{
                            height: `${(b.idle / safeMax()) * maxHeight}px`,
                            "background-color": COLOR_IDLE,
                            "min-height": "2px",
                          }}
                        />
                      </Show>
                      <Show when={b.active > 0}>
                        <div
                          style={{
                            height: `${(b.active / safeMax()) * maxHeight}px`,
                            "background-color": COLOR_ACTIVE,
                            "min-height": "2px",
                          }}
                        />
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

          {/* Line chart — daily new tasks vs cumulative running total. Mirrors
              the VULN page's TrendLineChart so both views feel consistent. */}
          <TaskTrendLineChart buckets={props.trend.buckets} />
        </div>

        {/* Right column — status + top projects */}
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
                <For each={STATUS_KEYS}>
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
                <For each={STATUS_KEYS}>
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
              <span class="text-11-regular text-text-weaker">按任务数</span>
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
                      <div class="flex flex-col gap-0.5" title={`运行中 ${p.active}`}>
                        <div class="flex items-center justify-between text-11-regular">
                          <span class="truncate text-text-base">{p.name}</span>
                          <span class="tabular-nums text-text-weak ml-2 shrink-0">
                            {p.total}
                            <Show when={p.active > 0}>
                              <span class="ml-1.5" style={{ color: COLOR_ACTIVE }}>
                                ●{p.active}
                              </span>
                            </Show>
                          </span>
                        </div>
                        <div class="h-1 w-full rounded-full bg-surface-inset-base overflow-hidden">
                          <div
                            class="h-full"
                            style={{
                              width: `${pct}%`,
                              "background-color": p.active > 0 ? COLOR_ACTIVE : "var(--text-interactive-base)",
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

function TaskTrendLineChart(props: { buckets: TaskTrendBucket[] }) {
  // Fixed viewBox + preserveAspectRatio="none" lets the SVG stretch to
  // whatever width the parent column ends up at while keeping path math
  // simple. Height is fixed in the wrapper so proportions stay readable.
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
      dailyPath: path(dailyPts),
      dailyArea: area(dailyPts),
      cumPath: path(cumPts),
    }
  }

  const colorDaily = "var(--text-interactive-base)"
  const colorCum = "var(--icon-success-base)"
  const gradientId = `task-trend-area-${Math.random().toString(36).slice(2, 8)}`

  return (
    <div class="flex flex-col gap-2 mt-2">
      <div class="flex items-center justify-between">
        <div class="flex items-center gap-2">
          <Icon name="arrow-up" size="small" />
          <span class="text-13-medium text-text-strong">创建速率折线</span>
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

          <For each={series().daily}>
            {(p) => (
              <circle cx={p.x} cy={p.y} r="2.5" fill={colorDaily}>
                <title>{`${p.label}: ${p.v} 个`}</title>
              </circle>
            )}
          </For>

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

function SummaryChip(props: { label: string; value: number; hint?: string; accent?: string }) {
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
