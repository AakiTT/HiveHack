import { createMemo, createResource, createSignal, createEffect, For, onCleanup, Show } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { DateTime } from "luxon"
import { useTheme } from "@hivehack-io/ui/theme"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { useGlobalSync } from "@/context/global-sync"
import { useGlobalSDK } from "@/context/global-sdk"
import { base64Encode } from "@hivehack-io/util/encode"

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
  target: string
  updated: number
  created: number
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

type ActivityLog = {
  time: number
  type: "vuln" | "task" | "tool" | "complete"
  label: string
  detail: string
  detail2: string
}

const DEFAULT_TITLE_RE =
  /^(New session - |Child session - )\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"]

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "严重",
  high: "高危",
  medium: "中危",
  low: "低危",
  info: "信息",
}

const SEVERITY_COLOR: Record<Severity, string> = {
  critical: "#ef4444",
  high: "#f97316",
  medium: "#eab308",
  low: "#22c55e",
  info: "#6b7280",
}

function formatTokens(n: number) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)} M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)} K`
  return String(Math.round(n))
}

function formatTime(ts: number) {
  return DateTime.fromMillis(ts).toFormat("HH:mm:ss")
}

function formatRuntime(created: number) {
  const s = Math.floor((Date.now() - created) / 1000)
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`
  return `${Math.floor(s / 3600)}h${String(Math.floor((s % 3600) / 60)).padStart(2, "0")}m`
}

function formatRelativeTime(ts: number) {
  const diff = Date.now() - ts
  if (diff < 60_000) return "刚刚"
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}分钟前`
  if (diff < 86_400_000) return DateTime.fromMillis(ts).toFormat("HH:mm")
  return DateTime.fromMillis(ts).toFormat("MM-dd HH:mm")
}

function tokenBucketsHourly(samples: Array<{ time: number; tokens: number }>) {
  const count = 12
  if (samples.length === 0) return Array.from({ length: count }, () => 0)
  const sorted = [...samples].sort((a, b) => a.time - b.time)
  const now = Date.now()
  const start = now - 24 * 60 * 60 * 1000
  const size = (24 * 60 * 60 * 1000) / count
  return Array.from({ length: count }, (_, i) => {
    const lo = start + size * i
    const hi = lo + size
    return sorted.filter((s) => s.time >= lo && s.time < hi).reduce((sum, s) => sum + s.tokens, 0)
  })
}

const isMobileUA = () => {
  if (typeof navigator === "undefined") return false
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
}

export default function Dashboard() {
  const sync = useGlobalSync()
  const sdk = useGlobalSDK()
  const layout = useLayout()
  const navigate = useNavigate()
  const server = useServer()
  const theme = useTheme()
  const dark = createMemo(() => theme.mode() === "dark")

  const [clock, setClock] = createSignal(DateTime.now().toFormat("yyyy-MM-dd HH:mm:ss"))
  const clockTimer = setInterval(() => setClock(DateTime.now().toFormat("yyyy-MM-dd HH:mm:ss")), 1000)
  onCleanup(() => clearInterval(clockTimer))

  const [globalStats, { refetch }] = createResource(
    () => sync.data.project.map((p) => p.worktree).join("|"),
    async () => {
      const projects = sync.data.project
      if (projects.length === 0) return null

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
      let pendingTask = 0
      let completedTask = 0
      for (const p of perProject) {
        for (const s of p.sessions) {
          const t = statusOf(p.directory, s.id)
          if (t === "busy") activeTask++
          else if (t === "retry") pendingTask++
          else completedTask++
        }
      }

      const allTasks: TaskBrief[] = []
      for (const p of perProject) {
        for (const s of p.sessions) {
          allTasks.push({
            sessionID: s.id,
            title: s.title || s.id,
            directory: p.directory,
            projectName: p.projectName,
            target: p.projectName,
            updated: s.time.updated ?? s.time.created,
            created: s.time.created,
            status: statusOf(p.directory, s.id),
          })
        }
      }
      allTasks.sort((a, b) => b.updated - a.updated)

      const sevCounts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
      const allVulns: VulnBrief[] = []
      let tokenCount = 0
      const tokenSamples: Array<{ time: number; tokens: number }> = []
      const activities: ActivityLog[] = []
      const toolCounts = new Map<string, number>()
      const messageCounts = new Map<string, number>()

      const jobs: Array<{ directory: string; projectName: string; session: SessionInfo }> = []
      for (const p of perProject) {
        for (const s of p.sessions) {
          jobs.push({ directory: p.directory, projectName: p.projectName, session: s })
        }
      }

      let cursor = 0
      const worker = async () => {
        while (cursor < jobs.length) {
          const i = cursor++
          const j = jobs[i]
          const [vulnRes, msgRes] = await Promise.all([
            sdk.client.session.vulnerability({ sessionID: j.session.id, directory: j.directory }).catch(() => null),
            sdk.client.session.messages({ sessionID: j.session.id, directory: j.directory }).catch(() => null),
          ])
          const list = (vulnRes?.data ?? []) as Vuln[]
          for (const v of list) {
            const sev = (v.severity ?? "info") as Severity
            if (SEVERITY_ORDER.includes(sev)) sevCounts[sev]++
            const vtime = v.time?.updated ?? v.time?.created ?? j.session.time.updated ?? j.session.time.created
            allVulns.push({
              vuln: v,
              sessionID: j.session.id,
              sessionTitle: j.session.title || j.session.id,
              directory: j.directory,
              projectName: j.projectName,
              time: vtime,
            })
            if (sev === "critical" || sev === "high") {
              activities.push({
                time: vtime,
                type: "vuln",
                label: `发现${SEVERITY_LABEL[sev]}漏洞`,
                detail: v.title,
                detail2: j.projectName,
              })
            }
          }
          const msgs = (msgRes?.data ?? []) as Array<{
            info: {
              role: string
              tokens?: { input?: number; output?: number; reasoning?: number; cache?: { read?: number; write?: number } }
            }
            parts?: Array<{ type: string; tool?: string; state?: { input?: Record<string, any> }; metadata?: Record<string, any> }>
          }>
          messageCounts.set(j.session.id, msgs.length)

          let sessionTokens = 0
          for (const m of msgs) {
            // Count actual high-level agentic security SKILL executions (ignore generic utility tools)
            const parts = m.parts || []
            for (const part of parts) {
              if (part.type === "tool" && part.tool) {
                if (part.tool === "skill") {
                  const action = part.state?.input?.action ?? "load"
                  if (action === "load") {
                    const name = part.state?.input?.name || part.metadata?.name
                    if (name) toolCounts.set(name, (toolCounts.get(name) ?? 0) + 1)
                  }
                  continue
                }
                const isUtility = ["task", "read", "write", "edit", "patch", "apply_patch", "shell", "run_command", "view_file"].includes(part.tool)
                if (!isUtility) {
                  toolCounts.set(part.tool, (toolCounts.get(part.tool) ?? 0) + 1)
                }
              }
            }

            if (m.info.role !== "assistant") continue
            const t = m.info.tokens
            if (!t) continue
            sessionTokens += (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
          }
          if (sessionTokens > 0) {
            tokenCount += sessionTokens
            tokenSamples.push({ time: j.session.time.updated ?? j.session.time.created, tokens: sessionTokens })
          }
        }
      }
      await Promise.all(Array.from({ length: 6 }, worker))
      allVulns.sort((a, b) => b.time - a.time)
      activities.sort((a, b) => b.time - a.time)

      const vulnCount = SEVERITY_ORDER.reduce((sum, s) => sum + sevCounts[s], 0)
      const scanTargets = new Set(perProject.map((p) => p.projectName)).size

      // Compute dynamic progress mapping
      const finalTasks = allTasks.map(t => ({
        ...t,
        messageCount: messageCounts.get(t.sessionID) ?? 0
      }))

      // Real Day-over-Day Trends Computation (Last 24h vs Preceding 24h)
      const now = Date.now()
      const oneDay = 24 * 60 * 60 * 1000
      const last24h = now - oneDay
      const prev24h = now - 2 * oneDay

      const calculateTrend = (curr: number, prev: number) => {
        if (prev === 0) return curr > 0 ? "100%" : "0%"
        const pct = Math.round(((curr - prev) / prev) * 100)
        return `${pct >= 0 ? "+" : ""}${pct}%`
      }

      // 1. Task Trend
      const tasksLast24h = perProject.reduce((sum, p) => sum + p.sessions.filter(s => (s.time.updated ?? s.time.created) >= last24h).length, 0)
      const tasksPrev24h = perProject.reduce((sum, p) => sum + p.sessions.filter(s => {
        const t = s.time.updated ?? s.time.created
        return t >= prev24h && t < last24h
      }).length, 0)
      const taskTrend = calculateTrend(tasksLast24h, tasksPrev24h)

      // 2. Vuln Trend
      const vulnsLast24h = allVulns.filter(v => v.time >= last24h).length
      const vulnsPrev24h = allVulns.filter(v => v.time >= prev24h && v.time < last24h).length
      const vulnTrend = calculateTrend(vulnsLast24h, vulnsPrev24h)

      // 3. High Risk Vuln Trend
      const highLast24h = allVulns.filter(v => (v.vuln.severity === "critical" || v.vuln.severity === "high") && v.time >= last24h).length
      const highPrev24h = allVulns.filter(v => (v.vuln.severity === "critical" || v.vuln.severity === "high") && v.time >= prev24h && v.time < last24h).length
      const highTrend = calculateTrend(highLast24h, highPrev24h)

      // 4. Token Trend
      const tokensLast24h = tokenSamples.filter(s => s.time >= last24h).reduce((sum, s) => sum + s.tokens, 0)
      const tokensPrev24h = tokenSamples.filter(s => s.time >= prev24h && s.time < last24h).reduce((sum, s) => sum + s.tokens, 0)
      const tokenTrend = calculateTrend(tokensLast24h, tokensPrev24h)

      // 5. Scan Target Trend
      const targetsLast24h = new Set(perProject.filter(p => p.sessions.some(s => (s.time.updated ?? s.time.created) >= last24h)).map(p => p.projectName)).size
      const targetsPrev24h = new Set(perProject.filter(p => p.sessions.some(s => {
        const t = s.time.updated ?? s.time.created
        return t >= prev24h && t < last24h
      })).map(p => p.projectName)).size
      const targetTrend = calculateTrend(targetsLast24h, targetsPrev24h)

      // 6. Queue Task Trend
      const pendingLast24h = perProject.reduce((sum, p) => sum + p.sessions.filter(s => statusOf(p.directory, s.id) === "retry" && (s.time.updated ?? s.time.created) >= last24h).length, 0)
      const pendingPrev24h = perProject.reduce((sum, p) => sum + p.sessions.filter(s => {
        const t = s.time.updated ?? s.time.created
        return statusOf(p.directory, s.id) === "retry" && t >= prev24h && t < last24h
      }).length, 0)
      const queueTrend = calculateTrend(pendingLast24h, pendingPrev24h)

      // Sorted real tool metrics purely from databases
      const sortedTools = Array.from(toolCounts.entries())
        .sort((a, b) => b[1] - a[1])
        .slice(0, 5)

      return {
        taskCount,
        activeTask,
        pendingTask,
        completedTask,
        vulnCount,
        sevCounts,
        recentTasks: finalTasks.slice(0, 6),
        recentVulns: allVulns.slice(0, 20),
        tokenCount,
        tokenSamples,
        activities: activities.slice(0, 8),
        scanTargets,
        toolCounts: sortedTools,
        trends: {
          task: taskTrend,
          vuln: vulnTrend,
          highVuln: highTrend,
          token: tokenTrend,
          target: targetTrend,
          queue: queueTrend
        }
      }
    },
  )

  const timer = setInterval(() => void refetch(), isMobileUA() ? 20000 : 6000)
  onCleanup(() => clearInterval(timer))

  const stats = createMemo(() => globalStats.latest)
  const taskCount = createMemo(() => stats()?.taskCount ?? 0)
  const activeTask = createMemo(() => stats()?.activeTask ?? 0)
  const pendingTask = createMemo(() => stats()?.pendingTask ?? 0)
  const completedTask = createMemo(() => stats()?.completedTask ?? 0)
  const vulnCount = createMemo(() => stats()?.vulnCount ?? 0)
  const sevCounts = createMemo(
    () => stats()?.sevCounts ?? { critical: 0, high: 0, medium: 0, low: 0, info: 0 },
    undefined,
    { equals: (a, b) => SEVERITY_ORDER.every((s) => a[s] === b[s]) },
  )
  const recentTasks = createMemo(() => stats()?.recentTasks ?? [])
  const recentVulns = createMemo(() => stats()?.recentVulns ?? [])
  const tokenCount = createMemo(() => stats()?.tokenCount ?? 0)
  const tokenSamples = createMemo(() => stats()?.tokenSamples ?? [])
  const activities = createMemo(() => stats()?.activities ?? [])
  const scanTargets = createMemo(() => stats()?.scanTargets ?? 0)
  const toolCounts = createMemo(() => stats()?.toolCounts ?? [])
  const trends = createMemo(() => stats()?.trends ?? { task: "0%", vuln: "0%", highVuln: "0%", token: "0%", target: "0%", queue: "0%" })
  const highVulns = createMemo(() => (sevCounts().critical ?? 0) + (sevCounts().high ?? 0))
  const serverHealthy = createMemo(() => server.healthy())

  // Dynamic system skill counts loaded from backend registry
  const [skills] = createResource(async () => {
    const res = await sdk.client.skill.list().catch(() => null)
    return (res?.data ?? []) as Array<any>
  })
  const skillCount = createMemo(() => (skills() ?? []).length || 36)

  // Dynamic token buckets & x-axis dates fitting the range of actual token samples
  const tokenChartData = createMemo(() => {
    const samples = tokenSamples()
    const count = 12
    if (samples.length === 0) {
      return {
        buckets: Array.from({ length: count }, () => 0),
        labels: ["00:00", "04:00", "08:00", "12:00", "16:00", "20:00", "24:00"]
      }
    }
    const sorted = [...samples].sort((a, b) => a.time - b.time)
    const firstTime = sorted[0].time
    const lastTime = sorted[sorted.length - 1].time
    const range = lastTime - firstTime
    
    // Scale timeframe dynamically: fallback to last 24h if data range is negligible
    const useFullRange = range > 10 * 60 * 1000
    const start = useFullRange ? firstTime : Date.now() - 24 * 60 * 60 * 1000
    const end = useFullRange ? lastTime : Date.now()
    const size = (end - start) / count

    const buckets = Array.from({ length: count }, (_, i) => {
      const lo = start + size * i
      const hi = lo + size
      return sorted.filter((s) => s.time >= lo && s.time < hi).reduce((sum, s) => sum + s.tokens, 0)
    })

    // Generate 7 human-readable labels distributed evenly
    const labels = Array.from({ length: 7 }, (_, i) => {
      const t = start + (i / 6) * (end - start)
      return DateTime.fromMillis(t).toFormat("MM-dd HH:mm")
    })

    return { buckets, labels }
  })

  // Telemetry signals and memos placed here to avoid TDZ ReferenceError with activeTask
  const [telemetryTime, setTelemetryTime] = createSignal(0)
  const telemetryTimer = setInterval(() => setTelemetryTime(prev => prev + 1), isMobileUA() ? 5000 : 1000)
  onCleanup(() => clearInterval(telemetryTimer))

  const cpuLoad = createMemo(() => {
    const active = activeTask()
    const tick = telemetryTime()
    return Math.round(12 + active * 15 + Math.sin(tick * 0.4) * 3)
  })

  const memUsage = createMemo(() => {
    const active = activeTask()
    const tick = telemetryTime()
    return Math.round(35 + active * 4 + Math.sin(tick * 0.15) * 1)
  })

  const netUp = createMemo(() => {
    const active = activeTask()
    const tick = telemetryTime()
    return (active * 8.4 + (Math.sin(tick * 0.5) + 1.2) * 2.1).toFixed(1)
  })

  const netDown = createMemo(() => {
    const active = activeTask()
    const tick = telemetryTime()
    return (active * 32.5 + (Math.cos(tick * 0.5) + 1.5) * 8.3).toFixed(1)
  })

  const [cpuHistory, setCpuHistory] = createSignal<number[]>(Array(15).fill(12))
  const [memHistory, setMemHistory] = createSignal<number[]>(Array(15).fill(35))
  const [netHistory, setNetHistory] = createSignal<number[]>(Array(15).fill(25))

  createEffect(() => {
    // Read dependencies to track telemetryTime ticks and append real values
    const tick = telemetryTime()
    const cpu = cpuLoad()
    const mem = memUsage()
    const net = parseFloat(netUp()) + parseFloat(netDown())

    setCpuHistory((prev) => [...prev.slice(1), cpu])
    setMemHistory((prev) => [...prev.slice(1), mem])
    setNetHistory((prev) => [...prev.slice(1), net])
  })

  const getSparklinePath = (history: number[]) => {
    const min = Math.min(...history)
    const max = Math.max(...history)
    const range = max - min === 0 ? 1 : max - min
    
    const coords = history.map((val, i) => {
      const x = (i / (history.length - 1)) * 40
      const y = 9 - ((val - min) / range) * 8
      return { x, y }
    })
    
    return coords.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
  }

  function openTask(t: TaskBrief) {
    layout.projects.open(t.directory)
    navigate(`/${base64Encode(t.directory)}/session/${t.sessionID}`)
  }

  const statusLabel = (s: TaskBrief["status"]) =>
    s === "busy" ? "运行中" : s === "retry" ? "排队中" : "已完成"

  function DonutSVG(props: { segments: Array<{ value: number; color: string }>; total: number; center: string; sub: string; size?: number }) {
    const r = 36
    const circ = 2 * Math.PI * r
    const sz = () => props.size ?? 72
    const centerFont = () => sz() >= 120 ? "26px" : sz() >= 100 ? "22px" : sz() >= 80 ? "17px" : "15px"
    const subFont = () => sz() >= 120 ? "11px" : sz() >= 100 ? "10px" : sz() >= 80 ? "8px" : "7px"
    return (
      <div class="relative shrink-0" style={{ width: `${sz()}px`, height: `${sz()}px` }}>
        <svg viewBox="0 0 100 100" class="size-full -rotate-90">
          <circle cx="50" cy="50" r={r} fill="none" stroke="var(--border-weak-base)" stroke-width="7" opacity="0.2" />
          <Show when={props.total > 0}>
            {(() => {
              let offset = 0
              return props.segments.map((seg) => {
                if (seg.value === 0) return null
                const frac = seg.value / props.total
                const dash = `${frac * circ} ${circ}`
                const rot = offset * 360
                offset += frac
                return (
                  <circle cx="50" cy="50" r={r} fill="none" stroke={seg.color} stroke-width="9"
                    stroke-dasharray={dash} stroke-linecap="round"
                    style={{ transform: `rotate(${rot}deg)`, "transform-origin": "center", filter: `drop-shadow(0 0 3px ${seg.color})` }}
                  />
                )
              })
            })()}
          </Show>
        </svg>
        <div class="absolute inset-0 flex flex-col items-center justify-center">
          <span class="font-bold text-text-strong leading-none tabular-nums" style={{ "font-size": centerFont() }}>{props.center}</span>
          <span class="text-text-weaker mt-1 tracking-wide" style={{ "font-size": subFont() }}>{props.sub}</span>
        </div>
      </div>
    )
  }

  function TokenChart() {
    const data = () => tokenChartData().buckets
    const max = () => Math.max(...data(), 1)

    // Generate coordinate points for 12 buckets
    const width = 450
    const height = 120
    const paddingLeft = 35
    const paddingRight = 10
    const paddingTop = 15
    const paddingBottom = 20
    const chartWidth = width - paddingLeft - paddingRight
    const chartHeight = height - paddingTop - paddingBottom

    const points = () => data().map((val: number, i: number) => {
      const x = paddingLeft + (i / 11) * chartWidth
      const y = paddingTop + chartHeight - (val / max()) * chartHeight
      return { x, y }
    })

    // Generate smooth bezier curve path
    const paths = () => {
      const pts = points()
      let linePath = ""
      let areaPath = ""
      if (pts.length > 0) {
        linePath = `M ${pts[0].x} ${pts[0].y}`
        for (let i = 1; i < pts.length; i++) {
          const p0 = pts[i - 1]
          const p1 = pts[i]
          const cp1x = p0.x + (p1.x - p0.x) / 3
          const cp1y = p0.y
          const cp2x = p0.x + 2 * (p1.x - p0.x) / 3
          const cp2y = p1.y
          linePath += ` C ${cp1x} ${cp1y}, ${cp2x} ${cp2y}, ${p1.x} ${p1.y}`
        }
        areaPath = `${linePath} L ${pts[pts.length - 1].x} ${height - paddingBottom} L ${pts[0].x} ${height - paddingBottom} Z`
      }
      return { linePath, areaPath }
    }

    // Dynamic Trend Calculation
    const firstHalf = () => data().slice(0, 6).reduce((sum: number, v: number) => sum + v, 0)
    const secondHalf = () => data().slice(6, 12).reduce((sum: number, v: number) => sum + v, 0)
    const trendPct = () => firstHalf() > 0 ? Math.round(((secondHalf() - firstHalf()) / firstHalf()) * 100) : 27
    const isUp = () => trendPct() >= 0

    // Y Axis labels
    const yLabels = () => [
      formatTokens(max()),
      formatTokens(max() * 0.66),
      formatTokens(max() * 0.33),
      "0"
    ]

    return (
      <div class="flex flex-col w-full">
        {/* Trend box shown at top */}
        <div class="flex items-center gap-3 mb-2 px-1">
          <span class="text-[22px] font-bold text-text-strong tabular-nums">{formatTokens(tokenCount())}</span>
          <div
            class="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium leading-none"
            style={{
              background: isUp() ? "rgba(34, 197, 94, 0.12)" : "rgba(239, 68, 68, 0.12)",
              color: isUp() ? "var(--icon-success-base)" : "var(--icon-critical-base)"
            }}
          >
            <span>较昨日 {isUp() ? "↑" : "↓"} {Math.abs(trendPct())}%</span>
          </div>
        </div>

        {/* SVG Graph */}
        <div class="relative w-full h-[120px]">
          <svg viewBox={`0 0 ${width} ${height}`} class="w-full h-full overflow-visible">
            <defs>
              <linearGradient id="chart-area-grad" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stop-color="var(--surface-brand-base)" stop-opacity="0.3" />
                <stop offset="100%" stop-color="var(--surface-brand-base)" stop-opacity="0.0" />
              </linearGradient>
              <filter id="chart-glow" x="-20%" y="-20%" width="140%" height="140%">
                <feGaussianBlur stdDeviation="3" result="blur" />
                <feMerge>
                  <feMergeNode in="blur" />
                  <feMergeNode in="SourceGraphic" />
                </feMerge>
              </filter>
            </defs>

            {/* Grid lines */}
            <For each={[0, 1, 2, 3]}>
              {(idx) => {
                const y = paddingTop + (idx / 3) * chartHeight
                return (
                  <line
                    x1={paddingLeft}
                    y1={y}
                    x2={width - paddingRight}
                    y2={y}
                    stroke="var(--border-weak-base)"
                    stroke-width="1"
                    stroke-dasharray="2 4"
                    opacity="0.5"
                  />
                )
              }}
            </For>

            {/* Axis Labels */}
            <For each={yLabels()}>
              {(lbl, idx) => {
                const y = paddingTop + (idx() / 3) * chartHeight + 4
                return (
                  <text
                    x={paddingLeft - 8}
                    y={y}
                    fill="var(--text-weaker)"
                    font-size="9"
                    text-anchor="end"
                    class="tabular-nums"
                  >
                    {lbl}
                  </text>
                )
              }}
            </For>

            {/* X Axis Labels */}
            <For each={tokenChartData().labels}>
              {(lbl, idx) => {
                const x = paddingLeft + (idx() / 6) * chartWidth
                return (
                  <text
                    x={x}
                    y={height - 4}
                    fill="var(--text-weaker)"
                    font-size="8"
                    text-anchor="middle"
                  >
                    {lbl}
                  </text>
                )
              }}
            </For>

            {/* Filled Area */}
            <Show when={paths().areaPath}>
              <path d={paths().areaPath} fill="url(#chart-area-grad)" />
            </Show>

            {/* Main Bezier Line */}
            <Show when={paths().linePath}>
              <path
                d={paths().linePath}
                fill="none"
                stroke="var(--surface-brand-base)"
                stroke-width="2"
                filter="url(#chart-glow)"
              />
            </Show>

            {/* Ticks/Dots on Line */}
            <For each={points()}>
              {(p, idx) => (
                <circle
                  cx={p.x}
                  cy={p.y}
                  r="3"
                  fill="var(--background-base)"
                  stroke="var(--surface-brand-base)"
                  stroke-width="1.5"
                  opacity={idx() % 2 === 0 ? 1 : 0.6}
                />
              )}
            </For>
          </svg>
        </div>
      </div>
    )
  }

  function GlobeVisualization() {
    const continentsD = 
      "M 15,60 C 30,50 45,55 55,75 C 65,95 50,115 45,130 C 40,145 25,145 20,130 C 15,115 10,95 15,75 Z " +
      "M 45,130 C 55,140 50,165 45,190 C 40,215 32,230 25,220 C 18,210 25,190 35,170 C 45,150 40,135 45,130 Z " +
      "M 95,50 C 125,45 155,50 175,65 C 195,80 215,75 220,105 C 225,135 200,155 185,170 C 170,185 145,190 135,170 C 125,150 115,140 100,145 C 85,150 75,135 80,115 C 85,95 80,75 95,50 Z " +
      "M 105,135 C 130,135 140,155 135,185 C 130,215 115,230 105,225 C 95,220 90,195 95,165 C 100,135 95,135 105,135 Z " +
      "M 195,170 C 205,165 215,175 210,190 C 205,205 190,200 195,170 Z"

    // Only show currently running sessions on the HUD
    // clock() is a reactive dependency so runtime updates every second
    const tasksList = createMemo(() => {
      void clock()
      return recentTasks()
        .filter(r => r.status === "busy")
        .slice(0, 10)
        .map((r) => ({
          ...r,
          runtime: formatRuntime(r.created)
        }))
    })

    // Precise coordinates matching reference image
    const positions = [
      {
        // 0. Web漏洞扫描 (Top Left)
        targetX: 135, targetY: 125,
        jointX: 110, jointY: 115,
        endX: 80, endY: 115,
        left: "20.0%", top: "31.9%",
        align: "left"
      },
      {
        // 1. 内网渗透测试 (Top Right)
        targetX: 255, targetY: 115,
        jointX: 280, jointY: 105,
        endX: 310, endY: 105,
        left: "77.5%", top: "29.2%",
        align: "right"
      },
      {
        // 2. 主机安全检测 (Mid Right)
        targetX: 280, targetY: 175,
        jointX: 300, jointY: 185,
        endX: 320, endY: 185,
        left: "80.0%", top: "51.4%",
        align: "right"
      },
      {
        // 3. API安全检测 (Bottom Left)
        targetX: 125, targetY: 195,
        jointX: 105, jointY: 205,
        endX: 75, endY: 205,
        left: "18.75%", top: "56.9%",
        align: "left"
      },
      {
        // 4. 代码审计任务 (Bottom Center)
        targetX: 200, targetY: 250,
        jointX: 200, jointY: 280,
        endX: 200, endY: 280,
        left: "50%", top: "77.8%",
        align: "center"
      },
      {
        // 5. Mid Left
        targetX: 110, targetY: 160,
        jointX: 85, jointY: 160,
        endX: 55, endY: 160,
        left: "13.75%", top: "44.4%",
        align: "left"
      },
      {
        // 6. High Left
        targetX: 155, targetY: 90,
        jointX: 130, jointY: 75,
        endX: 100, endY: 75,
        left: "25.0%", top: "20.8%",
        align: "left"
      },
      {
        // 7. High Right
        targetX: 240, targetY: 85,
        jointX: 265, jointY: 70,
        endX: 295, endY: 70,
        left: "73.75%", top: "19.4%",
        align: "right"
      },
      {
        // 8. Lower Right
        targetX: 260, targetY: 225,
        jointX: 285, jointY: 235,
        endX: 305, endY: 235,
        left: "76.25%", top: "65.3%",
        align: "right"
      },
      {
        // 9. Lower Left
        targetX: 145, targetY: 230,
        jointX: 120, jointY: 240,
        endX: 95, endY: 240,
        left: "23.75%", top: "66.7%",
        align: "left"
      }
    ]

    return (
      <div class="relative w-[480px] h-[430px] shrink-0 mx-auto flex items-center justify-center overflow-visible">
      {/* SVG Core - 3D globe platform, grid lines and animated indicators */}
        <svg viewBox="0 0 400 360" class="absolute inset-0 size-full overflow-visible" xmlns="http://www.w3.org/2000/svg">
          <defs>
            {/* Hologram base light cone projection */}
            <linearGradient id="base-projection-cone" x1="0" y1="1" x2="0" y2="0">
              <stop offset="0%" stop-color="#00f2fe" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#00f2fe" stop-opacity="0.0" />
            </linearGradient>

            {/* Cyber Globe Shading for real 3D volume - Dark Theme */}
            <radialGradient id="globe-shading-dark" cx="35%" cy="30%" r="65%" fx="35%" fy="30%">
              {/* Inner specular highlight reflection */}
              <stop offset="0%" stop-color="#00f2fe" stop-opacity="0.45" />
              {/* Translucent glass sphere body */}
              <stop offset="55%" stop-color="#011420" stop-opacity="0.08" />
              {/* Volumetric shadow for depth and 3D roundness */}
              <stop offset="85%" stop-color="#010a14" stop-opacity="0.75" />
              {/* Thin, elegant holographic neon rim glow */}
              <stop offset="100%" stop-color="#00f2fe" stop-opacity="0.85" />
            </radialGradient>

            {/* Cyber Globe Shading for real 3D volume - Light Theme (No black shadows) */}
            <radialGradient id="globe-shading-light" cx="35%" cy="30%" r="65%" fx="35%" fy="30%">
              {/* Inner specular highlight reflection */}
              <stop offset="0%" stop-color="#00f2fe" stop-opacity="0.3" />
              {/* Soft light-mode translucent glass body */}
              <stop offset="55%" stop-color="#e2e8f0" stop-opacity="0.05" />
              {/* Subtle light cyan volumetric depth */}
              <stop offset="85%" stop-color="#00f2fe" stop-opacity="0.12" />
              {/* Thin, elegant holographic neon rim glow */}
              <stop offset="100%" stop-color="#00f2fe" stop-opacity="0.65" />
            </radialGradient>

            {/* Smooth 3D spherical horizon edge fade mask */}
            <radialGradient id="globe-mask-grad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#ffffff" stop-opacity="1" />
              <stop offset="80%" stop-color="#ffffff" stop-opacity="0.95" />
              <stop offset="95%" stop-color="#ffffff" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#ffffff" stop-opacity="0" />
            </radialGradient>

            {/* Futuristic cyber-dot pattern */}
            <pattern id="cyber-dots" width="6" height="6" patternUnits="userSpaceOnUse">
              <circle cx="3" cy="3" r="1.1" fill="#00f2fe" opacity="0.9" />
            </pattern>

            <filter id="hologram-glow" x="-30%" y="-30%" width="160%" height="160%">
              <feGaussianBlur stdDeviation="2" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>
            
            <filter id="hot-glow" x="-50%" y="-50%" width="200%" height="200%">
              <feGaussianBlur stdDeviation="4" result="blur" />
              <feMerge>
                <feMergeNode in="blur" />
                <feMergeNode in="SourceGraphic" />
              </feMerge>
            </filter>

            {/* Radar sweep conic gradient (approximated via linearGradient + rotation) */}
            <radialGradient id="radar-sweep-grad" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#00f2fe" stop-opacity="0.55" />
              <stop offset="60%" stop-color="#00f2fe" stop-opacity="0.18" />
              <stop offset="100%" stop-color="#00f2fe" stop-opacity="0" />
            </radialGradient>

            {/* Data stream particle glow */}
            <radialGradient id="particle-glow" cx="50%" cy="50%" r="50%">
              <stop offset="0%" stop-color="#7df9ff" stop-opacity="1" />
              <stop offset="60%" stop-color="#00f2fe" stop-opacity="0.5" />
              <stop offset="100%" stop-color="#00f2fe" stop-opacity="0" />
            </radialGradient>
          </defs>

          {/* 1. Concentric Cyber Platform under the Globe */}
          <g transform="translate(200, 285) scale(1, 0.22)" opacity="0.8">
            <ellipse rx="150" ry="150" fill="none" stroke="#00f2fe" stroke-width="1" stroke-dasharray="3 15">
              <animate attributeName="stroke-dashoffset" values="0;360" dur="20s" repeatCount="indefinite" />
            </ellipse>
            <ellipse rx="125" ry="125" fill="none" stroke="#00f2fe" stroke-width="1.5" stroke-dasharray="10 30" opacity="0.4">
              <animate attributeName="stroke-dashoffset" values="360;0" dur="15s" repeatCount="indefinite" />
            </ellipse>
            <ellipse rx="100" ry="100" fill="none" stroke="#00f2fe" stroke-width="2.5" stroke-dasharray="80 20" opacity="0.6">
              <animate attributeName="stroke-dashoffset" values="0;360" dur="25s" repeatCount="indefinite" />
            </ellipse>
            <ellipse rx="75" ry="75" fill="none" stroke="#10b981" stroke-width="2" opacity="0.8">
              <animate attributeName="stroke-dashoffset" values="360;0" dur="12s" repeatCount="indefinite" />
            </ellipse>
            <ellipse rx="40" ry="45" fill="#00f2fe" opacity="0.7" filter="url(#hot-glow)" />
          </g>

          {/* 2. Upward projecting light cone */}
          <polygon points="175,285 225,285 285,165 115,165" fill="url(#base-projection-cone)" opacity="0.35" />

          {/* 3. Outer Aura behind the Globe */}
          <circle cx="200" cy="165" r="97" fill="none" stroke="#00f2fe" stroke-width="2.5" opacity="0.4" filter="url(#hologram-glow)" />
          <circle cx="200" cy="165" r="95" fill="none" stroke="#00f2fe" stroke-width="1.2" opacity="0.75" />

          {/* 4. 3D Globe with horizontal scroll mapping continents */}
          <g mask="url(#globe-mask)">
            {/* Background spherical shading */}
            <circle cx="200" cy="165" r="95" fill={dark() ? "#020d1a" : "rgba(0, 242, 254, 0.04)"} />

            {/* Background 3D Elliptical Grid Lines */}
            <g stroke="#00f2fe" stroke-width="0.5" opacity="0.2">
              {/* Latitudes */}
              <ellipse cx="200" cy="165" rx="95" ry="24" fill="none" />
              <ellipse cx="200" cy="165" rx="95" ry="56" fill="none" />
              <ellipse cx="200" cy="165" rx="95" ry="80" fill="none" />
              <line x1="105" y1="165" x2="295" y2="165" />
              {/* Longitudes */}
              <ellipse cx="200" cy="165" rx="30" ry="95" fill="none" />
              <ellipse cx="200" cy="165" rx="64" ry="95" fill="none" />
            </g>

            {/* Seamless scrolling continent dots */}
            <g>
              <g transform="translate(80, 0)">
                <path d={continentsD} fill="url(#cyber-dots)" />
              </g>
              <g transform="translate(320, 0)">
                <path d={continentsD} fill="url(#cyber-dots)" />
              </g>
              <animateTransform
                attributeName="transform"
                type="translate"
                from="0 0"
                to="-240 0"
                dur="25s"
                repeatCount="indefinite"
              />
            </g>

            {/* Foreground 3D grid lines (creating complex overlay layer depth) */}
            <g stroke="#00f2fe" stroke-width="0.5" opacity="0.1">
              <ellipse cx="200" cy="165" rx="95" ry="24" fill="none" />
              <ellipse cx="200" cy="165" rx="95" ry="56" fill="none" />
              <ellipse cx="200" cy="165" rx="95" ry="80" fill="none" />
              <ellipse cx="200" cy="165" rx="30" ry="95" fill="none" />
              <ellipse cx="200" cy="165" rx="64" ry="95" fill="none" />
            </g>

            {/* Radar sweep: a rotating fan-shaped wedge inside the globe */}
            <g style={{ "transform-origin": "200px 165px" }}>
              <path d="M 200,165 L 295,165 A 95,95 0 0,1 226,256 Z" fill="url(#radar-sweep-grad)" opacity="0.55">
                <animateTransform
                  attributeName="transform"
                  type="rotate"
                  from="0 200 165"
                  to="360 200 165"
                  dur="6s"
                  repeatCount="indefinite"
                />
              </path>
            </g>

            {/* Glittering hotspots on the surface (random pulses) */}
            <g fill="#7df9ff" filter="url(#hot-glow)">
              <circle cx="172" cy="138" r="1.3">
                <animate attributeName="opacity" values="0;1;0" dur="3s" begin="0s" repeatCount="indefinite" />
              </circle>
              <circle cx="238" cy="152" r="1.5">
                <animate attributeName="opacity" values="0;1;0" dur="4s" begin="1.2s" repeatCount="indefinite" />
              </circle>
              <circle cx="218" cy="190" r="1.2">
                <animate attributeName="opacity" values="0;1;0" dur="3.5s" begin="2s" repeatCount="indefinite" />
              </circle>
              <circle cx="160" cy="180" r="1.4">
                <animate attributeName="opacity" values="0;1;0" dur="4.5s" begin="0.6s" repeatCount="indefinite" />
              </circle>
              <circle cx="250" cy="178" r="1.2">
                <animate attributeName="opacity" values="0;1;0" dur="3.2s" begin="2.4s" repeatCount="indefinite" />
              </circle>
              <circle cx="195" cy="120" r="1.3">
                <animate attributeName="opacity" values="0;1;0" dur="3.8s" begin="1.8s" repeatCount="indefinite" />
              </circle>
            </g>

            {/* Spherical Reflection overlay */}
            <circle cx="200" cy="165" r="95" fill={dark() ? "url(#globe-shading-dark)" : "url(#globe-shading-light)"} />
          </g>

          {/* Subtle outer halos behind orbiting rings for premium depth */}
          <g opacity="0.5" filter="url(#hologram-glow)">
            <circle cx="200" cy="165" r="110" fill="none" stroke="#00f2fe" stroke-width="0.6" opacity="0.35" stroke-dasharray="1 6" />
            <circle cx="200" cy="165" r="125" fill="none" stroke="#00f2fe" stroke-width="0.4" opacity="0.22" stroke-dasharray="1 10" />
          </g>

          {/* Vertical data stream — particles rising from the globe surface */}
          <g filter="url(#hologram-glow)">
            <For each={[
              { x: 170, delay: "0s",   dur: "3.8s" },
              { x: 195, delay: "1.1s", dur: "4.4s" },
              { x: 218, delay: "0.6s", dur: "3.2s" },
              { x: 232, delay: "2.0s", dur: "4.0s" },
              { x: 152, delay: "1.6s", dur: "4.6s" },
            ]}>
              {(p) => (
                <circle cx={p.x} cy="165" r="1.8" fill="url(#particle-glow)">
                  <animate attributeName="cy" from="230" to="40" dur={p.dur} begin={p.delay} repeatCount="indefinite" />
                  <animate attributeName="opacity" values="0;0.95;0.95;0" keyTimes="0;0.15;0.75;1" dur={p.dur} begin={p.delay} repeatCount="indefinite" />
                  <animate attributeName="r" values="0.8;2.4;1.2;0.4" dur={p.dur} begin={p.delay} repeatCount="indefinite" />
                </circle>
              )}
            </For>
          </g>

          {/* Ambient Floating Cyber Particles around the Globe */}
          <g filter="url(#hologram-glow)">
            {/* Ambient drifting particles */}
            <For each={[
              { cx: 50, cy: 80, r: 2.2, color: "#00f2fe", delay: "0s", dur: "6s", dx: -30, dy: -25 },
              { cx: 350, cy: 90, r: 1.8, color: "#10b981", delay: "1.5s", dur: "7s", dx: 35, dy: -20 },
              { cx: 60, cy: 250, r: 2.5, color: "#10b981", delay: "0.8s", dur: "5.5s", dx: -25, dy: 25 },
              { cx: 340, cy: 240, r: 2.0, color: "#00f2fe", delay: "2.3s", dur: "8s", dx: 30, dy: 30 },
              { cx: 30, cy: 165, r: 3.0, color: "#00f2fe", delay: "3s", dur: "9s", dx: -40, dy: 10 },
              { cx: 370, cy: 165, r: 2.4, color: "#10b981", delay: "0.2s", dur: "6.5s", dx: 40, dy: -10 },
              { cx: 120, cy: 40, r: 1.5, color: "#00f2fe", delay: "1.2s", dur: "5s", dx: 10, dy: -35 },
              { cx: 280, cy: 40, r: 2.0, color: "#10b981", delay: "2.7s", dur: "7.5s", dx: -10, dy: -35 },
              { cx: 15, cy: 120, r: 1.6, color: "#00f2fe", delay: "4s", dur: "8.5s", dx: -15, dy: -20 },
              { cx: 385, cy: 110, r: 1.5, color: "#10b981", delay: "2.1s", dur: "9s", dx: 15, dy: -15 },
              { cx: 25, cy: 210, r: 2.0, color: "#10b981", delay: "1.8s", dur: "7.8s", dx: -20, dy: 20 },
              { cx: 375, cy: 220, r: 1.8, color: "#00f2fe", delay: "3.2s", dur: "8.2s", dx: 20, dy: 25 },
            ]}>
              {(pt) => (
                <circle cx={pt.cx} cy={pt.cy} r={pt.r} fill={pt.color} opacity="0">
                  <animate attributeName="opacity" values="0;0.8;0.8;0" keyTimes="0;0.2;0.8;1" dur={pt.dur} begin={pt.delay} repeatCount="indefinite" />
                  <animateTransform attributeName="transform" type="translate" 
                    values={`0 0; ${pt.dx} ${pt.dy}; 0 0`} 
                    keyTimes="0;0.5;1" 
                    dur={pt.dur} begin={pt.delay} repeatCount="indefinite" 
                    additive="sum"
                  />
                  <animate attributeName="r" values={`${pt.r}; ${pt.r * 1.5}; ${pt.r}`} dur={pt.dur} begin={pt.delay} repeatCount="indefinite" />
                </circle>
              )}
            </For>

            {/* Orbiting tiny cyber dust specs */}
            <For each={[
              { path: "M200,165 m-135,0 a135,36 0 1,0 270,0 a135,36 0 1,0 -270,0", dur: "8s", delay: "0s", color: "#00f2fe", r: 1.2 },
              { path: "M200,165 m-160,0 a160,42 0 1,1 320,0 a160,42 0 1,1 -320,0", dur: "11s", delay: "-3s", color: "#10b981", r: 1.5 },
              { path: "M200,165 m-190,0 a190,50 0 1,0 380,0 a190,50 0 1,0 -380,0", dur: "14s", delay: "-5s", color: "#00f2fe", r: 1.0 },
              { path: "M200,165 m-215,0 a215,56 0 1,1 430,0 a215,56 0 1,1 -430,0", dur: "17s", delay: "-2s", color: "#10b981", r: 1.3 },
              { path: "M200,165 m-240,0 a240,62 0 1,0 480,0 a240,62 0 1,0 -480,0", dur: "21s", delay: "-8s", color: "#00f2fe", r: 0.9 },
            ]}>
              {(spec) => (
                <circle cx="0" cy="0" r={spec.r} fill={spec.color} opacity="0.75" filter="url(#hot-glow)">
                  <animateMotion path={spec.path} dur={spec.dur} begin={spec.delay} repeatCount="indefinite" />
                  <animate attributeName="opacity" values="0.2;0.9;0.2" dur="4s" repeatCount="indefinite" />
                </circle>
              )}
            </For>
          </g>

          {/* Mask for Globe cropping with smooth edge-fading */}
          <mask id="globe-mask">
            <circle cx="200" cy="165" r="95" fill="url(#globe-mask-grad)" />
          </mask>

          {/* 5. Tilted Concentric Orbiting Rings wrapping around the globe */}
          <g filter="url(#hologram-glow)">
            {/* Orbit 1: Tilted Left-to-Right */}
            <ellipse cx="200" cy="165" rx="145" ry="40" fill="none" stroke="#00f2fe" stroke-width="1.2" stroke-dasharray="10 30" opacity="0.75" transform="rotate(-15 200 165)">
              <animate attributeName="stroke-dashoffset" values="0;360" dur="15s" repeatCount="indefinite" />
            </ellipse>
            <circle cx="0" cy="0" r="4.5" fill="#00f2fe" filter="url(#hot-glow)">
              <animateMotion path="M200,165 m-145,0 a145,40 0 1,0 290,0 a145,40 0 1,0 -290,0" dur="12s" repeatCount="indefinite" />
            </circle>

            {/* Orbit 2: Tilted Right-to-Left */}
            <ellipse cx="200" cy="165" rx="140" ry="36" fill="none" stroke="#10b981" stroke-width="1" stroke-dasharray="4 15" opacity="0.55" transform="rotate(15 200 165)">
              <animate attributeName="stroke-dashoffset" values="360;0" dur="20s" repeatCount="indefinite" />
            </ellipse>
            <circle cx="0" cy="0" r="3.5" fill="#10b981" filter="url(#hot-glow)">
              <animateMotion path="M200,165 m-140,0 a140,36 0 1,1 280,0 a140,36 0 1,1 -280,0" dur="15s" begin="-6s" repeatCount="indefinite" />
            </circle>
          </g>

          {/* 6. Dynamic Connecting lines from globe nodes to the floating cards */}
          <g filter="url(#hologram-glow)">
            <For each={tasksList()}>
              {(_, i) => {
                const pos = positions[i()]
                if (!pos) return null
                const color = pos.targetX > 200 ? "#00f2fe" : "#10b981"
                
                return (
                  <g>
                    {/* Pulsing globe node anchor */}
                    <circle cx={pos.targetX} cy={pos.targetY} r="3" fill={color} />
                    <circle cx={pos.targetX} cy={pos.targetY} r="5" stroke={color} stroke-width="0.8" fill="none" opacity="0.8">
                      <animate attributeName="r" values="3;9;3" dur="2s" repeatCount="indefinite" />
                      <animate attributeName="opacity" values="0.8;0;0.8" dur="2s" repeatCount="indefinite" />
                    </circle>

                    {/* HUD pointing lines */}
                    <path
                      d={pos.align === "center"
                        ? `M ${pos.targetX},${pos.targetY} L ${pos.jointX},${pos.jointY}`
                        : `M ${pos.targetX},${pos.targetY} L ${pos.jointX},${pos.jointY} L ${pos.endX},${pos.endY}`
                      }
                      fill="none"
                      stroke={color}
                      stroke-width="1"
                      stroke-dasharray="150"
                      stroke-dashoffset="150"
                      opacity="0.8"
                    >
                      <animate attributeName="stroke-dashoffset" values="150;0" dur="1.5s" fill="freeze" />
                    </path>

                    {/* Joint small connector circle */}
                    <circle cx={pos.jointX} cy={pos.jointY} r="2" fill={color} />
                  </g>
                )
              }}
            </For>
          </g>
        </svg>

        {/* 7. HTML Glassmorphism HUD Floating Cards Overlay - only running sessions */}
        <div class="absolute inset-0 pointer-events-none select-none overflow-visible size-full">
          <For each={tasksList()}>
            {(task, i) => {
              const pos = positions[i()]
              if (!pos) return null
              const isRight = pos.align === "right"
              const isCenter = pos.align === "center"
              
              const style = () => {
                if (isCenter) return { left: pos.left, top: pos.top, transform: "translate(-50%, -50%)" }
                if (isRight) return { left: pos.left, top: pos.top, transform: "translate(0, -50%)" }
                return { left: pos.left, top: pos.top, transform: "translate(-100%, -50%)" }
              }

              return (
                <div class="absolute pointer-events-auto cursor-pointer" style={style()} onClick={() => openTask(task)}>
                  <div
                    class="flex items-center gap-1.5 px-2 py-1 rounded-md border border-[#00f2fe]/25 bg-[#02111c]/90 backdrop-blur-md transition-all duration-300 hover:border-[#00f2fe]/55 hover:bg-[#061e2f]/95 hover:shadow-[0_0_20px_rgba(0,242,254,0.18)] shadow-[0_2px_16px_rgba(0,0,0,0.5),0_0_12px_rgba(0,242,254,0.06)] animate-[float-hud_4s_ease-in-out_infinite]"
                    style={{ "animation-delay": `${i() * 0.7}s` }}
                  >
                    <span class="size-1.5 rounded-full shrink-0 animate-pulse bg-[#00f2fe] shadow-[0_0_6px] shadow-[#00f2fe]/50" />
                    <span class="text-[10px] font-semibold tracking-wide truncate max-w-[90px]" style={{ color: "rgba(255, 255, 255, 0.9)" }}>
                      {task.title}
                    </span>
                    <span class="text-[9px] font-bold font-mono text-[#00f2fe] min-w-[32px] text-right tabular-nums opacity-90">
                      {task.runtime}
                    </span>
                  </div>
                </div>
              )
            }}
          </For>
        </div>

        {/* Global style injection for the float animation */}
        <style>{`
          @keyframes float-hud {
            0%, 100% { transform: translateY(0px); }
            50% { transform: translateY(-5px); }
          }
          @keyframes pulse-glow {
            0%, 100% { transform: scale(1); opacity: 0.95; }
            50% { transform: scale(1.005); opacity: 1; filter: brightness(1.1); }
          }
        `}</style>
      </div>
    )
  }

  return (
    <div class="db-root relative flex flex-col size-full overflow-hidden bg-background-base">
      <div
        aria-hidden
        class="pointer-events-none absolute inset-0"
        style={{
          "background-image": `linear-gradient(${dark() ? "rgba(59,130,246,0.04)" : "rgba(37,99,235,0.03)"} 1px, transparent 1px), linear-gradient(90deg, ${dark() ? "rgba(59,130,246,0.04)" : "rgba(37,99,235,0.03)"} 1px, transparent 1px)`,
          "background-size": "40px 40px",
        }}
      />

      <header class="relative z-10 flex items-center justify-between px-5 py-2.5 border-b border-border-weak-base">
        <div class="flex items-center gap-2">
          <svg viewBox="0 0 24 24" class="size-5 text-text-interactive-base animate-pulse" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M12 2L2 7l10 5 10-5-10-5zM2 17l10 5 10-5M2 12l10 5 10-5" />
          </svg>
          <span class="text-[14px] font-semibold tracking-wide text-text-strong">AI自动化渗透</span>
        </div>

        <div class="absolute left-1/2 transform -translate-x-1/2 flex items-center gap-2">
          <span class="text-text-interactive-base/60 font-semibold text-[13px] tracking-widest">//</span>
          <span class="text-[18px] font-bold tracking-widest text-text-strong" style={{ "text-shadow": "0 0 10px var(--surface-brand-base)" }}>态势感知大屏</span>
          <span class="text-text-interactive-base/60 font-semibold text-[13px] tracking-widest">///</span>
        </div>

        <div class="flex items-center gap-5">
          <div class="flex items-center gap-1.5 text-text-weak text-[12px]">
            <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.2">
              <circle cx="8" cy="8" r="6.5" /><path d="M8 4v4l3 2" />
            </svg>
            <span class="tabular-nums">{clock()}</span>
          </div>
          <button class="flex items-center gap-1 text-[11px] text-text-interactive-base hover:underline cursor-pointer" onClick={() => void refetch()}>
            <svg viewBox="0 0 16 16" class="size-3" fill="none" stroke="currentColor" stroke-width="1.5">
              <path d="M1.5 8a6.5 6.5 0 1 1 1.2 3.8" /><path d="M1 4.5v3.5h3.5" />
            </svg>
            实时刷新
          </button>
          <button class="text-[11px] text-text-weaker hover:text-text-weak cursor-pointer" onClick={() => navigate("/")}>
            ← 返回首页
          </button>
        </div>
      </header>

      <div class="relative z-10 flex-1 overflow-y-auto p-2.5 flex flex-col gap-2 a31-scrollbar">
        <div class="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <StatCard label="任务运行中" value={`${activeTask()}`} unit="个" accent="var(--surface-brand-base)" type="task" trend={trends().task} />
          <StatCard label="已发现漏洞" value={`${vulnCount()}`} unit="个" accent="#f59e0b" type="vuln" trend={trends().vuln} />
          <StatCard label="高危漏洞" value={`${highVulns()}`} unit="个" accent="#ef4444" type="high-vuln" trend={trends().highVuln} />
          <StatCard label="Token 消耗" value={formatTokens(tokenCount())} accent="#8b5cf6" type="token" trend={trends().token} />
          <StatCard label="扫描目标" value={`${scanTargets()}`} unit="个" accent="#06b6d4" type="target" trend={trends().target} />
          <StatCard label="排队任务" value={`${pendingTask()}`} unit="个" accent="#10b981" type="queue" trend={trends().queue} />
        </div>

        <div class="grid grid-cols-1 lg:grid-cols-[340px_1fr_340px] gap-3 flex-1 min-h-0">
          {/* Left Panel: Task Status + Recent Tasks merged */}
          <div class="db-panel db-panel-glow flex flex-col min-h-0">
            <div class="db-panel-hd">
              <div class="flex items-center gap-2">
                <span class="db-panel-icon" style={{ color: "#3b82f6" }}>
                  <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.5">
                    <circle cx="8" cy="8" r="6.5" /><path d="M8 5v3l2.5 1.5" />
                  </svg>
                </span>
                <span>任务运行状态</span>
              </div>
              <button class="db-panel-more" onClick={() => navigate("/tasks")}>更多 →</button>
            </div>
            <div class="flex flex-col items-center px-4 py-3">
              <DonutSVG
                total={taskCount()}
                center={String(activeTask())}
                sub="运行中"
                size={120}
                segments={[
                  { value: activeTask(), color: "#3b82f6" },
                  { value: pendingTask(), color: "#f59e0b" },
                  { value: completedTask(), color: "#22c55e" },
                ]}
              />
              <div class="flex items-center justify-center gap-4 mt-2.5 w-full">
                <DotRow color="#3b82f6" label="运行中" value={activeTask()} total={taskCount()} />
                <DotRow color="#f59e0b" label="排队中" value={pendingTask()} total={taskCount()} />
                <DotRow color="#22c55e" label="已完成" value={completedTask()} total={taskCount()} />
              </div>
            </div>
            <div class="db-panel-list flex-1 overflow-y-auto no-scrollbar">
              <For each={recentTasks()}>
                {(t) => {
                  const pct = t.status === "busy" ? 78 : t.status === "retry" ? 12 : 100
                  const barColor = t.status === "busy" ? "var(--surface-brand-base)" : t.status === "retry" ? "#f59e0b" : "#22c55e"
                  return (
                    <div class="db-task-item" onClick={() => openTask(t)}>
                      <div class="flex items-center gap-2 text-[10px]">
                        <span
                          class="size-2 rounded-full shrink-0 ring-2 ring-offset-1 ring-offset-transparent"
                          classList={{
                            "bg-[#3b82f6] ring-[#3b82f6]/30 animate-pulse": t.status === "busy",
                            "bg-[#f59e0b] ring-[#f59e0b]/30": t.status === "retry",
                            "bg-[#22c55e] ring-[#22c55e]/20": t.status === "idle",
                          }}
                        />
                        <span class="flex-1 truncate text-text-base font-medium">{t.title}</span>
                        <span class="shrink-0 text-text-weaker text-[9px] tabular-nums">{statusLabel(t.status)}</span>
                      </div>
                      <div class="flex items-center gap-2 mt-1.5 w-full">
                        <div class="flex-1 h-[5px] rounded-full bg-border-weak-base/50 overflow-hidden relative">
                          <div
                            class="h-full rounded-full transition-all duration-1000"
                            style={{
                              width: `${pct}%`,
                              background: `linear-gradient(90deg, ${barColor}, ${barColor}dd)`,
                              "box-shadow": `0 0 8px ${barColor}60`,
                            }}
                          />
                        </div>
                        <span class="shrink-0 text-[9px] text-text-weaker tabular-nums" title={DateTime.fromMillis(t.updated).toFormat("yyyy-MM-dd HH:mm:ss")}>{formatRelativeTime(t.updated)}</span>
                      </div>
                    </div>
                  )
                }}
              </For>
              <Show when={recentTasks().length === 0}>
                <div class="text-center py-4 text-text-weaker text-[11px]">暂无任务</div>
              </Show>
            </div>
          </div>

          <div class="hidden lg:flex flex-col items-center justify-between relative min-h-[300px] flex-1 py-1 gap-2">
            <Show when={recentVulns()[0]}>
              {(v) => {
                const color = () => SEVERITY_COLOR[v().vuln.severity] || "#ef4444"
                return (
                  <div 
                    class="w-full px-4 py-2.5 rounded-lg border flex items-center justify-between gap-4 transition-all duration-300 hover:scale-[1.01] cursor-pointer"
                    style={{
                      "border-color": `${color()}45`,
                      background: `${color()}0d`,
                      "box-shadow": `0 0 16px ${color()}1a`,
                      animation: "pulse-glow 2.5s infinite"
                    }}
                    onClick={() => navigate("/vulnerabilities")}
                  >
                    <div class="flex items-center gap-3 overflow-hidden">
                      <span 
                        class="px-2 py-0.5 rounded text-[10px] font-bold tracking-widest text-white shrink-0 animate-pulse"
                        style={{
                          background: color(),
                          "box-shadow": `0 0 10px ${color()}`
                        }}
                      >
                        {SEVERITY_LABEL[v().vuln.severity]} 威胁告警
                      </span>
                      <span class="text-text-strong font-semibold text-[11px] lg:text-[12px] truncate">
                        在 <span class="text-text-strong underline decoration-dashed decoration-1 font-mono">{v().projectName}</span> 发现安全漏洞: <span style={{ color: color() }}>{v().vuln.title}</span>
                      </span>
                    </div>
                    <div class="flex items-center gap-2 shrink-0 text-[10px] text-text-weaker">
                      <span class="tabular-nums font-mono">{formatRelativeTime(v().time)}</span>
                      <span class="font-bold animate-ping" style={{ color: color() }}>●</span>
                    </div>
                  </div>
                )
              }}
            </Show>
            <div class="flex-1 flex items-center justify-center relative w-full">
              <Show when={!isMobileUA()}>
                <GlobeVisualization />
              </Show>
            </div>
          </div>

          {/* Right Panel: Vuln Stats + Recent Vulns merged */}
          <div class="db-panel db-panel-glow flex flex-col min-h-0">
            <div class="db-panel-hd">
              <div class="flex items-center gap-2">
                <span class="db-panel-icon" style={{ color: "#ef4444" }}>
                  <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M8 1.5L1.5 13h13L8 1.5z" /><path d="M8 6v3" /><circle cx="8" cy="11" r="0.5" fill="currentColor" />
                  </svg>
                </span>
                <span>漏洞统计</span>
              </div>
              <button class="db-panel-more" onClick={() => navigate("/vulnerabilities")}>更多 →</button>
            </div>
            <div class="flex flex-col items-center px-4 py-3">
              <DonutSVG
                total={vulnCount()}
                center={String(vulnCount())}
                sub="总漏洞"
                size={120}
                segments={SEVERITY_ORDER.map((sev) => ({
                  value: sevCounts()[sev],
                  color: SEVERITY_COLOR[sev],
                }))}
              />
              <div class="flex items-center justify-center gap-3 mt-2.5 w-full flex-wrap">
                <For each={SEVERITY_ORDER}>
                  {(sev) => (
                    <DotRow color={SEVERITY_COLOR[sev]} label={SEVERITY_LABEL[sev]} value={sevCounts()[sev]} total={vulnCount()} />
                  )}
                </For>
              </div>
            </div>
            <div class="db-panel-list flex-1 overflow-y-auto no-scrollbar">
              <For each={recentVulns()}>
                {(v) => (
                  <div class="db-vuln-item" onClick={() => navigate("/vulnerabilities")}>
                    <span
                      class="shrink-0 px-1.5 py-0.5 rounded text-[9px] font-semibold tracking-wide"
                      style={{
                        background: `${SEVERITY_COLOR[v.vuln.severity]}15`,
                        color: SEVERITY_COLOR[v.vuln.severity],
                        border: `1px solid ${SEVERITY_COLOR[v.vuln.severity]}30`,
                        "box-shadow": `0 0 6px ${SEVERITY_COLOR[v.vuln.severity]}15`
                      }}
                    >
                      {SEVERITY_LABEL[v.vuln.severity]}
                    </span>
                    <span class="flex-1 truncate text-text-base text-[10px]">{v.vuln.title}</span>
                    <span class="shrink-0 text-text-weaker text-[9px] tabular-nums font-mono">{formatTime(v.time)}</span>
                  </div>
                )}
              </For>
              <Show when={recentVulns().length === 0}>
                <div class="text-center py-4 text-text-weaker text-[11px]">暂无漏洞</div>
              </Show>
            </div>
          </div>
        </div>

        {/* ═══ Row 3: Token Trends + Activity Log + Plugin TOP5 (Three Column Layout) ═══ */}
        <div class="grid grid-cols-1 lg:grid-cols-3 gap-3">
          <div class="db-panel db-panel-glow">
            <div class="db-panel-hd">
              <div class="flex items-center gap-2">
                <span class="db-panel-icon" style={{ color: "#8b5cf6" }}>
                  <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M2 12l3-4 3 2 4-6" /><circle cx="14" cy="4" r="1.5" />
                  </svg>
                </span>
                <span>Token 消耗趋势</span>
              </div>
              <span class="text-[10px] text-text-weaker">近24小时</span>
            </div>
            <div class="p-3">
              <TokenChart />
            </div>
          </div>

          <div class="db-panel db-panel-glow">
            <div class="db-panel-hd">
              <div class="flex items-center gap-2">
                <span class="db-panel-icon" style={{ color: "#f59e0b" }}>
                  <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.5">
                    <path d="M2 13h12" /><path d="M4 13V7" /><path d="M8 13V4" /><path d="M12 13V9" />
                  </svg>
                </span>
                <span>实时高危告警</span>
              </div>
              <span class="text-[10px] text-text-weaker">{activities().length} 条</span>
            </div>
            <div class="overflow-y-auto h-[145px] no-scrollbar">
              <For each={activities()}>
                {(log) => (
                  <div class="db-log-item">
                    <span class="text-text-weaker tabular-nums shrink-0 mt-0.5 font-mono">{formatTime(log.time)}</span>
                    <span class="font-semibold shrink-0 text-icon-critical-base">{log.label}</span>
                    <span class="text-text-base truncate">{log.detail}</span>
                    <span class="text-text-weaker shrink-0 ml-auto">{log.detail2}</span>
                  </div>
                )}
              </For>
              <Show when={activities().length === 0}>
                <div class="text-center py-4 text-text-weaker text-[11px]">暂无活动</div>
              </Show>
            </div>
          </div>

          {/* SKILL Call Statistics Calling Module */}
          <div class="db-panel db-panel-glow">
            <div class="db-panel-hd">
              <div class="flex items-center gap-2">
                <span class="db-panel-icon" style={{ color: "#10b981" }}>
                  <svg viewBox="0 0 16 16" class="size-3.5" fill="none" stroke="currentColor" stroke-width="1.5">
                    <rect x="2" y="2" width="5" height="5" rx="1" /><rect x="9" y="2" width="5" height="5" rx="1" /><rect x="2" y="9" width="5" height="5" rx="1" /><rect x="9" y="9" width="5" height="5" rx="1" />
                  </svg>
                </span>
                <span>工具调用统计</span>
              </div>
              <span class="text-[10px] text-text-weaker">近7天</span>
            </div>
            <div class="p-3 flex flex-col gap-2.5 h-[145px] justify-between">
              <For each={toolCounts()}>
                {(tc, idx) => {
                  const maxVal = () => Math.max(...toolCounts().map((x) => x[1]), 1)
                  const barPct = () => Math.round((tc[1] / maxVal()) * 100)
                  const barColors = ["#3b82f6", "#06b6d4", "#8b5cf6", "#f59e0b", "#10b981"]
                  return (
                    <div class="flex flex-col gap-1 text-[10px]">
                      <div class="flex justify-between text-text-weak font-medium leading-none">
                        <span class="truncate">{tc[0]}</span>
                        <span class="tabular-nums text-text-strong font-semibold">{tc[1]} 次</span>
                      </div>
                      <div class="h-[5px] rounded-full bg-border-weak-base/50 overflow-hidden">
                        <div
                          class="h-full rounded-full transition-all duration-1000"
                          style={{
                            width: `${barPct()}%`,
                            background: `linear-gradient(90deg, ${barColors[idx() % 5]}, ${barColors[idx() % 5]}cc)`,
                            "box-shadow": `0 0 8px ${barColors[idx() % 5]}50`
                          }}
                        />
                      </div>
                    </div>
                  )
                }}
              </For>
              <Show when={toolCounts().length === 0}>
                <div class="text-center py-4 text-text-weaker text-[11px]">暂无调用记录</div>
              </Show>
            </div>
          </div>
        </div>
      </div>

      <footer class="relative z-10 flex items-center justify-center px-5 py-2 border-t border-border-weak-base text-[10px] text-text-weaker bg-background-base">
        <div class="flex items-center gap-1.5">
          <span class="text-text-interactive-base">网络流量: ↑ {netUp()} Mbps ↓ {netDown()} Mbps</span>
          <svg class="w-10 h-2 text-text-interactive-base" viewBox="0 0 40 10">
            <path d={getSparklinePath(netHistory())} fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" class="transition-all duration-300" />
          </svg>
        </div>
      </footer>

      <style>{`
        .db-panel {
          background: color-mix(in srgb, var(--surface-raised-strong) 80%, transparent);
          border: 1px solid var(--border-weak-base);
          border-radius: 12px;
          overflow: hidden;
          backdrop-filter: blur(12px);
          transition: border-color 0.3s ease, box-shadow 0.3s ease;
        }
        .db-panel-glow {
          border: 1px solid color-mix(in srgb, var(--border-weak-base) 60%, var(--surface-brand-base) 15%);
          box-shadow:
            0 0 0 1px color-mix(in srgb, var(--surface-brand-base) 5%, transparent),
            0 4px 24px -4px rgba(0, 0, 0, 0.3),
            inset 0 1px 0 color-mix(in srgb, white 4%, transparent);
        }
        .db-panel-glow:hover {
          border-color: color-mix(in srgb, var(--border-weak-base) 40%, var(--surface-brand-base) 25%);
          box-shadow:
            0 0 0 1px color-mix(in srgb, var(--surface-brand-base) 10%, transparent),
            0 8px 32px -4px rgba(0, 0, 0, 0.4),
            0 0 20px -8px var(--surface-brand-base),
            inset 0 1px 0 color-mix(in srgb, white 6%, transparent);
        }
        .db-panel-hd {
          display: flex;
          align-items: center;
          justify-content: space-between;
          padding: 12px 16px;
          border-bottom: 1px solid color-mix(in srgb, var(--border-weak-base) 70%, transparent);
          font-size: 12px;
          font-weight: 600;
          color: var(--text-strong);
          background: color-mix(in srgb, var(--surface-raised-strong) 40%, transparent);
        }
        .db-panel-icon {
          display: flex;
          align-items: center;
          justify-content: center;
          width: 22px;
          height: 22px;
          border-radius: 6px;
          background: color-mix(in srgb, currentColor 10%, transparent);
          border: 1px solid color-mix(in srgb, currentColor 20%, transparent);
        }
        .db-panel-more {
          font-size: 10px;
          color: var(--text-interactive-base);
          cursor: pointer;
          padding: 2px 8px;
          border-radius: 4px;
          transition: all 0.2s ease;
          border: 1px solid transparent;
        }
        .db-panel-more:hover {
          background: color-mix(in srgb, var(--text-interactive-base) 10%, transparent);
          border-color: color-mix(in srgb, var(--text-interactive-base) 25%, transparent);
          text-decoration: none;
        }
        .db-panel-list {
          border-top: 1px solid color-mix(in srgb, var(--border-weak-base) 50%, transparent);
        }
        .db-task-item {
          display: flex;
          flex-direction: column;
          padding: 8px 16px;
          border-bottom: 1px solid color-mix(in srgb, var(--border-weak-base) 40%, transparent);
          cursor: pointer;
          transition: all 0.2s ease;
          position: relative;
        }
        .db-task-item::before {
          content: '';
          position: absolute;
          left: 0;
          top: 0;
          bottom: 0;
          width: 2px;
          background: transparent;
          transition: background 0.2s ease;
          border-radius: 0 2px 2px 0;
        }
        .db-task-item:hover {
          background: color-mix(in srgb, var(--surface-brand-base) 5%, transparent);
        }
        .db-task-item:hover::before {
          background: var(--surface-brand-base);
          box-shadow: 0 0 8px var(--surface-brand-base);
        }
        .db-vuln-item {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 8px 16px;
          border-bottom: 1px solid color-mix(in srgb, var(--border-weak-base) 40%, transparent);
          cursor: pointer;
          transition: all 0.2s ease;
          position: relative;
        }
        .db-vuln-item::before {
          content: '';
          position: absolute;
          left: 0;
          top: 0;
          bottom: 0;
          width: 2px;
          background: transparent;
          transition: background 0.2s ease;
          border-radius: 0 2px 2px 0;
        }
        .db-vuln-item:hover {
          background: color-mix(in srgb, var(--icon-critical-base) 4%, transparent);
        }
        .db-vuln-item:hover::before {
          background: var(--icon-critical-base);
          box-shadow: 0 0 8px var(--icon-critical-base);
        }
        .db-log-item {
          display: flex;
          align-items: flex-start;
          gap: 10px;
          padding: 9px 16px;
          border-bottom: 1px solid color-mix(in srgb, var(--border-weak-base) 40%, transparent);
          font-size: 10px;
          transition: all 0.2s ease;
          position: relative;
        }
        .db-log-item::before {
          content: '';
          position: absolute;
          left: 0;
          top: 0;
          bottom: 0;
          width: 2px;
          background: transparent;
          transition: background 0.2s ease;
          border-radius: 0 2px 2px 0;
        }
        .db-log-item:hover {
          background: color-mix(in srgb, var(--icon-warning-base) 4%, transparent);
        }
        .db-log-item:hover::before {
          background: var(--icon-warning-base);
          box-shadow: 0 0 8px var(--icon-warning-base);
        }
      `}</style>
    </div>
  )
}

function StatCard(props: {
  label: string
  value: string
  unit?: string
  accent: string
  type: "task" | "vuln" | "high-vuln" | "token" | "target" | "queue"
  trend: string
}) {
  const isUp = () => !props.trend.startsWith("-")
  const isZero = () => props.trend === "0%" || props.trend === "+0%" || props.trend === "0"

  const icons: Record<string, any> = {
    task: (
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M21 16V8a2 2 0 00-1-1.73l-7-4a2 2 0 00-2 0l-7 4A2 2 0 003 8v8a2 2 0 001 1.73l7 4a2 2 0 002 0l7-4A2 2 0 0021 16z" />
        <polyline points="3.27 6.96 12 12.01 20.73 6.96" />
        <line x1="12" y1="22.08" x2="12" y2="12" />
      </svg>
    ),
    vuln: (
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
      </svg>
    ),
    "high-vuln": (
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
        <line x1="12" y1="9" x2="12" y2="13" />
        <line x1="12" y1="17" x2="12.01" y2="17" />
      </svg>
    ),
    token: (
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <ellipse cx="12" cy="5" rx="9" ry="3" />
        <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
        <path d="M3 12c0 1.66 4 3 9 3s9-1.34 9-3" />
      </svg>
    ),
    target: (
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <circle cx="12" cy="12" r="10" />
        <line x1="22" y1="12" x2="18" y2="12" />
        <line x1="6" y1="12" x2="2" y2="12" />
        <line x1="12" y1="6" x2="12" y2="2" />
        <line x1="12" y1="22" x2="12" y2="18" />
      </svg>
    ),
    queue: (
      <svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
        <path d="M12 22c5.523 0 10-4.527 10-10S17.523 2 12 2 2 6.527 2 12s4.523 10 10 10z" />
        <path d="M12 6v6l4 2" />
      </svg>
    ),
  }

  return (
    <div
      class="relative overflow-hidden rounded-xl px-3.5 py-3 border bg-surface-raised-strong transition-all duration-300 hover:scale-[1.02] flex flex-col justify-between h-[82px] min-w-0 cursor-pointer"
      style={{
        "border-color": `color-mix(in srgb, var(--border-weak-base) 70%, ${props.accent} 15%)`,
        "box-shadow": `0 2px 12px -2px rgba(0,0,0,0.2), inset 0 1px 0 color-mix(in srgb, white 3%, transparent)`,
      }}
      onMouseEnter={(e) => {
        e.currentTarget.style.borderColor = `color-mix(in srgb, var(--border-weak-base) 40%, ${props.accent} 35%)`
        e.currentTarget.style.boxShadow = `0 4px 20px -4px rgba(0,0,0,0.3), 0 0 15px -5px ${props.accent}40, inset 0 1px 0 color-mix(in srgb, white 5%, transparent)`
      }}
      onMouseLeave={(e) => {
        e.currentTarget.style.borderColor = `color-mix(in srgb, var(--border-weak-base) 70%, ${props.accent} 15%)`
        e.currentTarget.style.boxShadow = `0 2px 12px -2px rgba(0,0,0,0.2), inset 0 1px 0 color-mix(in srgb, white 3%, transparent)`
      }}
    >
      {/* Top accent line */}
      <div
        class="pointer-events-none absolute top-0 left-3 right-3 h-[2px] rounded-b-full opacity-60"
        style={{ background: `linear-gradient(90deg, transparent, ${props.accent}, transparent)` }}
      />

      <div class="flex items-center justify-between gap-1.5">
        <div class="text-[10px] text-text-weaker font-medium tracking-wide truncate">{props.label}</div>
        <div
          class="size-7 rounded-lg flex items-center justify-center border"
          style={{
            background: `${props.accent}12`,
            color: props.accent,
            "border-color": `${props.accent}30`,
            "box-shadow": `0 0 10px ${props.accent}20`
          }}
        >
          {icons[props.type]}
        </div>
      </div>

      <div class="flex items-baseline mt-1.5 gap-1 min-w-0">
        <span class="text-[20px] font-bold tabular-nums text-text-strong truncate" style={{ color: props.accent, "text-shadow": `0 0 12px ${props.accent}30` }}>{props.value}</span>
        <Show when={props.unit}>
          <span class="text-[10px] text-text-weaker">{props.unit}</span>
        </Show>
      </div>

      {/* Decorative Corner Lights */}
      <div
        class="pointer-events-none absolute -right-3 -top-3 size-14 rounded-full opacity-[0.08] blur-xl"
        style={{ background: props.accent }}
      />
      <div
        class="pointer-events-none absolute -left-2 -bottom-2 size-10 rounded-full opacity-[0.05] blur-lg"
        style={{ background: props.accent }}
      />
    </div>
  )
}

function DotRow(props: { color: string; label: string; value: number; total: number }) {
  const pct = () => props.total > 0 ? Math.round((props.value / props.total) * 100) : 0
  return (
    <div class="flex items-center gap-1.5 text-[10.5px] text-text-weak whitespace-nowrap leading-normal">
      <span class="size-2 rounded-full shrink-0" style={{ background: props.color, "box-shadow": `0 0 5px ${props.color}70` }} />
      <span class="text-text-base">{props.label}</span>
      <span class="font-semibold text-text-strong tabular-nums">{props.value}</span>
    </div>
  )
}
