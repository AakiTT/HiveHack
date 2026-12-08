import { createEffect, createMemo, createResource, createSignal, For, Match, onCleanup, onMount, Show, Switch } from "solid-js"
import { Dynamic } from "solid-js/web"
import { Logo } from "@hivehack-io/ui/logo"
import { useLayout } from "@/context/layout"
import { useNavigate } from "@solidjs/router"
import { base64Encode } from "@hivehack-io/util/encode"
import { Icon } from "@hivehack-io/ui/icon"
import { DateTime } from "luxon"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { DialogCreateProject } from "@/components/dialog-create-project"
import { DialogSelectServer } from "@/components/dialog-select-server"
import { DesktopPet } from "@/components/desktop-pet"
import { useServer } from "@/context/server"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { DEFAULT_OPERATOR, MAX_OPERATOR_LEN, useProfile } from "@/utils/profile"

// Mirror of Session.isDefaultTitle() in packages/hivehack — empty placeholder
// sessions are hidden from the homepage just like on the TASK page.
const DEFAULT_TITLE_RE =
  /^(New session - |Child session - )\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

type Severity = "critical" | "high" | "medium" | "low" | "info"

type SessionInfo = {
  id: string
  title?: string
  parentID?: string
  time: { created: number; updated: number; archived?: number }
}

type Vuln = {
  id?: string
  severity: Severity
  title: string
  description?: string
  status?: "open" | "fixed" | "ignored"
  time?: { created?: number; updated?: number }
}

type TaskBrief = {
  sessionID: string
  title: string
  directory: string
  projectName: string
  updated: number
  status: "busy" | "retry" | "idle"
}

type VulnBrief = {
  vuln: Vuln
  sessionID: string
  sessionTitle: string
  directory: string
  projectName: string
  time: number
}

// Shape of a single row from session.vulnerabilityOverview. Deliberately slim:
// the dashboard only renders severity, title and time, so the endpoint omits
// the megabyte-scale description / poc blobs of the full vulnerability record.
type OverviewItem = {
  sessionID: string
  directory: string
  sessionTitle: string
  severity: Severity
  title: string
  time: number
}

declare global {
  interface Window {
    hivehackDesktop?: {
      homeReady(payload?: { route?: string; projects?: number; skills?: number }): void
    }
  }
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"]

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "严重",
  high: "高危",
  medium: "中危",
  low: "低危",
  info: "信息",
}

const SEVERITY_DOT: Record<Severity, string> = {
  critical: "bg-icon-critical-base",
  high: "",
  medium: "bg-icon-warning-base",
  low: "bg-icon-success-base",
  info: "bg-border-base",
}

const SEVERITY_TEXT: Record<Severity, string> = {
  critical: "text-icon-critical-base",
  high: "",
  medium: "text-icon-warning-base",
  low: "text-icon-success-base",
  info: "text-text-weak",
}

const SEVERITY_BG: Record<Severity, string> = {
  critical: "bg-surface-critical-base",
  high: "",
  medium: "bg-surface-warning-base",
  low: "bg-surface-success-base",
  info: "bg-surface-raised-stronger",
}

const SEVERITY_BG_SOLID: Record<Severity, string> = {
  critical: "bg-icon-critical-base",
  high: "",
  medium: "bg-icon-warning-base",
  low: "bg-icon-success-base",
  info: "bg-border-base",
}

const SEVERITY_STROKE: Record<Severity, string> = {
  critical: "var(--icon-critical-base)",
  high: "var(--color-orange-500, #f97316)",
  medium: "var(--icon-warning-base)",
  low: "var(--icon-success-base)",
  info: "var(--border-base)",
}

type OverviewTone = "neutral" | "success" | "warning" | "critical"

const TONE_VALUE_CLASS: Record<OverviewTone, string> = {
  neutral: "text-text-strong",
  success: "text-icon-success-base",
  warning: "text-icon-warning-base",
  critical: "text-icon-critical-base",
}

const TONE_STROKE: Record<OverviewTone, string> = {
  neutral: "var(--icon-base)",
  success: "var(--icon-success-base)",
  warning: "var(--icon-warning-base)",
  critical: "var(--icon-critical-base)",
}

function sparkline(values: number[]) {
  const data = values.length > 1 ? values : [values[0] ?? 0, values[0] ?? 0]
  const max = Math.max(...data)
  const min = Math.min(...data)
  const range = max - min
  return data
    .map((value, i) => {
      const x = 2 + (56 * i) / Math.max(data.length - 1, 1)
      const y = range === 0 ? 11 : 18 - ((value - min) / range) * 14
      return `${i === 0 ? "M" : "L"}${x.toFixed(1)} ${y.toFixed(1)}`
    })
    .join(" ")
}

function formatTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`
  return String(Math.round(n))
}

function tokenBuckets(samples: Array<{ time: number; tokens: number }>) {
  const count = 8
  if (samples.length === 0) return Array.from({ length: count }, () => 0)
  const sorted = [...samples].sort((a, b) => a.time - b.time)
  const now = Date.now()
  const start = Math.min(now - 24 * 60 * 60 * 1000, sorted[0].time)
  const end = Math.max(sorted[sorted.length - 1].time, now)
  const size = Math.max((end - start) / count, 1)
  return Array.from({ length: count }, (_, i) => {
    const cutoff = start + size * (i + 1)
    return sorted.filter((s) => s.time <= cutoff).reduce((sum, s) => sum + s.tokens, 0)
  })
}

function buckets(items: number[], total: number) {
  const count = 8
  if (items.length === 0) return Array.from({ length: count }, () => total)
  const now = Date.now()
  const start = Math.min(now - 24 * 60 * 60 * 1000, ...items)
  const size = Math.max((now - start) / count, 1)
  const values = Array.from({ length: count }, (_, i) => items.filter((time) => time <= start + size * (i + 1)).length)
  const offset = Math.max(total - items.length, 0)
  return values.map((value) => value + offset)
}

function VulnDonutChart(props: { counts: Record<Severity, number>; total: number }) {
  const circumference = 2 * Math.PI * 40 // ~251.327

  return (
    <div class="relative flex items-center justify-center size-32 shrink-0 group">
      <svg viewBox="0 0 100 100" class="size-full transform -rotate-90 drop-shadow-lg transition-transform duration-500 group-hover:scale-105">
        <defs>
          <style>
            {`
              @keyframes drawDonut {
                from { stroke-dasharray: 0 ${circumference}; }
              }
              .animate-donut {
                animation: drawDonut 1s cubic-bezier(0.3, 0, 0.2, 1) forwards;
              }
              @keyframes fadeInUp {
                from { opacity: 0; transform: translateY(12px); }
                to { opacity: 1; transform: translateY(0); }
              }
            `}
          </style>
        </defs>
        <Show
          when={props.total > 0}
          fallback={
            <circle cx="50" cy="50" r="40" fill="none" stroke="var(--surface-raised-stronger)" stroke-width="12" />
          }
        >
          {(() => {
            let offsetAngle = 0
            const segments = SEVERITY_ORDER.filter(sev => props.counts[sev] > 0)
            const gapFraction = segments.length > 1 ? 0.015 : 0 // approx 5 degrees

            return SEVERITY_ORDER.map((sev) => {
              const count = props.counts[sev]
              if (count === 0) return null

              const fraction = count / props.total
              // Subtract gap from the segment length
              const segmentFraction = Math.max(0, fraction - gapFraction)
              const dasharray = `${segmentFraction * circumference} ${circumference}`
              
              const rotation = offsetAngle * 360
              offsetAngle += fraction

              return (
                <circle
                  cx="50"
                  cy="50"
                  r="40"
                  fill="none"
                  stroke={SEVERITY_STROKE[sev]}
                  stroke-width="12"
                  stroke-dasharray={dasharray}
                  stroke-dashoffset="0"
                  stroke-linecap="round"
                  class="animate-donut transition-all duration-500 hover:stroke-width-[14px]"
                  style={{
                    transform: `rotate(${rotation}deg)`,
                    "transform-origin": "center",
                  }}
                />
              )
            })
          })()}
        </Show>
      </svg>
      <div class="absolute inset-0 flex flex-col items-center justify-center text-center pointer-events-none transition-transform duration-500 group-hover:scale-110">
        <span class="text-[20px] font-bold text-text-strong leading-none">{props.total}</span>
        <span class="text-[10px] text-text-weaker mt-1">总计</span>
      </div>
    </div>
  )
}

function OverviewCell(props: {
  label: string
  value: number | string
  tone: OverviewTone
  spark: number[]
  loading?: boolean
  pulse?: boolean
  onClick?: () => void
}) {
  const spark = createMemo(() => sparkline(props.spark))
  return (
    <Dynamic
      component={props.onClick ? "button" : "div"}
      type={props.onClick ? "button" : undefined}
      class="flex flex-col gap-2 bg-surface-raised-strong p-4 text-left transition-colors group"
      classList={{
        "hover:bg-surface-base-hover cursor-pointer": !!props.onClick,
      }}
      onClick={props.onClick}
    >
      <div class="flex items-center justify-between gap-2">
        <span class="text-[11px] text-text-weaker">{props.label}</span>
        <Show when={props.loading}>
          <span class="size-1.5 rounded-full bg-icon-interactive-base a31-pulse" />
        </Show>
      </div>
      <div class="grid grid-cols-[4rem_60px] items-end gap-4">
        <div class="flex min-w-[3.5rem] items-baseline gap-1.5">
          <span class={`min-w-[2.25rem] text-right font-mono text-[24px] font-bold leading-none tabular-nums ${TONE_VALUE_CLASS[props.tone]}`}>
            {props.value}
          </span>
          <Show when={props.pulse}>
            <span class="size-1.5 rounded-full bg-icon-success-base a31-pulse" />
          </Show>
        </div>
        <svg viewBox="0 0 60 22" width="60" height="22" class="shrink-0 justify-self-start" aria-hidden>
          <defs>
            <linearGradient id={`spark-fill-${props.label}`} x1="0%" y1="0%" x2="0%" y2="100%">
              <stop offset="0%" stop-color={TONE_STROKE[props.tone]} stop-opacity="0.35" />
              <stop offset="100%" stop-color={TONE_STROKE[props.tone]} stop-opacity="0" />
            </linearGradient>
            <style>
              {`
                @keyframes drawSpark {
                  from { stroke-dashoffset: 150; }
                  to { stroke-dashoffset: 0; }
                }
                .animate-spark {
                  stroke-dasharray: 150;
                  stroke-dashoffset: 150;
                  animation: drawSpark 1.5s cubic-bezier(0.4, 0, 0.2, 1) forwards;
                }
                @keyframes fadeSparkFill {
                  from { opacity: 0; }
                  to { opacity: 1; }
                }
                .animate-spark-fill {
                  opacity: 0;
                  animation: fadeSparkFill 1.5s ease-out forwards;
                }
              `}
            </style>
          </defs>
          <path
            d={`${spark()} L58 22 L2 22 Z`}
            fill={`url(#spark-fill-${props.label})`}
            class="animate-spark-fill"
          />
          <path
            d={spark()}
            fill="none"
            stroke={TONE_STROKE[props.tone]}
            stroke-width="1.4"
            stroke-linecap="round"
            stroke-linejoin="round"
            class="animate-spark transition-all duration-300 group-hover:stroke-[1.8px]"
          />
        </svg>
      </div>
    </Dynamic>
  )
}

export default function Home() {
  const sync = useGlobalSync()
  const sdk = useGlobalSDK()
  const layout = useLayout()
  const dialog = useDialog()
  const navigate = useNavigate()
  const server = useServer()
  const language = useLanguage()

  const serverHealthy = createMemo(() => server.healthy())
  const serverDotClass = createMemo(() => {
    const h = serverHealthy()
    if (h === true) return "bg-icon-success-base"
    if (h === false) return "bg-icon-critical-base"
    return "bg-border-weak-base"
  })
  const serverStatusText = createMemo(() => {
    const h = serverHealthy()
    if (h === true) return "在线"
    if (h === false) return "离线"
    return "连接中…"
  })
  const serverStatusClass = createMemo(() => {
    const h = serverHealthy()
    if (h === true) return "text-icon-success-base"
    if (h === false) return "text-icon-critical-base"
    return "text-text-weaker"
  })

  const providerConnected = createMemo(() => sync.data.provider.connected.length)
  const providerTotal = createMemo(() => sync.data.provider.all.length)

  const [mcp] = createResource(async () => {
    const res = await sdk.client.mcp.status().catch(() => null)
    return (res?.data ?? {}) as Record<string, { status: string }>
  })
  // `.latest` alone still suspends the route Suspense on the INITIAL load:
  // Solid falls back to read() until the first resolution, holding the whole
  // Home page — and its onMount / home-ready IPC — for as long as every
  // configured MCP server takes to connect (seconds for npx-based ones).
  // Gate on `.state` instead: it never registers with Suspense, so the page
  // renders immediately and the MCP row shows "连接中…" until status lands.
  const mcpValue = createMemo(() =>
    mcp.state === "ready" || mcp.state === "refreshing" ? mcp.latest : undefined,
  )
  const mcpEntries = createMemo(() => Object.entries(mcpValue() ?? {}))
  const mcpConnected = createMemo(() => mcpEntries().filter(([, v]) => v.status === "connected").length)

  const skillCount = createMemo(() => 0)

  // Aggregate global task & vulnerability stats across all projects.
  const [globalStats, { refetch: refetchGlobalStats }] = createResource(
    () => sync.data.project.map((p) => p.worktree).join("|"),
    async () => {
      const empty = {
        taskCount: 0,
        activeTask: 0,
        vulnCount: 0,
        sevCounts: { critical: 0, high: 0, medium: 0, low: 0, info: 0 } as Record<Severity, number>,
        recentTasks: [] as TaskBrief[],
        recentVulns: [] as VulnBrief[],
        tokenCount: 0,
        tokenSamples: [] as Array<{ time: number; tokens: number }>,
      }

      const projects = sync.data.project
      if (projects.length === 0) return empty

      // 1) Sessions per project (root + non-archived only — default-title
      // filter is applied AFTER status lookup so that running sessions whose
      // title hasn't been auto-renamed yet still show up).
      const perProjectRaw = await Promise.all(
        projects.map(async (p) => {
          const r = await sdk.client.session.list({ directory: p.worktree }).catch(() => null)
          const sessions = ((r?.data ?? []) as SessionInfo[]).filter(
            (s) => !s.parentID && !s.time?.archived,
          )
          const projectName =
            p.name || p.worktree.split(/[\\/]/).filter(Boolean).pop() || p.worktree
          return { directory: p.worktree, projectName, sessions }
        }),
      )

      // 2) Live status maps per directory.
      const statusEntries = await Promise.all(
        perProjectRaw.map(async (p) => {
          const r = await sdk.client.session.status({ directory: p.directory }).catch(() => null)
          return [p.directory, (r?.data ?? {}) as Record<string, unknown>] as const
        }),
      )
      const statusByDir = new Map(statusEntries)
      const statusOf = (dir: string, id: string): "busy" | "retry" | "idle" => {
        const v = statusByDir.get(dir)?.[id]
        const t = typeof v === "string" ? v : (v as { type?: string } | undefined)?.type
        if (t === "busy") return "busy"
        if (t === "retry") return "retry"
        return "idle"
      }

      // Now drop placeholder-titled idle sessions (busy/retry always kept).
      const perProject = perProjectRaw.map((p) => ({
        ...p,
        sessions: p.sessions.filter((s) => {
          const active = statusOf(p.directory, s.id) !== "idle"
          if (active) return true
          return !(s.title && DEFAULT_TITLE_RE.test(s.title))
        }),
      }))
      const taskCount = perProject.reduce((sum, p) => sum + p.sessions.length, 0)
      let activeTask = 0
      for (const p of perProject) {
        for (const s of p.sessions) {
          const t = statusOf(p.directory, s.id)
          if (t === "busy" || t === "retry") activeTask++
        }
      }

      // 3) Build the recent task list (top 8 by updated time).
      const allTasks: TaskBrief[] = []
      for (const p of perProject) {
        for (const s of p.sessions) {
          allTasks.push({
            sessionID: s.id,
            title: s.title || s.id,
            directory: p.directory,
            projectName: p.projectName,
            updated: s.time.updated ?? s.time.created,
            status: statusOf(p.directory, s.id),
          })
        }
      }
      allTasks.sort((a, b) => b.updated - a.updated)
      const recentTasks = allTasks.slice(0, 5)

      // 4) Aggregated session stats (tokens) via the server-side SQL
      // aggregate — one request per project instead of pulling every
      // session's full transcript.
      const metricsEntries = await Promise.all(
        perProject.map(async (p) => {
          const r = await sdk.client.session.metrics({ directory: p.directory }).catch(() => null)
          const map = new Map(
            ((r?.data ?? []) as Array<{ sessionID: string; tokens?: number }>).map((m) => [m.sessionID, m]),
          )
          return [p.directory, map] as const
        }),
      )
      const metricsByDir = new Map(metricsEntries)
      let tokenCount = 0
      const tokenSamples: Array<{ time: number; tokens: number }> = []
      for (const p of perProject) {
        const map = metricsByDir.get(p.directory)
        if (!map) continue
        for (const s of p.sessions) {
          const tokens = map.get(s.id)?.tokens ?? 0
          if (tokens > 0) {
            tokenCount += tokens
            tokenSamples.push({ time: s.time.updated ?? s.time.created, tokens })
          }
        }
      }

      // 5) Vulnerabilities — one aggregated request across every project
      // instead of one call per session (previously ~1 request per task, i.e.
      // hundreds of round-trips on large installs). The response carries the
      // owning session, but we still gate on the sessions loaded above so
      // archived / placeholder sessions keep being excluded exactly as before.
      const overview = await sdk.client.session.vulnerabilityOverview().catch(() => null)
      const sessionMeta = new Map<string, { directory: string; projectName: string; title: string }>()
      for (const p of perProject) {
        for (const s of p.sessions) {
          sessionMeta.set(s.id, { directory: p.directory, projectName: p.projectName, title: s.title || s.id })
        }
      }
      const sevCounts: Record<Severity, number> = {
        critical: 0,
        high: 0,
        medium: 0,
        low: 0,
        info: 0,
      }
      const allVulns: VulnBrief[] = []
      for (const item of (overview?.data ?? []) as OverviewItem[]) {
        const meta = sessionMeta.get(item.sessionID)
        if (!meta) continue
        const sev = (item.severity ?? "info") as Severity
        if (SEVERITY_ORDER.includes(sev)) sevCounts[sev]++
        allVulns.push({
          vuln: { severity: sev, title: item.title },
          sessionID: item.sessionID,
          sessionTitle: meta.title,
          directory: meta.directory,
          projectName: meta.projectName,
          time: item.time,
        })
      }
      allVulns.sort((a, b) => b.time - a.time)
      const recentVulns = allVulns.slice(0, 6)
      const vulnCount = SEVERITY_ORDER.reduce((sum, s) => sum + sevCounts[s], 0)

      return { taskCount, activeTask, vulnCount, sevCounts, recentTasks, recentVulns, tokenCount, tokenSamples, perProject }
    },
  )

  // Poll periodically so running sessions appear on the home page without
  // waiting for the project list to change. Full fan-out is heavy (3 requests
  // per project + 1 per session), so: skip while hidden, skip while a previous
  // fetch is still in flight, and pace at 30s — vulnerability freshness is
  // covered by the SSE-driven immediate refetch below.
  const statsTimer = setInterval(() => {
    if (document.hidden || globalStats.loading) return
    void refetchGlobalStats()
  }, 30000)
  onCleanup(() => clearInterval(statsTimer))

  // Reactive "now" tick — drives the "新发现" badge so it disappears at most
  // 30s late once a vuln crosses the 10-minute mark. Cheap because the only
  // consumer is the recent-vulns list (a few rows).
  const [now, setNow] = createSignal(Date.now())
  const nowTimer = setInterval(() => setNow(Date.now()), 30_000)
  onCleanup(() => clearInterval(nowTimer))
  const NEW_VULN_WINDOW_MS = 10 * 60 * 1000

  // Real-time sync: listen for vulnerability.updated SSE events across all
  // directories and trigger an immediate refetch so the home page stays in
  // sync with the vulnerabilities menu.
  let vulnRefreshTimer: ReturnType<typeof setTimeout> | undefined
  const scheduleVulnRefresh = () => {
    if (vulnRefreshTimer) return
    vulnRefreshTimer = setTimeout(() => {
      vulnRefreshTimer = undefined
      void refetchGlobalStats()
    }, 500)
  }
  const unsub = sdk.event.listen((e) => {
    const ev = e.details
    if (!ev || typeof ev !== "object") return
    const type = (ev as { type?: string }).type
    if (type === "vulnerability.updated") scheduleVulnRefresh()
  })
  onCleanup(() => {
    unsub()
    if (vulnRefreshTimer) clearTimeout(vulnRefreshTimer)
  })

  // Use `.latest` so we keep the previous value during a background refetch
  // instead of momentarily flipping back to the loading placeholder (which
  // makes the dashboard cards flicker every 6s). Same Suspense caveat as
  // `mcp` above: `.latest` suspends until the first resolution, and
  // globalStats fans out 400+ requests (10s+ on large installs) — gate on
  // `.state` so the dashboard renders placeholders immediately.
  const stats = createMemo(() =>
    globalStats.state === "ready" || globalStats.state === "refreshing" ? globalStats.latest : undefined,
  )
  const initialLoading = createMemo(() => globalStats.loading && stats() === undefined)
  const taskCount = createMemo(() => stats()?.taskCount ?? 0)
  const activeTaskCount = createMemo(() => stats()?.activeTask ?? 0)
  const vulnCount = createMemo(() => stats()?.vulnCount ?? 0)
  const sevCounts = createMemo(
    () => stats()?.sevCounts ?? { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    undefined,
    {
      // Default === comparison treats every poll's freshly-built counts object
      // as a new value, which re-runs the donut segment IIFE and restarts the
      // CSS keyframe animation. Compare by value so unchanged counts are a no-op.
      equals: (a, b) => SEVERITY_ORDER.every((s) => a[s] === b[s]),
    },
  )
  const recentTasks = createMemo(() => stats()?.recentTasks ?? [])
  const recentVulns = createMemo(() => stats()?.recentVulns ?? [])
  const tokenCount = createMemo(() => stats()?.tokenCount ?? 0)
  const tokenSpark = createMemo(() => tokenBuckets(stats()?.tokenSamples ?? []))
  const taskSpark = createMemo(() => buckets(recentTasks().map((task) => task.updated), taskCount()))
  const activeTaskSpark = createMemo(() =>
    buckets(recentTasks().filter((task) => task.status !== "idle").map((task) => task.updated), activeTaskCount()),
  )
  const vulnSpark = createMemo(() => buckets(recentVulns().map((vuln) => vuln.time), vulnCount()))

  // Aggregate per-project statistics for the project overview module
  type ProjectOverview = {
    directory: string
    projectName: string
    sessions: number
    vulns: number
    active: number
    lastActive: number
  }
  const projects = createMemo<ProjectOverview[]>(() => {
    const raw = stats()?.perProject
    if (!raw) return []
    const tasks = recentTasks()
    const vulns = recentVulns()
    // Count vulns per directory
    const vulnsByDir = new Map<string, number>()
    for (const v of vulns) {
      vulnsByDir.set(v.directory, (vulnsByDir.get(v.directory) ?? 0) + 1)
    }
    // Count active tasks per directory
    const activeByDir = new Map<string, number>()
    for (const t of tasks) {
      if (t.status === "busy" || t.status === "retry") {
        activeByDir.set(t.directory, (activeByDir.get(t.directory) ?? 0) + 1)
      }
    }
    return raw
      .filter((p) => p.sessions.length > 0)
      .map((p) => {
        const lastActive = p.sessions.reduce(
          (max, s) => Math.max(max, s.time?.updated ?? s.time?.created ?? 0),
          0,
        )
        return {
          directory: p.directory,
          projectName: p.projectName,
          sessions: p.sessions.length,
          vulns: vulnsByDir.get(p.directory) ?? 0,
          active: activeByDir.get(p.directory) ?? 0,
          lastActive,
        }
      })
      .sort((a, b) => b.lastActive - a.lastActive)
      .slice(0, 5)
  })

  // Fire the desktop window-show gate as soon as the home page mounts — never
  // gate it on server data (globalStats fans out 400+ requests; MCP status
  // waits for every configured server to connect). The stat cards render
  // skeleton placeholders until their data arrives.
  onMount(() => {
    window.hivehackDesktop?.homeReady?.({
      route: "home",
      projects: sync.data.project.length,
      skills: skillCount(),
    })
  })

  const [greeting] = createSignal(() => {
    const hour = new Date().getHours()
    if (hour < 6) return "🌙 夜深了"
    if (hour < 12) return "☀️ 早上好"
    if (hour < 18) return "🔆 下午好"
    return "🌆 晚上好"
  })

  // Persisted operator name lives in @/utils/profile so the sidebar can read it too.
  const profile = useProfile()
  const operatorName = profile.operator
  const [editingOperator, setEditingOperator] = createSignal(false)
  const [operatorDraft, setOperatorDraft] = createSignal("")
  let operatorInputRef: HTMLInputElement | undefined

  const beginEditOperator = () => {
    setOperatorDraft(operatorName())
    setEditingOperator(true)
    queueMicrotask(() => {
      operatorInputRef?.focus()
      operatorInputRef?.select()
    })
  }
  const commitOperator = () => {
    profile.setOperator(operatorDraft())
    setEditingOperator(false)
  }
  const cancelOperator = () => {
    setEditingOperator(false)
    setOperatorDraft("")
  }

  function openProject(directory: string) {
    layout.projects.open(directory)
    server.projects.touch(directory)
    navigate(`/${base64Encode(directory)}`)
  }

  function chooseProject() {
    dialog.show(() => (
      <DialogCreateProject
        onCreated={(directory) => {
          openProject(directory)
        }}
      />
    ))
  }

  function openTask(t: TaskBrief) {
    layout.projects.open(t.directory)
    server.projects.touch(t.directory)
    navigate(`/${base64Encode(t.directory)}/session/${t.sessionID}`)
  }

  function openVuln(v: VulnBrief) {
    navigate("/vulnerabilities")
  }

  const services = createMemo<Array<{ name: string; status: "ok" | "warn" | "off"; detail: string }>>(() => [
    {
      name: "后端服务",
      status: serverHealthy() === true ? "ok" : serverHealthy() === false ? "off" : "warn",
      detail: server.name,
    },
    {
      name: "模型提供商",
      status: providerConnected() > 0 ? "ok" : providerTotal() > 0 ? "warn" : "off",
      detail: providerTotal() === 0 ? "未配置" : `${providerConnected()} / ${providerTotal()} 连接`,
    },
    {
      name: "MCP 服务器",
      status: mcp.loading ? "warn" : mcpConnected() > 0 ? "ok" : mcpEntries().length > 0 ? "warn" : "off",
      detail: mcp.loading
        ? "连接中…"
        : mcpEntries().length === 0
          ? "未配置"
          : `${mcpConnected()} / ${mcpEntries().length} 连接`,
    },
    {
      name: "技能库",
      status: "warn",
      detail: "进入技能库后加载",
    },
  ])

  const statusLabel = (s: TaskBrief["status"]) =>
    s === "busy" ? "运行中" : s === "retry" ? "重试中" : "空闲"
  const statusBadgeClass = (s: TaskBrief["status"]) => {
    if (s === "busy") return "bg-surface-success-base text-icon-success-base"
    if (s === "retry") return "bg-surface-warning-base text-icon-warning-base"
    return "bg-surface-raised-stronger text-text-weak"
  }
  const statusDotClass = (s: TaskBrief["status"]) => {
    if (s === "busy") return "bg-icon-success-base a31-pulse"
    if (s === "retry") return "bg-icon-warning-base a31-pulse"
    return "bg-border-base"
  }

  return (
    <div class="relative isolate flex size-full flex-col overflow-y-auto bg-background-base a31-scrollbar">
      {/* Honeycomb backdrop — subtle, drifting, theme-aware */}
      <div
        aria-hidden
        class="pointer-events-none absolute inset-0 -z-10 a31-honeycomb a31-honeycomb-drift opacity-[0.35]"
      />
      {/* Ambient glow */}
      <div
        aria-hidden
        class="pointer-events-none absolute inset-x-0 top-0 -z-10 h-[500px]"
        style={{
          background:
            "radial-gradient(ellipse 80% 50% at 50% -10%, color-mix(in srgb, var(--surface-brand-base) 10%, transparent), transparent 70%)",
        }}
      />
      {/* Soft fade so the honeycomb dissolves toward the bottom */}
      <div
        aria-hidden
        class="pointer-events-none absolute inset-x-0 bottom-0 -z-10 h-[60%]"
        style={{
          background:
            "linear-gradient(to bottom, transparent 0%, var(--background-base) 90%)",
        }}
      />

      <div class="mx-auto flex w-full max-w-[1400px] flex-col gap-6 px-6 pb-12 pt-8">
        {/* ═══ Row 1: Hero banner + Today Overview ═══ */}
        <div class="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_380px] a31-stagger">
          {/* Hero */}
          <div
            class="a31-card relative flex min-h-[300px] flex-col justify-between gap-6 overflow-hidden p-8"
            style={{
              background:
                "linear-gradient(135deg, var(--surface-raised-strong) 0%, color-mix(in srgb, var(--surface-brand-base) 4%, transparent) 100%)",
            }}
          >
            <div class="relative z-10 flex flex-col gap-3 md:max-w-[58%]">
              <div class="flex items-center gap-3">
                <Logo class="h-8 w-auto" />
                {/* Hex-shaped brand chip — reinforces the hive motif */}
                <span
                  class="a31-hex inline-flex items-center justify-center bg-surface-brand-base text-text-on-brand-strong px-3 py-1 text-[10px] font-bold uppercase tracking-widest shadow-[0_0_18px_color-mix(in_srgb,var(--surface-brand-base)_35%,transparent)]"
                  style={{ "min-width": "92px" }}
                >
                  HiveHack
                </span>
                {/* Mini honeycomb cluster — three little cells next to the chip */}
                <span aria-hidden class="hidden md:flex items-center -space-x-1.5 ml-1 opacity-80">
                  <span class="a31-hex size-3.5 bg-surface-brand-base/60" />
                  <span class="a31-hex size-3.5 bg-surface-brand-base/40" />
                  <span class="a31-hex size-3.5 bg-surface-brand-base/25" />
                </span>
              </div>
              <h1 class="flex flex-wrap items-baseline gap-x-2 gap-y-1 text-[28px] md:text-[32px] font-bold leading-tight text-text-strong">
                <span>{greeting()()}，</span>
                <Show
                  when={editingOperator()}
                  fallback={
                    <button
                      type="button"
                      class="group inline-flex items-baseline gap-1.5 rounded-md px-1 -mx-1 text-text-strong transition-colors hover:bg-surface-base-hover cursor-text"
                      title="点击修改操作员名称"
                      onClick={beginEditOperator}
                    >
                      <span class="border-b border-dashed border-border-base group-hover:border-border-interactive-base transition-colors">
                        {operatorName()}
                      </span>
                      <Icon
                        name="pencil-line"
                        size="small"
                        class="text-text-weaker opacity-0 transition-opacity group-hover:opacity-100 self-center"
                      />
                    </button>
                  }
                >
                  <input
                    ref={(el) => (operatorInputRef = el)}
                    type="text"
                    value={operatorDraft()}
                    maxLength={MAX_OPERATOR_LEN}
                    placeholder={DEFAULT_OPERATOR}
                    onInput={(e) => setOperatorDraft(e.currentTarget.value)}
                    onBlur={commitOperator}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault()
                        commitOperator()
                      } else if (e.key === "Escape") {
                        e.preventDefault()
                        cancelOperator()
                      }
                    }}
                    class="min-w-[6ch] max-w-[18ch] rounded-md border border-border-interactive-base bg-surface-inset-base px-2 py-0.5 text-[28px] md:text-[32px] font-bold leading-tight text-text-strong outline-none focus:border-border-interactive-base"
                    style={{ width: `${Math.max(6, operatorDraft().length + 1)}ch` }}
                    aria-label="操作员名称"
                  />
                </Show>
                <span class="text-[28px] md:text-[32px] leading-none ml-1 transform origin-bottom-right hover:rotate-12 transition-transform cursor-default">👋</span>
              </h1>
              <p class="max-w-lg text-[14px] leading-relaxed text-text-weak mt-1">
                AI自主安全工作台。输入目标，调度智能体，输出报告。
              </p>
            </div>
            <div class="relative z-10 flex flex-wrap items-center gap-3 md:max-w-[58%] mt-2">
              <button class="a31-btn-accent !rounded-xl !px-6 !py-3 !text-[14px] !font-bold flex items-center gap-2 !text-text-on-interactive-base" onClick={chooseProject}>
                {language.t("command.project.open")}
                <span class="text-[16px] font-medium ml-1">+</span>
              </button>
              <button
                class="a31-btn-outline !bg-surface-raised-strong hover:!bg-surface-raised-strong-hover !border-border-base !text-text-strong !rounded-xl !px-5 !py-3 !text-[13px] !font-medium flex items-center gap-2 transition-colors shadow-sm"
                onClick={() => {
                  // Prefer Microsoft Edge inside the desktop shell; degrade
                  // gracefully to the OS default browser everywhere else.
                  const desktop = (window as unknown as { hivehackDesktop?: { openInEdge?(u: string): Promise<boolean> } }).hivehackDesktop
                  if (desktop?.openInEdge) {
                    void desktop.openInEdge(server.url)
                  } else {
                    window.open(server.url, "_blank", "noopener,noreferrer")
                  }
                }}
                onContextMenu={(e) => {
                  e.preventDefault()
                  dialog.show(() => <DialogSelectServer />)
                }}
                title={`点击在浏览器打开 ${server.url} · 右键切换服务器`}
              >
                <div classList={{ "size-2 rounded-full a31-pulse": true, [serverDotClass()]: true }} />
                {server.name}
                <span class="text-text-weaker ml-1 font-bold">›</span>
              </button>
              <button
                class="a31-btn-outline !bg-surface-raised-strong hover:!bg-surface-raised-strong-hover !border-border-base !text-text-strong !rounded-xl !px-5 !py-3 !text-[13px] !font-medium flex items-center gap-2 transition-colors shadow-sm"
                onClick={() => navigate("/tasks")}
              >
                <Icon name="task" size="small" class="opacity-80" />
                查看全部任务
                <span class="text-text-weaker ml-1 font-bold">›</span>
              </button>
            </div>
            {/* Honeycomb corner cluster — top-left decorative comb tiles */}
            <div
              aria-hidden
              class="pointer-events-none absolute -left-4 -top-3 hidden lg:flex flex-col gap-0.5 opacity-50 z-0"
            >
              <div class="flex gap-0.5">
                <span class="a31-hex-tile" style={{ width: "22px", height: "26px", opacity: "0.6" }} />
                <span class="a31-hex-tile is-accent" style={{ width: "22px", height: "26px", opacity: "0.85" }} />
                <span class="a31-hex-tile" style={{ width: "22px", height: "26px", opacity: "0.45" }} />
              </div>
              <div class="flex gap-0.5 ml-3">
                <span class="a31-hex-tile" style={{ width: "22px", height: "26px", opacity: "0.4" }} />
                <span class="a31-hex-tile" style={{ width: "22px", height: "26px", opacity: "0.25" }} />
              </div>
            </div>
            {/* Decorative orb + Saturn-like rings + floating chips (right side, hidden on small screens) */}
            <div
              aria-hidden
              class="pointer-events-none absolute right-0 top-0 hidden h-full w-[560px] md:block"
            >
              {/* Brand glow halo behind everything — wider, softer */}
              <div
                class="absolute inset-0"
                style={{
                  background:
                    "radial-gradient(ellipse 70% 60% at 58% 50%, color-mix(in srgb, var(--surface-brand-base) 24%, transparent) 0%, color-mix(in srgb, var(--surface-brand-base) 8%, transparent) 35%, transparent 70%)",
                }}
              />
              {/* Twinkling star field — three brightness tiers for depth */}
              <For
                each={[
                  // Bright stars (with stronger glow)
                  { l: 6, t: 18, s: 3, d: 0, b: 1 },
                  { l: 80, t: 8, s: 3, d: 0.2, b: 1 },
                  { l: 30, t: 86, s: 3, d: 1.6, b: 1 },
                  { l: 92, t: 14, s: 2.5, d: 0.7, b: 1 },
                  // Medium
                  { l: 22, t: 8, s: 2, d: 1.1, b: 0.7 },
                  { l: 38, t: 24, s: 2, d: 0.5, b: 0.7 },
                  { l: 12, t: 70, s: 2, d: 1.4, b: 0.7 },
                  { l: 95, t: 64, s: 2, d: 0.9, b: 0.7 },
                  { l: 70, t: 90, s: 2, d: 0.4, b: 0.7 },
                  { l: 55, t: 6, s: 2, d: 1.2, b: 0.7 },
                  { l: 88, t: 38, s: 2, d: 0.8, b: 0.7 },
                  { l: 4, t: 50, s: 2, d: 1.7, b: 0.7 },
                  // Dim, dust-like
                  { l: 16, t: 38, s: 1, d: 0.3, b: 0.4 },
                  { l: 46, t: 76, s: 1, d: 1.0, b: 0.4 },
                  { l: 62, t: 32, s: 1, d: 0.6, b: 0.4 },
                  { l: 74, t: 54, s: 1, d: 1.3, b: 0.4 },
                  { l: 18, t: 92, s: 1, d: 1.8, b: 0.4 },
                  { l: 84, t: 76, s: 1, d: 0.45, b: 0.4 },
                  { l: 50, t: 14, s: 1, d: 1.55, b: 0.4 },
                  { l: 36, t: 50, s: 1, d: 0.85, b: 0.4 },
                ]}
              >
                {(p) => (
                  <span
                    class="absolute rounded-full a31-twinkle"
                    style={{
                      left: `${p.l}%`,
                      top: `${p.t}%`,
                      width: `${p.s}px`,
                      height: `${p.s}px`,
                      "animation-delay": `${p.d}s`,
                      background: "var(--text-strong)",
                      "box-shadow": `0 0 ${p.s * 2.5}px color-mix(in srgb, var(--text-strong) ${p.b * 70}%, transparent), 0 0 ${p.s}px color-mix(in srgb, var(--text-strong) ${p.b * 100}%, transparent)`,
                      opacity: p.b * 0.8,
                    }}
                  />
                )}
              </For>

              {/* Advanced Dynamic Cyber Hive Core */}
              <svg
                viewBox="0 0 560 360"
                preserveAspectRatio="xMidYMid meet"
                class="absolute inset-0 size-full"
                xmlns="http://www.w3.org/2000/svg"
              >
                <defs>
                  {/* Hexagon shape template (radius = 100) */}
                  <polygon id="hex-100" points="0,-100 86.603,-50 86.603,50 0,100 -86.603,50 -86.603,-50" />

                  {/* Soft medium glow */}
                  <filter id="hex-glow" x="-50%" y="-50%" width="200%" height="200%">
                    <feGaussianBlur stdDeviation="4" result="blur" />
                    <feMerge>
                      <feMergeNode in="blur" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>
                  
                  {/* Wide strong glow */}
                  <filter id="hex-glow-strong" x="-50%" y="-50%" width="200%" height="200%">
                    <feGaussianBlur stdDeviation="12" result="blur1" />
                    <feGaussianBlur stdDeviation="24" result="blur2" />
                    <feMerge>
                      <feMergeNode in="blur2" />
                      <feMergeNode in="blur1" />
                      <feMergeNode in="SourceGraphic" />
                    </feMerge>
                  </filter>

                  {/* Beam gradient */}
                  <linearGradient id="core-beam" x1="0" y1="1" x2="0" y2="0">
                    <stop offset="0%" stop-color="var(--surface-brand-base)" stop-opacity="0.8" />
                    <stop offset="100%" stop-color="var(--surface-brand-base)" stop-opacity="0" />
                  </linearGradient>

                  {/* Shield gradient */}
                  <linearGradient id="hex-shield" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stop-color="var(--text-strong)" stop-opacity="0.8" />
                    <stop offset="20%" stop-color="var(--surface-brand-base)" stop-opacity="0.6" />
                    <stop offset="100%" stop-color="color-mix(in srgb, var(--surface-brand-base) 40%, transparent)" stop-opacity="0.1" />
                  </linearGradient>
                </defs>

                {/* Wide diffused halo at the base */}
                <ellipse cx="280" cy="200" rx="160" ry="60" fill="var(--surface-brand-base)" opacity="0.15" filter="url(#hex-glow-strong)" />

                <g transform="translate(280, 200)">
                  {/* Central glowing pillar */}
                  <polygon points="-40,0 40,0 25,-220 -25,-220" fill="url(#core-beam)" opacity="0.5" filter="url(#hex-glow)" />

                  {/* Floor Grid - Isometric */}
                  <g transform="scale(1, 0.55)">
                    <g fill="none" stroke="var(--surface-brand-base)" stroke-width="1.5">
                      <use href="#hex-100" transform="scale(1.2)" opacity="0.3" />
                      <use href="#hex-100" transform="scale(2.2)" opacity="0.15" stroke-dasharray="6 6" />
                      <use href="#hex-100" transform="scale(3.2)" opacity="0.08" />
                      <use href="#hex-100" transform="scale(4.2)" opacity="0.03" stroke-dasharray="12 12" />
                    </g>
                    {/* Connecting floor lines */}
                    <g stroke="var(--surface-brand-base)" stroke-width="1.5" opacity="0.15">
                      <line x1="0" y1="0" x2="0" y2="-420" />
                      <line x1="0" y1="0" x2="363.7" y2="210" />
                      <line x1="0" y1="0" x2="-363.7" y2="210" />
                    </g>
                    
                    {/* Floor data pulses */}
                    <circle cx="0" cy="0" r="4" fill="var(--text-strong)" filter="url(#hex-glow)">
                       <animateMotion path="M 0,0 L 0,-420" dur="3s" repeatCount="indefinite" />
                       <animate attributeName="opacity" values="1;0" dur="3s" repeatCount="indefinite" />
                    </circle>
                    <circle cx="0" cy="0" r="4" fill="var(--text-strong)" filter="url(#hex-glow)">
                       <animateMotion path="M 0,0 L 363.7,210" dur="3s" repeatCount="indefinite" begin="1s" />
                       <animate attributeName="opacity" values="1;0" dur="3s" repeatCount="indefinite" begin="1s" />
                    </circle>
                    <circle cx="0" cy="0" r="4" fill="var(--text-strong)" filter="url(#hex-glow)">
                       <animateMotion path="M 0,0 L -363.7,210" dur="3s" repeatCount="indefinite" begin="2s" />
                       <animate attributeName="opacity" values="1;0" dur="3s" repeatCount="indefinite" begin="2s" />
                    </circle>
                  </g>

                  {/* === Core Stack === */}
                  
                  {/* Base Platform */}
                  <g>
                    <use href="#hex-100" transform="scale(0.9, 0.495)" fill="color-mix(in srgb, var(--surface-brand-base) 10%, var(--background-base))" stroke="var(--surface-brand-base)" stroke-width="2" />
                    <use href="#hex-100" transform="scale(0.7, 0.385)" fill="var(--surface-brand-base)" opacity="0.2" />
                  </g>

                  {/* Level 1 Block */}
                  <g transform="translate(0, -25)">
                    <g>
                      <animateTransform attributeName="transform" type="translate" values="0,0; 0,-6; 0,0" dur="4s" repeatCount="indefinite" />
                      <use href="#hex-100" transform="scale(0.75, 0.4125)" fill="color-mix(in srgb, var(--surface-brand-base) 20%, var(--background-base))" stroke="var(--surface-brand-base)" stroke-width="2" />
                      <use href="#hex-100" transform="scale(0.55, 0.3025)" fill="var(--surface-brand-base)" opacity="0.3" filter="url(#hex-glow)" />
                      {/* Side panels for 3D extrusion */}
                      <path d="M -64.95,20.625 L 0,41.25 L 0,66.25 L -64.95,45.625 Z" fill="color-mix(in srgb, var(--surface-brand-base) 15%, var(--background-base))" opacity="0.8" />
                      <path d="M 0,41.25 L 64.95,20.625 L 64.95,45.625 L 0,66.25 Z" fill="color-mix(in srgb, var(--surface-brand-base) 25%, var(--background-base))" opacity="0.8" />
                    </g>
                  </g>

                  {/* Level 2 (Glowing Heart) */}
                  <g transform="translate(0, -60)">
                    <g>
                      <animateTransform attributeName="transform" type="translate" values="0,0; 0,-8; 0,0" dur="3s" repeatCount="indefinite" />
                      <use href="#hex-100" transform="scale(0.6, 0.33)" fill="color-mix(in srgb, var(--surface-brand-base) 40%, var(--background-base))" stroke="var(--surface-brand-base)" stroke-width="2.5" filter="url(#hex-glow)" />
                      <use href="#hex-100" transform="scale(0.4, 0.22)" fill="var(--text-strong)" opacity="0.9" filter="url(#hex-glow-strong)" />
                      {/* Heart inner pulse */}
                      <use href="#hex-100" transform="scale(0.2, 0.11)" fill="var(--text-strong)">
                        <animate attributeName="opacity" values="0.4;1;0.4" dur="1.5s" repeatCount="indefinite" />
                      </use>
                      
                      {/* Level 2 side panels */}
                      <path d="M -51.96,16.5 L 0,33 L 0,41 L -51.96,24.5 Z" fill="var(--surface-brand-base)" opacity="0.4" />
                      <path d="M 0,33 L 51.96,16.5 L 51.96,24.5 L 0,41 Z" fill="var(--surface-brand-base)" opacity="0.6" />
                    </g>
                  </g>

                  {/* Level 3 (Apex) */}
                  <g transform="translate(0, -100)">
                    <g>
                      <animateTransform attributeName="transform" type="translate" values="0,0; 0,-10; 0,0" dur="2.5s" repeatCount="indefinite" />
                      <use href="#hex-100" transform="scale(0.3, 0.165)" fill="var(--text-strong)" stroke="var(--surface-brand-base)" stroke-width="3" filter="url(#hex-glow-strong)" />
                    </g>
                  </g>

                  {/* === Orbiting Hex Fragments (Floating around the core) === */}
                  <g>
                    <animateTransform attributeName="transform" type="rotate" values="0; 360" dur="20s" repeatCount="indefinite" />
                    <g transform="translate(120, 0)">
                       <use href="#hex-100" transform="scale(0.15, 0.0825)" fill="none" stroke="var(--surface-brand-base)" stroke-width="6" filter="url(#hex-glow)" />
                       <animateTransform attributeName="transform" type="translate" values="120,-20; 120,20; 120,-20" dur="4s" repeatCount="indefinite" />
                    </g>
                    <g transform="translate(-100, -80)">
                       <use href="#hex-100" transform="scale(0.1, 0.055)" fill="var(--surface-brand-base)" filter="url(#hex-glow)" />
                       <animateTransform attributeName="transform" type="translate" values="-100,-80; -100,-100; -100,-80" dur="3.5s" repeatCount="indefinite" />
                    </g>
                    <g transform="translate(40, 110)">
                       <use href="#hex-100" transform="scale(0.08, 0.044)" fill="var(--text-strong)" filter="url(#hex-glow-strong)" />
                    </g>
                  </g>
                  
                  <g>
                    <animateTransform attributeName="transform" type="rotate" values="360; 0" dur="25s" repeatCount="indefinite" />
                    <g transform="translate(160, -40)">
                       <use href="#hex-100" transform="scale(0.12, 0.066)" fill="none" stroke="var(--surface-brand-base)" stroke-width="5" filter="url(#hex-glow)" />
                       <animateTransform attributeName="transform" type="translate" values="160,-40; 160,-20; 160,-40" dur="5s" repeatCount="indefinite" />
                    </g>
                    <g transform="translate(-140, 60)">
                       <use href="#hex-100" transform="scale(0.18, 0.099)" fill="var(--surface-brand-base)" opacity="0.4" />
                       <animateTransform attributeName="transform" type="translate" values="-140,60; -140,40; -140,60" dur="6s" repeatCount="indefinite" />
                    </g>
                  </g>

                  {/* HUD Rings floating above */}
                  <g transform="translate(0, -50) scale(1, 0.55)">
                    <circle cx="0" cy="0" r="160" fill="none" stroke="var(--surface-brand-base)" stroke-width="0.5" opacity="0.4" />
                    <circle cx="0" cy="0" r="160" fill="none" stroke="var(--surface-brand-base)" stroke-width="3" stroke-dasharray="20 40 100 80" opacity="0.6">
                       <animateTransform attributeName="transform" type="rotate" values="0; 360" dur="15s" repeatCount="indefinite" />
                    </circle>
                  </g>
                  <g transform="translate(0, -90) scale(1, 0.55)">
                    <circle cx="0" cy="0" r="120" fill="none" stroke="var(--surface-brand-base)" stroke-width="0.5" opacity="0.3" />
                    <circle cx="0" cy="0" r="120" fill="none" stroke="var(--surface-brand-base)" stroke-width="2" stroke-dasharray="10 20 50 100" opacity="0.8">
                       <animateTransform attributeName="transform" type="rotate" values="360; 0" dur="10s" repeatCount="indefinite" />
                    </circle>
                  </g>

                </g>

                {/* Ambient foreground particles */}
                <g fill="var(--text-strong)" filter="url(#hex-glow)">
                  <circle cx="150" cy="100" r="2.5">
                    <animate attributeName="opacity" values="0;1;0" dur="3s" repeatCount="indefinite" />
                  </circle>
                  <circle cx="450" cy="80" r="2">
                    <animate attributeName="opacity" values="0;1;0" dur="4s" repeatCount="indefinite" begin="1s" />
                  </circle>
                  <circle cx="380" cy="280" r="3">
                    <animate attributeName="opacity" values="0;0.8;0" dur="2.5s" repeatCount="indefinite" begin="0.5s" />
                  </circle>
                  <circle cx="120" cy="240" r="2">
                    <animate attributeName="opacity" values="0;0.9;0" dur="3.5s" repeatCount="indefinite" begin="1.5s" />
                  </circle>
                </g>
              </svg>

            </div>
          </div>

          {/* Today Overview panel */}
          <div class="a31-card flex flex-col gap-0 overflow-hidden">
            <div class="flex items-center justify-between px-5 pt-5 pb-3">
              <h2 class="text-[14px] font-semibold text-text-strong">今日概览</h2>
              <div class="flex items-center gap-1.5">
                <div classList={{ "size-2 rounded-full a31-pulse": true, [serverDotClass()]: true }} />
                <span classList={{ "text-[11px] font-medium": true, [serverStatusClass()]: true }}>
                  {serverStatusText()}
                </span>
              </div>
            </div>
            <div class="grid grid-cols-2 gap-px bg-border-weak-base flex-1">
              <OverviewCell
                label="Token消耗"
                value={initialLoading() ? "—" : formatTokens(tokenCount())}
                loading={initialLoading()}
                tone="neutral"
                spark={tokenSpark()}
              />
              <OverviewCell
                label="任务总数"
                value={initialLoading() ? "—" : taskCount()}
                loading={initialLoading()}
                tone="neutral"
                spark={taskSpark()}
                onClick={() => navigate("/tasks")}
              />
              <OverviewCell
                label="运行中"
                value={initialLoading() ? "—" : activeTaskCount()}
                loading={initialLoading()}
                tone={activeTaskCount() > 0 ? "success" : "neutral"}
                spark={activeTaskSpark()}
                pulse={activeTaskCount() > 0}
                onClick={() => navigate("/tasks")}
              />
              <OverviewCell
                label="发现漏洞"
                value={initialLoading() ? "—" : vulnCount()}
                loading={initialLoading()}
                tone={vulnCount() > 0 ? "warning" : "neutral"}
                spark={vulnSpark()}
                onClick={() => navigate("/vulnerabilities")}
              />
            </div>
          </div>
        </div>

        {/* ═══ Row 2: Recent Tasks + Live Activity Stream ═══ */}
        <div class="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_420px] a31-fade-in">
          {/* Recent Tasks */}
          <section class="a31-card flex flex-col overflow-hidden">
            <div class="flex items-center justify-between px-5 pt-5 pb-3">
              <h2 class="text-[14px] font-semibold text-text-strong">最近任务</h2>
              <button
                class="text-[11px] text-text-weaker hover:text-text-weak cursor-pointer"
                onClick={() => navigate("/tasks")}
              >
                查看全部 →
              </button>
            </div>
            <Switch>
              <Match when={initialLoading() && recentTasks().length === 0}>
                <div class="flex items-center justify-center py-10 text-[12px] text-text-weaker">加载中…</div>
              </Match>
              <Match when={recentTasks().length === 0}>
                <div class="flex flex-col items-center gap-2 py-10 text-text-weaker">
                  <Icon name="checklist" size="large" />
                  <span class="text-[13px]">暂无任务</span>
                </div>
              </Match>
              <Match when={true}>
                <ul class="flex flex-col">
                  <For each={recentTasks()}>
                    {(t) => (
                      <li>
                        <button
                          class="group flex w-full items-center gap-3 px-5 py-2.5 text-left border-t border-border-weak-base transition-colors hover:bg-surface-base-hover cursor-pointer"
                          onClick={() => openTask(t)}
                        >
                          <div classList={{ "size-2 rounded-full shrink-0": true, [statusDotClass(t.status)]: true }} />
                          <div class="flex flex-1 min-w-0 flex-col">
                            <span class="text-[13px] font-medium text-text-strong truncate group-hover:text-text-interactive-base transition-colors">
                              {t.title}
                            </span>
                            <span class="text-[11px] text-text-weaker truncate">
                              {t.projectName} · {DateTime.fromMillis(t.updated).toRelative()}
                            </span>
                          </div>
                          <span class={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-medium ${statusBadgeClass(t.status)}`}>
                            {statusLabel(t.status)}
                          </span>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Match>
            </Switch>
          </section>

          {/* Project Overview — aggregated per-project stats */}
          <section class="a31-card flex flex-col overflow-hidden">
            <div class="flex items-center justify-between px-5 pt-5 pb-3">
              <h2 class="text-[14px] font-semibold text-text-strong">项目概览</h2>
              <span class="text-[11px] text-text-weaker">
                {projects().length} 个项目
              </span>
            </div>
            <Switch>
              <Match when={initialLoading() && projects().length === 0}>
                <div class="flex items-center justify-center py-10 text-[12px] text-text-weaker">加载中…</div>
              </Match>
              <Match when={projects().length === 0}>
                <div class="flex flex-col items-center gap-2 py-10 text-text-weaker">
                  <Icon name="folder" size="large" />
                  <span class="text-[13px]">暂无项目</span>
                </div>
              </Match>
              <Match when={true}>
                <ul class="flex flex-col">
                  <For each={projects().slice(0, 8)}>
                    {(p) => (
                      <li>
                        <button
                          class="group flex w-full items-center gap-3 px-5 py-2.5 text-left border-t border-border-weak-base transition-colors hover:bg-surface-base-hover cursor-pointer"
                          onClick={() => navigate(`/${base64Encode(p.directory)}`)}
                        >
                          {/* Status indicator */}
                          <span
                            classList={{
                              "size-2 rounded-full shrink-0": true,
                              "bg-icon-success-base a31-pulse": p.active > 0,
                              "bg-border-base": p.active === 0,
                            }}
                          />
                          <div class="flex flex-1 min-w-0 flex-col gap-0.5">
                            <div class="flex items-center gap-2">
                              <span class="text-[13px] font-medium text-text-strong truncate group-hover:text-text-interactive-base transition-colors">
                                {p.projectName}
                              </span>
                            </div>
                            <div class="flex items-center gap-3 text-[11px] text-text-weaker">
                              <span>{p.sessions} 会话</span>
                              <Show when={p.vulns > 0}>
                                <span class="text-icon-warning-base">{p.vulns} 漏洞</span>
                              </Show>
                              <Show when={p.active > 0}>
                                <span class="text-icon-success-base">{p.active} 运行中</span>
                              </Show>
                            </div>
                          </div>
                          <span class="shrink-0 text-[10px] text-text-weaker tabular-nums">
                            {p.lastActive ? DateTime.fromMillis(p.lastActive).toRelative({ style: "narrow" }) : "—"}
                          </span>
                        </button>
                      </li>
                    )}
                  </For>
                </ul>
              </Match>
            </Switch>
          </section>
        </div>

        {/* ═══ Row 3: Vulnerability Severity + Recent Vulnerabilities ═══ */}
        <div class="grid grid-cols-1 gap-6 lg:grid-cols-[420px_1fr] a31-fade-in">
          {/* Severity breakdown */}
          <section class="a31-card flex flex-col overflow-hidden justify-between">
            {/* Header */}
            <div class="flex items-center justify-between px-5 pt-5 pb-3">
              <div class="flex items-center gap-2.5">
                <Icon name="circle-check" size="small" class="text-icon-success-base" />
                <div class="flex flex-col">
                  <h2 class="text-[15px] font-semibold text-text-strong">漏洞分布</h2>
                  <p class="text-[12px] text-text-weaker mt-0.5">
                    发现漏洞 {vulnCount()} 个，建议优先修复高危及以上漏洞
                  </p>
                </div>
              </div>
              <button
                class="text-[13px] font-medium text-text-interactive-base hover:underline cursor-pointer flex items-center gap-0.5 shrink-0"
                onClick={() => navigate("/vulnerabilities")}
              >
                查看全部
                <Icon name="chevron-right" size="small" />
              </button>
            </div>

            {/* Chart + Breakdown */}
            <div class="flex items-center px-5 py-6 gap-8 flex-1">
              {/* Donut chart - left */}
              <div class="shrink-0 flex items-center justify-center">
                <VulnDonutChart counts={sevCounts()} total={vulnCount()} />
              </div>

              {/* Severity rows - right */}
              <div class="flex-1 flex flex-col justify-between gap-5">
                <For each={SEVERITY_ORDER}>
                  {(sev) => {
                    const count = () => sevCounts()[sev]
                    const total = () => Math.max(1, vulnCount())
                    const pct = () => Math.round((count() / total()) * 100)
                    return (
                      <div class="flex items-center gap-2">
                        {/* Label */}
                        <span
                          class="text-[13px] font-semibold w-7 shrink-0"
                          style={sev === "high" ? { color: "#f97316" } : undefined}
                          classList={{ [SEVERITY_TEXT[sev]]: sev !== "high" }}
                        >
                          {SEVERITY_LABEL[sev]}
                        </span>
                        {/* Count */}
                        <span class="text-[15px] font-bold text-text-strong w-6 text-right tabular-nums shrink-0">
                          {count()}
                        </span>
                        {/* Colored dot */}
                        <span
                          class="size-2.5 rounded-full shrink-0 ml-2"
                          style={sev === "high" ? { "background-color": "#f97316" } : undefined}
                          classList={{ [SEVERITY_DOT[sev]]: sev !== "high" }}
                        />
                        {/* Progress bar */}
                        <div class="flex-1 h-2 rounded-full bg-surface-raised-stronger overflow-hidden">
                          <div
                            class="h-full rounded-full transition-all duration-1000 ease-out"
                            style={{
                              width: `${vulnCount() === 0 ? 0 : pct()}%`,
                              ...(sev === "high" ? { "background-color": "#f97316" } : {}),
                            }}
                            classList={{ [SEVERITY_BG_SOLID[sev]]: sev !== "high" }}
                          />
                        </div>
                        {/* Percentage */}
                        <span class="text-[12px] text-text-weaker w-8 text-right tabular-nums shrink-0">
                          {vulnCount() === 0 ? "0%" : `${pct()}%`}
                        </span>
                      </div>
                    )
                  }}
                </For>
              </div>
            </div>

            {/* Security advice - always at bottom */}
            <div class="px-5 pb-5 mt-auto">
              <Show when={vulnCount() > 0 && (sevCounts().critical > 0 || sevCounts().high > 0)}>
                <div class="flex items-center gap-2.5 px-4 py-2.5 rounded-lg bg-surface-success-base/30 border border-icon-success-base/20">
                  <Icon name="circle-check" size="small" class="text-icon-success-base shrink-0" />
                  <span class="text-[12px] text-text-base">
                    <span class="font-semibold">安全建议</span>
                    <span class="mx-1.5 opacity-40">|</span>
                    请优先处理严重和高危漏洞，以降低系统风险。
                  </span>
                </div>
              </Show>
              <Show when={vulnCount() === 0 || (sevCounts().critical === 0 && sevCounts().high === 0)}>
                <div class="flex items-center gap-2.5 px-4 py-2.5 rounded-lg bg-surface-success-base/30 border border-icon-success-base/20">
                  <Icon name="circle-check" size="small" class="text-icon-success-base shrink-0" />
                  <span class="text-[12px] text-text-base">
                    <span class="font-semibold">安全状态</span>
                    <span class="mx-1.5 opacity-40">|</span>
                    {vulnCount() === 0 ? "暂无漏洞发现，系统安全状态良好。" : "当前无严重/高危漏洞，请持续关注中低危问题。"}
                  </span>
                </div>
              </Show>
            </div>
          </section>

          {/* Recent vulnerabilities */}
          <section class="a31-card flex flex-col overflow-hidden">
            <div class="flex items-center justify-between px-5 pt-5 pb-3">
              <h2 class="text-[14px] font-semibold text-text-strong">最近漏洞</h2>
              <span class="text-[11px] text-text-weaker">{vulnCount()} 项总计</span>
            </div>
            <Switch>
              <Match when={initialLoading() && recentVulns().length === 0}>
                <div class="flex items-center justify-center py-10 text-[12px] text-text-weaker">加载中…</div>
              </Match>
              <Match when={recentVulns().length === 0}>
                <div class="flex flex-col items-center gap-2 py-10 text-text-weaker">
                  <Icon name="circle-check" size="large" class="text-icon-success-base" />
                  <span class="text-[13px]">暂无漏洞，继续保持</span>
                </div>
              </Match>
              <Match when={true}>
                <ul class="flex flex-col">
                  <For each={recentVulns()}>
                    {(v) => {
                      // Re-evaluates whenever the `now` ticker fires (every
                      // 30s) so the badge fades out once the vuln ages past
                      // the NEW_VULN_WINDOW_MS threshold.
                      const isNew = () => now() - v.time < NEW_VULN_WINDOW_MS
                      return (
                        <li>
                          <button
                            class="group flex w-full items-start gap-3 px-5 py-2.5 text-left border-t border-border-weak-base transition-colors hover:bg-surface-base-hover cursor-pointer"
                            onClick={() => openVuln(v)}
                          >
                            <span
                              class={`shrink-0 mt-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-medium uppercase tracking-wide ${v.vuln.severity !== "high" ? `${SEVERITY_BG[v.vuln.severity]} ${SEVERITY_TEXT[v.vuln.severity]}` : ""}`}
                              style={v.vuln.severity === "high" ? { "background-color": "rgba(249, 115, 22, 0.2)", color: "#f97316" } : undefined}
                            >
                              {SEVERITY_LABEL[v.vuln.severity]}
                            </span>
                            <div class="flex flex-1 min-w-0 flex-col gap-0.5">
                              <span class="flex items-center gap-1.5 min-w-0">
                                <span class="truncate text-[13px] font-medium text-text-strong group-hover:text-text-interactive-base transition-colors">
                                  {v.vuln.title}
                                </span>
                                <Show when={isNew()}>
                                  {/* "新发现" — pulses softly to draw the eye
                                      to vulns reported in the last 10 min. */}
                                  <span
                                    class="shrink-0 inline-flex items-center gap-1 px-1.5 py-px rounded-full text-[9px] font-medium leading-none whitespace-nowrap"
                                    style={{
                                      "background-color": "rgba(34, 197, 94, 0.16)",
                                      color: "var(--icon-success-base)",
                                      border: "1px solid rgba(34, 197, 94, 0.32)",
                                    }}
                                    title={`${DateTime.fromMillis(v.time).toRelative({ style: "narrow" })} 上报`}
                                  >
                                    <span
                                      class="size-1 rounded-full a31-pulse"
                                      style={{ "background-color": "var(--icon-success-base)" }}
                                    />
                                    新发现
                                  </span>
                                </Show>
                              </span>
                              <span class="truncate text-[11px] text-text-weaker">
                                {v.projectName} · {v.sessionTitle}
                              </span>
                            </div>
                            <span class="shrink-0 text-[10px] text-text-weaker">
                              {DateTime.fromMillis(v.time).toRelative({ style: "narrow" })}
                            </span>
                          </button>
                        </li>
                      )
                    }}
                  </For>
                </ul>
              </Match>
            </Switch>
          </section>
        </div>

        {/* ═══ Row 5: System status ═══ */}
        <section class="a31-card flex flex-col overflow-hidden a31-fade-in">
          <div class="flex items-center justify-between px-5 pt-5 pb-3">
            <h2 class="text-[14px] font-semibold text-text-strong">系统状态</h2>
            <button
              class="text-[11px] text-text-weaker hover:text-text-weak cursor-pointer"
              onClick={() => navigate("/settings")}
            >
              查看详情
            </button>
          </div>
          <div class="flex flex-col">
            <For each={services()}>
              {(svc) => (
                <div class="flex items-center justify-between px-5 py-3 border-b border-border-weak-base last:border-b-0">
                  <div class="flex items-center gap-3">
                    <Icon name="server" size="small" class="text-icon-base" />
                    <div class="flex flex-col">
                      <span class="text-[13px] text-text-strong">{svc.name}</span>
                      <span class="text-[11px] text-text-weaker">{svc.detail}</span>
                    </div>
                  </div>
                  <div class="flex items-center gap-2">
                    <div
                      classList={{
                        "size-2 rounded-full": true,
                        "bg-icon-success-base": svc.status === "ok",
                        "bg-icon-warning-base": svc.status === "warn",
                        "bg-icon-critical-base": svc.status === "off",
                      }}
                    />
                    <span
                      classList={{
                        "text-[11px] font-medium": true,
                        "text-icon-success-base": svc.status === "ok",
                        "text-icon-warning-base": svc.status === "warn",
                        "text-icon-critical-base": svc.status === "off",
                      }}
                    >
                      {svc.status === "ok" ? "运行正常" : svc.status === "warn" ? "部分可用" : "离线"}
                    </span>
                  </div>
                </div>
              )}
            </For>
          </div>
        </section>
      </div>

      {/* Desktop pet — floating sprite (manage in Settings → 桌面宠物) */}
      <DesktopPet />
    </div>
  )
}
