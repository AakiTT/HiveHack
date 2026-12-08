import { Component, For, Show, createEffect, createMemo, createResource, createSignal, onMount, onCleanup } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Icon } from "@hivehack-io/ui/icon"
import { Spinner } from "@hivehack-io/ui/spinner"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { Persist, persisted } from "@/utils/persist"
import { DateTime } from "luxon"

type TokenInfo = {
  input?: number
  output?: number
  reasoning?: number
  cache?: { read?: number; write?: number }
}

type ProjectTokenData = {
  projectName: string
  directory: string
  totalTokens: number
  inputTokens?: number
  outputTokens?: number
  sessions: Array<{
    id: string
    title: string
    tokens: number
    input?: number
    output?: number
    time: number
  }>
}

type DailyTokenData = {
  date: string
  tokens: number
}

type CachedTokenData = {
  projects: ProjectTokenData[]
  daily: DailyTokenData[]
  hourly: DailyTokenData[]
  models: Array<{ label: string; value: number }>
  total: number
  totalInput?: number
  totalOutput?: number
  todayInput?: number
  todayOutput?: number
  cachedAt: number
}

function sumTokens(t: TokenInfo | undefined): number {
  if (!t) return 0
  return (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0) + (t.cache?.read ?? 0) + (t.cache?.write ?? 0)
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(2)}M`
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}K`
  return String(n)
}

function SkeletonBlock(props: { class?: string }) {
  return <div class={`rounded-lg animate-pulse bg-surface-raised-stronger ${props.class ?? ""}`} />
}

function TrendChart(props: { data: DailyTokenData[]; height?: number }) {
  const h = props.height ?? 120
  const w = 600
  const padding = { top: 10, right: 10, bottom: 24, left: 50 }

  const chartW = w - padding.left - padding.right
  const chartH = h - padding.top - padding.bottom

  // Zoom / Slice State (default to showing all points)
  const [visibleCount, setVisibleCount] = createSignal(props.data.length)

  // Sync visibleCount when incoming data length changes
  createEffect(() => {
    setVisibleCount(props.data.length)
  })

  // Sliced data based on zoom level (take latest N items)
  const slicedData = createMemo(() => {
    const count = Math.min(Math.max(3, visibleCount()), props.data.length)
    return props.data.slice(-count)
  })

  const maxVal = createMemo(() => Math.max(...slicedData().map((d) => d.tokens), 1))

  const points = createMemo(() =>
    slicedData().map((d, i) => {
      const x = padding.left + (i / Math.max(slicedData().length - 1, 1)) * chartW
      const y = padding.top + chartH - (d.tokens / maxVal()) * chartH
      return { x, y, ...d }
    }),
  )

  const linePath = createMemo(() => {
    const pts = points()
    if (pts.length === 0) return ""
    return pts.map((p, i) => `${i === 0 ? "M" : "L"} ${p.x} ${p.y}`).join(" ")
  })

  const areaPath = createMemo(() => {
    const pts = points()
    if (pts.length === 0) return ""
    const bottom = padding.top + chartH
    return `${linePath()} L ${pts[pts.length - 1].x} ${bottom} L ${pts[0].x} ${bottom} Z`
  })

  let containerRef: HTMLDivElement | undefined

  onMount(() => {
    if (!containerRef) return

    const handleWheel = (e: WheelEvent) => {
      e.preventDefault() // Block page scroll
      const delta = e.deltaY
      const current = visibleCount()
      const total = props.data.length

      if (delta < 0) {
        // Zoom in (fewer days/hours)
        setVisibleCount(Math.max(3, current - 1))
      } else if (delta > 0) {
        // Zoom out (more days/hours)
        setVisibleCount(Math.min(total, current + 1))
      }
    }

    containerRef.addEventListener("wheel", handleWheel, { passive: false })
    onCleanup(() => {
      containerRef?.removeEventListener("wheel", handleWheel)
    })
  })

  const isZoomed = createMemo(() => visibleCount() < props.data.length)
  const timeUnit = () => props.data[0]?.date.includes(":") ? "小时" : "天"

  return (
    <div ref={containerRef} class="relative group select-none">
      {/* Dynamic zoom controller badge & buttons */}
      <div class="absolute right-2 top-2 z-10 flex items-center gap-1.5 opacity-0 group-hover:opacity-100 transition-opacity duration-200">
        <button
          type="button"
          class="size-5 flex items-center justify-center rounded-md bg-surface-raised-stronger border border-border-weak-base text-text-weak hover:text-text-strong hover:bg-surface-base-hover cursor-pointer text-[12px] font-bold"
          onClick={() => setVisibleCount(Math.max(3, visibleCount() - 1))}
          title="放大 (减少显示项)"
        >
          +
        </button>
        <button
          type="button"
          class="size-5 flex items-center justify-center rounded-md bg-surface-raised-stronger border border-border-weak-base text-text-weak hover:text-text-strong hover:bg-surface-base-hover cursor-pointer text-[12px] font-bold"
          onClick={() => setVisibleCount(Math.min(props.data.length, visibleCount() + 1))}
          title="缩小 (增加显示项)"
        >
          -
        </button>
        <Show when={isZoomed()}>
          <button
            type="button"
            class="p-0.5 rounded-md bg-surface-raised-stronger border border-border-weak-base text-text-weak hover:text-text-strong hover:bg-surface-base-hover cursor-pointer"
            onClick={() => setVisibleCount(props.data.length)}
            title="恢复默认"
          >
            <Icon name="close-small" class="size-3" />
          </button>
        </Show>
      </div>

      <svg viewBox={`0 0 ${w} ${h}`} class="w-full" style={{ height: `${h}px` }}>
        <defs>
          <linearGradient id="token-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--surface-brand-base)" stop-opacity="0.3" />
            <stop offset="100%" stop-color="var(--surface-brand-base)" stop-opacity="0.02" />
          </linearGradient>
        </defs>
        {/* Grid lines */}
        <For each={[0, 0.25, 0.5, 0.75, 1]}>
          {(ratio) => {
            const y = padding.top + chartH * (1 - ratio)
            return (
              <>
                <line
                  x1={padding.left}
                  y1={y}
                  x2={padding.left + chartW}
                  y2={y}
                  stroke="var(--border-weak-base)"
                  stroke-width="0.5"
                  stroke-dasharray="3,3"
                />
                <text
                  x={padding.left - 6}
                  y={y + 3}
                  text-anchor="end"
                  fill="var(--text-weaker)"
                  font-size="9"
                >
                  {formatTokens(maxVal() * ratio)}
                </text>
              </>
            )
          }}
        </For>
        {/* Area fill */}
        <Show when={points().length > 1}>
          <path d={areaPath()} fill="url(#token-gradient)" />
          <path d={linePath()} fill="none" stroke="var(--surface-brand-base)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
        </Show>
        {/* Data points */}
        <For each={points()}>
          {(p) => (
            <circle cx={p.x} cy={p.y} r="3" fill="var(--surface-brand-base)" stroke="var(--background-base)" stroke-width="1.5" class="transition-all duration-150 hover:r-[5px] cursor-pointer">
              <title>{p.date}: {formatTokens(p.tokens)}</title>
            </circle>
          )}
        </For>
        {/* X-axis labels */}
        <For each={points()}>
          {(p, i) => (
            <Show when={i() % Math.max(1, Math.floor(slicedData().length / 8)) === 0 || i() === slicedData().length - 1}>
              <text
                x={p.x}
                y={h - 4}
                text-anchor="middle"
                fill="var(--text-weaker)"
                font-size="9"
              >
                {p.date.length <= 5 ? p.date : p.date.slice(5)}
              </text>
            </Show>
          )}
        </For>
      </svg>
    </div>
  )
}

function BarChart(props: { data: Array<{ label: string; value: number }>; height?: number }) {
  const h = props.height ?? 160
  const maxVal = createMemo(() => Math.max(...props.data.map((d) => d.value), 1))

  return (
    <div class="flex flex-col gap-2" style={{ "max-height": `${h}px`, "overflow-y": "auto" }}>
      <For each={props.data.slice(0, 10)}>
        {(item) => {
          const pct = () => (item.value / maxVal()) * 100
          return (
            <div class="flex items-center gap-2">
              <span class="text-11-regular text-text-weak w-28 truncate shrink-0" title={item.label}>
                {item.label}
              </span>
              <div class="flex-1 h-4 rounded bg-surface-raised-stronger overflow-hidden">
                <div
                  class="h-full rounded bg-surface-brand-base/60 transition-all duration-500"
                  style={{ width: `${pct()}%` }}
                />
              </div>
              <span class="text-11-medium text-text-base w-14 text-right tabular-nums shrink-0">
                {formatTokens(item.value)}
              </span>
            </div>
          )
        }}
      </For>
    </div>
  )
}

export const SettingsTokens: Component = () => {
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()

  const [cache, setCache] = persisted(
    Persist.global("token-stats.v1", []),
    createStore<CachedTokenData>({
      projects: [],
      daily: [],
      hourly: [],
      models: [],
      total: 0,
      totalInput: 0,
      totalOutput: 0,
      todayInput: 0,
      todayOutput: 0,
      cachedAt: 0,
    }),
  )

  const [tokenData] = createResource(
    () => globalSync.data.project,
    async (projects) => {
      if (!projects?.length) return { projects: [] as ProjectTokenData[], daily: [] as DailyTokenData[], hourly: [] as DailyTokenData[], models: [] as Array<{ label: string; value: number }>, total: 0, totalInput: 0, totalOutput: 0, todayInput: 0, todayOutput: 0 }

      const dailyMap = new Map<string, number>()
      const hourlyMap = new Map<string, number>()
      const modelMap = new Map<string, number>()
      const projectResults: ProjectTokenData[] = []
      let grandTotal = 0
      let totalInput = 0
      let totalOutput = 0
      let todayInput = 0
      let todayOutput = 0
      const todayStr = DateTime.now().toFormat("yyyy-MM-dd")

      for (const p of projects) {
        if (!p.worktree || p.id === "global") continue
        const projectName = p.name || p.worktree.split(/[\\/]/).filter(Boolean).pop() || p.worktree

        try {
          const sessionsRes = await globalSDK.client.session.list({ directory: p.worktree }).catch(() => null)
          const sessions = ((sessionsRes?.data ?? []) as Array<{
            id: string
            title?: string
            parentID?: string
            time?: { created: number; updated: number }
          }>).filter((s) => !s.parentID)

          const sessionTokens: ProjectTokenData["sessions"] = []
          let projectTotal = 0
          let projectInput = 0
          let projectOutput = 0

          for (const s of sessions.slice(0, 20)) {
            try {
              const msgsRes = await globalSDK.client.session.messages({ sessionID: s.id, directory: p.worktree }).catch(() => null)
              const msgs = (msgsRes?.data ?? []) as Array<{
                info: { role: string; modelID?: string; tokens?: TokenInfo; time?: { created?: number } }
              }>
              let sTokens = 0
              let sInput = 0
              let sOutput = 0
              let latestMsgTime = 0
              for (const m of msgs) {
                if (m.info.role !== "assistant") continue
                const t = sumTokens(m.info.tokens)
                if (t <= 0) continue
                sTokens += t

                const tInput = (m.info.tokens?.input ?? 0) + (m.info.tokens?.cache?.read ?? 0) + (m.info.tokens?.cache?.write ?? 0)
                const tOutput = (m.info.tokens?.output ?? 0) + (m.info.tokens?.reasoning ?? 0)
                sInput += tInput
                sOutput += tOutput

                // Track per-model usage
                if (m.info.modelID) {
                  modelMap.set(m.info.modelID, (modelMap.get(m.info.modelID) ?? 0) + t)
                }
                // Aggregate daily/hourly by MESSAGE time, not session time.
                // Session.time.updated is not refreshed when messages are added,
                // so old sessions with new messages would otherwise fall outside
                // the 14-day window.
                const msgMs = m.info.time?.created
                if (msgMs && msgMs > 0) {
                  if (msgMs > latestMsgTime) latestMsgTime = msgMs
                  const dt = DateTime.fromMillis(msgMs)
                  const day = dt.toFormat("yyyy-MM-dd")
                  dailyMap.set(day, (dailyMap.get(day) ?? 0) + t)
                  if (day === todayStr) {
                    const hour = dt.toFormat("HH")
                    hourlyMap.set(hour, (hourlyMap.get(hour) ?? 0) + t)
                    todayInput += tInput
                    todayOutput += tOutput
                  }
                }
              }
              if (sTokens > 0) {
                sessionTokens.push({
                  id: s.id,
                  title: s.title || s.id,
                  tokens: sTokens,
                  input: sInput,
                  output: sOutput,
                  time: latestMsgTime || s.time?.updated || s.time?.created || 0,
                })
                projectTotal += sTokens
                projectInput += sInput
                projectOutput += sOutput
              }
            } catch {
              // skip failed session
            }
          }

          if (projectTotal > 0) {
            projectResults.push({
              projectName,
              directory: p.worktree,
              totalTokens: projectTotal,
              inputTokens: projectInput,
              outputTokens: projectOutput,
              sessions: sessionTokens.sort((a, b) => b.tokens - a.tokens),
            })
            grandTotal += projectTotal
            totalInput += projectInput
            totalOutput += projectOutput
          }
        } catch {
          // skip failed project
        }
      }

      const daily: DailyTokenData[] = []
      const now = DateTime.now()
      for (let i = 13; i >= 0; i--) {
        const day = now.minus({ days: i }).toFormat("yyyy-MM-dd")
        daily.push({ date: day, tokens: dailyMap.get(day) ?? 0 })
      }

      // Hourly data for today (0-23)
      const hourly: DailyTokenData[] = []
      for (let h = 0; h <= now.hour; h++) {
        const hStr = String(h).padStart(2, "0")
        hourly.push({ date: `${hStr}:00`, tokens: hourlyMap.get(hStr) ?? 0 })
      }

      // Per-model breakdown
      const models = Array.from(modelMap.entries())
        .map(([model, tokens]) => ({ label: model, value: tokens }))
        .sort((a, b) => b.value - a.value)

      return {
        projects: projectResults.sort((a, b) => b.totalTokens - a.totalTokens),
        daily,
        hourly,
        models,
        total: grandTotal,
        totalInput,
        totalOutput,
        todayInput,
        todayOutput,
      }
    },
  )

  createEffect(() => {
    const d = tokenData()
    if (d) setCache(reconcile({ ...d, cachedAt: Date.now() }))
  })

  const isFirstLoad = createMemo(() => tokenData.loading && cache.cachedAt === 0)
  const isRefreshing = createMemo(() => tokenData.loading && cache.cachedAt > 0)

  const totalTokens = createMemo(() => tokenData()?.total ?? cache.total)
  const projectData = createMemo(() => tokenData()?.projects ?? cache.projects)
  const dailyData = createMemo(() => tokenData()?.daily ?? cache.daily)
  const hourlyData = createMemo(() => tokenData()?.hourly ?? cache.hourly)
  const modelData = createMemo(() => tokenData()?.models ?? cache.models)
  const todayTokens = createMemo(() => {
    const today = DateTime.now().toFormat("yyyy-MM-dd")
    return dailyData().find((d) => d.date === today)?.tokens ?? 0
  })

  const totalInputTokens = createMemo(() => {
    const d = tokenData()
    if (d?.totalInput !== undefined) return d.totalInput
    if (cache.totalInput !== undefined) return cache.totalInput
    return projectData().reduce((acc, p) => acc + (p.inputTokens ?? 0), 0)
  })

  const totalOutputTokens = createMemo(() => {
    const d = tokenData()
    if (d?.totalOutput !== undefined) return d.totalOutput
    if (cache.totalOutput !== undefined) return cache.totalOutput
    return projectData().reduce((acc, p) => acc + (p.outputTokens ?? 0), 0)
  })

  const todayInputTokens = createMemo(() => {
    const d = tokenData()
    if (d?.todayInput !== undefined) return d.todayInput
    return cache.todayInput ?? 0
  })

  const todayOutputTokens = createMemo(() => {
    const d = tokenData()
    if (d?.todayOutput !== undefined) return d.todayOutput
    return cache.todayOutput ?? 0
  })

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10 sm:pb-10">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex flex-col gap-1 pt-6 pb-6 max-w-[720px] mx-auto w-full">
          <h2 class="text-16-medium text-text-strong">Token 统计</h2>
          <p class="text-12-regular text-text-weak">查看各项目和任务的 Token 消耗情况</p>
        </div>
      </div>

      <div class="flex flex-col gap-8 max-w-[720px] mx-auto w-full">
        {/* 首次加载骨架屏（无缓存） */}
        <Show when={isFirstLoad()}>
          <div class="flex flex-col gap-8">
            <div class="grid grid-cols-3 gap-3">
              <SkeletonBlock class="h-[76px]" />
              <SkeletonBlock class="h-[76px]" />
              <SkeletonBlock class="h-[76px]" />
            </div>
            <div class="flex flex-col gap-3">
              <SkeletonBlock class="h-5 w-40" />
              <SkeletonBlock class="h-[172px]" />
            </div>
            <div class="flex flex-col gap-3">
              <SkeletonBlock class="h-5 w-40" />
              <SkeletonBlock class="h-[152px]" />
            </div>
            <div class="flex flex-col gap-3">
              <SkeletonBlock class="h-5 w-40" />
              <SkeletonBlock class="h-[220px]" />
            </div>
          </div>
        </Show>

        {/* 有缓存时刷新指示条 */}
        <Show when={isRefreshing()}>
          <div class="flex items-center gap-2 px-3 py-1.5 rounded-md bg-surface-raised-base border border-border-weak-base text-12-regular text-text-weak w-fit">
            <Spinner />
            <span>正在刷新数据…</span>
          </div>
        </Show>

        <Show when={!isFirstLoad()}>
          {/* Summary cards */}
          <div class="grid grid-cols-3 gap-3">
            <div class="flex flex-col gap-1 p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <span class="text-11-regular text-text-weaker">总消耗</span>
              <span class="text-[20px] font-bold text-text-strong tabular-nums">{formatTokens(totalTokens())}</span>
              <div class="flex gap-2 text-10-regular text-text-weaker mt-1">
                <span>输入: {formatTokens(totalInputTokens())}</span>
                <span>•</span>
                <span>输出: {formatTokens(totalOutputTokens())}</span>
              </div>
            </div>
            <div class="flex flex-col gap-1 p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <span class="text-11-regular text-text-weaker">今日消耗</span>
              <span class="text-[20px] font-bold text-text-strong tabular-nums">{formatTokens(todayTokens())}</span>
              <div class="flex gap-2 text-10-regular text-text-weaker mt-1">
                <span>输入: {formatTokens(todayInputTokens())}</span>
                <span>•</span>
                <span>输出: {formatTokens(todayOutputTokens())}</span>
              </div>
            </div>
            <div class="flex flex-col gap-1 p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <span class="text-11-regular text-text-weaker">活跃项目</span>
              <span class="text-[20px] font-bold text-text-strong tabular-nums">{projectData().length}</span>
              <div class="text-10-regular text-text-weaker mt-1">
                <span>平均: {projectData().length > 0 ? formatTokens(Math.round(totalTokens() / projectData().length)) : 0}</span>
              </div>
            </div>
          </div>

          {/* Daily trend chart */}
          <div class="flex flex-col gap-3">
            <h3 class="text-14-medium text-text-strong">每日消耗趋势（近 14 天）</h3>
            <div class="p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <Show
                when={dailyData().some((d) => d.tokens > 0)}
                fallback={<div class="py-8 text-center text-13-regular text-text-weaker">暂无数据</div>}
              >
                <TrendChart data={dailyData()} height={140} />
              </Show>
            </div>
          </div>

          {/* Hourly trend chart for today */}
          <div class="flex flex-col gap-3">
            <h3 class="text-14-medium text-text-strong">今日每小时消耗趋势</h3>
            <div class="p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <Show
                when={hourlyData().some((d) => d.tokens > 0)}
                fallback={<div class="py-8 text-center text-13-regular text-text-weaker">今日暂无消耗数据</div>}
              >
                <TrendChart data={hourlyData()} height={120} />
              </Show>
            </div>
          </div>

          {/* Per-model breakdown */}
          <div class="flex flex-col gap-3">
            <h3 class="text-14-medium text-text-strong">模型 Token 消耗</h3>
            <div class="p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <Show
                when={modelData().length > 0}
                fallback={<div class="py-8 text-center text-13-regular text-text-weaker">暂无模型数据</div>}
              >
                <BarChart data={modelData()} height={200} />
              </Show>
            </div>
          </div>

          {/* Per-project breakdown */}
          <div class="flex flex-col gap-3">
            <h3 class="text-14-medium text-text-strong">项目 Token 分布</h3>
            <div class="p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <Show
                when={projectData().length > 0}
                fallback={<div class="py-8 text-center text-13-regular text-text-weaker">暂无项目数据</div>}
              >
                <BarChart
                  data={projectData().map((p) => ({ label: p.projectName, value: p.totalTokens }))}
                  height={200}
                />
              </Show>
            </div>
          </div>

          {/* Per-project session details */}
          <div class="flex flex-col gap-3">
            <h3 class="text-14-medium text-text-strong">各项目会话明细</h3>
            <Show
              when={projectData().length > 0}
              fallback={<div class="py-4 text-center text-13-regular text-text-weaker">暂无数据</div>}
            >
              <For each={projectData()}>
                {(project) => {
                  const [expanded, setExpanded] = createSignal(false)
                  const visibleSessions = () => expanded() ? project.sessions : project.sessions.slice(0, 5)
                  const hasMore = () => project.sessions.length > 5
                  return (
                    <div class="flex flex-col gap-2 p-4 rounded-lg bg-surface-raised-base border border-border-weak-base">
                      <div class="flex items-center justify-between pb-2 border-b border-border-weak-base mb-1">
                        <div class="flex flex-col">
                          <span class="text-13-medium text-text-strong">{project.projectName}</span>
                          <span class="text-10-regular text-text-weaker">
                            输入: {formatTokens(project.inputTokens ?? 0)} • 输出: {formatTokens(project.outputTokens ?? 0)}
                          </span>
                        </div>
                        <span class="text-14-bold text-text-strong tabular-nums">{formatTokens(project.totalTokens)}</span>
                      </div>
                      <div class="flex flex-col gap-1 mt-1">
                        <For each={visibleSessions()}>
                          {(s) => (
                            <div class="flex items-center justify-between gap-4 py-2 border-t border-border-weak-base first:border-t-0">
                              <span class="text-11-regular text-text-weak truncate min-w-0" title={s.title}>{s.title}</span>
                              <div class="flex items-center gap-4 shrink-0">
                                <div class="flex items-center gap-2 text-10-regular text-text-weaker">
                                  <span>输入: {formatTokens(s.input ?? 0)}</span>
                                  <span>输出: {formatTokens(s.output ?? 0)}</span>
                                </div>
                                <span class="text-11-medium text-text-weaker tabular-nums w-14 text-right shrink-0">{formatTokens(s.tokens)}</span>
                              </div>
                            </div>
                          )}
                        </For>
                        <Show when={hasMore()}>
                          <button
                            type="button"
                            class="text-11-regular text-text-interactive-base hover:underline pt-1 text-left cursor-pointer"
                            onClick={() => setExpanded(!expanded())}
                          >
                            {expanded()
                              ? "收起"
                              : `展开全部（共 ${project.sessions.length} 个会话）`}
                          </button>
                        </Show>
                      </div>
                    </div>
                  )
                }}
              </For>
            </Show>
          </div>
        </Show>
      </div>
    </div>
  )
}
