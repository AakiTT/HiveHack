import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { Icon } from "@hivehack-io/ui/icon"
import { showToast } from "@hivehack-io/ui/toast"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { DialogImportHar } from "@/components/dialog-import-har"
import { useGlobalSDK } from "@/context/global-sdk"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"

type Filters = {
  excludeExtensions?: string[]
  excludeContentTypes?: string[]
  includePathPrefix?: string
}

type Mode = "realtime" | "offline"

type Status = {
  running: boolean
  host?: string
  port?: number
  scope?: string[]
  sessionID?: string
  startedAt?: number
  filters?: Filters
  mode?: Mode
  dedup?: boolean
  dedupSkipped?: number
}

const DEFAULT_EXCLUDE_EXTENSIONS =
  "js,mjs,css,png,jpg,jpeg,gif,webp,avif,bmp,svg,ico,woff,woff2,ttf,otf,eot,map,mp4,webm,mp3,ogg,wav"
const DEFAULT_EXCLUDE_CONTENT_TYPES = "image/,font/,video/,audio/,application/font"

type Stats = { total: number; ingested: number; hosts: number; last: number | null }

type TrafficSummary = {
  id: string
  session_id: string | null
  scheme: string
  method: string
  host: string
  port: number
  path: string
  query: string | null
  status: number | null
  duration_ms: number
  in_scope: boolean
  ingested: boolean
  request_body_size: number
  request_truncated: boolean
  response_body_size: number
  response_truncated: boolean
  content_type: string | null
  sensitive: string[] | null
  error: string | null
  time_created: number
  time_updated: number
}

type TrafficDetail = TrafficSummary & {
  request_headers: Record<string, string>
  request_body: string | null
  response_headers: Record<string, string> | null
  response_body: string | null
}

type ReplayPayload = {
  scheme: "http" | "https"
  method: string
  host: string
  port: number
  path: string
  query: string | null
  headers: Record<string, string>
  body: string | null
}

// One persisted Repeater tab (mirrors backend proxy_replay row).
type ReplayTab = {
  id: string
  seq: number
  name: string | null
  scheme: string
  method: string
  host: string
  port: number
  path: string
  query: string | null
  raw_request: string
  status: number | null
  duration_ms: number | null
  response_headers: Record<string, string> | null
  response_body: string | null
  response_body_size: number | null
  response_truncated: boolean | null
  sensitive: string[] | null
  error: string | null
  time_created: number
  time_updated: number
}

const REFRESH_MS = 2000
const LIST_LIMIT = 200

function MultiSelect(props: {
  label: string
  options: { value: string; label: string }[]
  values: string[]
  onChange: (values: string[]) => void
  cls?: string
}) {
  const [open, setOpen] = createSignal(false)
  let ref: HTMLDivElement | undefined

  const toggle = (value: string) => {
    const next = props.values.includes(value)
      ? props.values.filter((v) => v !== value)
      : [...props.values, value]
    props.onChange(next)
  }

  const onDocClick = (e: MouseEvent) => {
    if (ref && !ref.contains(e.target as Node)) setOpen(false)
  }

  createEffect(() => {
    if (open()) document.addEventListener("click", onDocClick)
    else document.removeEventListener("click", onDocClick)
    onCleanup(() => document.removeEventListener("click", onDocClick))
  })

  const display = () => {
    if (props.values.length === 0) return props.label
    if (props.values.length === 1)
      return props.options.find((o) => o.value === props.values[0])?.label ?? props.values[0]
    return `已选 ${props.values.length} 项`
  }

  return (
    <div class={`relative ${props.cls ?? ""}`} ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(!open())}
        class="flex items-center gap-1 rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12px] text-text-strong hover:bg-surface-base-hover cursor-pointer min-w-[80px]"
      >
        <span>{display()}</span>
        <Icon name="chevron-down" size="small" class={open() ? "rotate-180" : ""} />
      </button>
      <Show when={open()}>
        <div class="absolute z-50 mt-1 max-h-60 overflow-y-auto rounded-md border border-border-base bg-surface-base py-1 shadow-lg min-w-[120px]">
          <For each={props.options}>
            {(opt) => (
              <label class="flex cursor-pointer items-center gap-2 px-3 py-1.5 text-[12px] text-text-strong hover:bg-surface-base-hover select-none whitespace-nowrap">
                <input
                  type="checkbox"
                  checked={props.values.includes(opt.value)}
                  onChange={() => toggle(opt.value)}
                />
                {opt.label}
              </label>
            )}
          </For>
        </div>
      </Show>
    </div>
  )
}

export default function ProxyPage() {
  const sdk = useGlobalSDK()
  const server = useServer()
  const dialog = useDialog()

  const apiBase = () => sdk.url.replace(/\/+$/, "")
  const headers = (extra: Record<string, string> = {}) => {
    const conn = server.current
    const h: Record<string, string> = { Accept: "application/json", ...extra }
    if (conn?.http.password) {
      h.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }
    return h
  }

  // ── State ──────────────────────────────────────────────────────────────
  // status / stats use createStore (NOT createResource) so the periodic 2s
  // poll never flips a `.loading` flag and never replaces the underlying
  // object reference. createStore patches field-by-field; unchanged fields
  // do not notify their subscribers → zero downstream re-render → no flicker.
  const [status, setStatus] = createStore<Status>({ running: false })
  const [stats, setStats] = createStore<Stats>({ total: 0, ingested: 0, hosts: 0, last: null })

  const refetchStatus = async () => {
    const r = await fetch(`${apiBase()}/proxy/status`, { headers: headers() })
    if (!r.ok) return
    const next = (await r.json()) as Status
    // reconcile patches in-place so unchanged scalar fields stay quiet.
    setStatus(reconcile(next, { merge: true }))
  }
  const refetchStats = async () => {
    const r = await fetch(`${apiBase()}/proxy/stats`, { headers: headers() })
    if (!r.ok) return
    const next = (await r.json()) as Stats
    setStats(reconcile(next, { merge: true }))
  }

  // Store + reconcile keeps row DOM alive across polls. Without this every
  // 2s setTraffic(rows) would replace the array reference and <For>'s default
  // identity-based keying would unmount/remount every <tr>, causing flicker.
  // `merge: true` patches only changed fields per row → finest-grained diff.
  const [traffic, setTraffic] = createStore<TrafficSummary[]>([])
  const [filterHost, setFilterHost] = createSignal("")
  const [filterPath, setFilterPath] = createSignal("")
  const [filterMethod, setFilterMethod] = createSignal<string[]>([])
  const [filterStatus, setFilterStatus] = createSignal<string[]>([])
  const [scopeOnly, setScopeOnly] = createSignal(false)
  const [autoRefresh, setAutoRefresh] = createSignal(true)
  const [hideStatic, setHideStatic] = createSignal(true)
  const [paused, setPaused] = createSignal(false)
  const [selectedID, setSelectedID] = createSignal<string | null>(null)
  // Multi-select for offline batch-replay. Set<id> kept in a signal so toggling
  // a single checkbox doesn't force the entire row list to re-render.
  const [picked, setPicked] = createSignal<Set<string>>(new Set())
  const togglePick = (id: string) =>
    setPicked((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const clearPicked = () => setPicked(new Set<string>())
  const [batchInstruction, setBatchInstruction] = createSignal("")
  const [targetSessionID, setTargetSessionID] = createSignal("")
  type SessionOption = { id: string; title: string; directory: string; projectName: string; timeUpdated?: number }
  const [sessionOptions, setSessionOptions] = createSignal<SessionOption[]>([])
  const [sessionSearch, setSessionSearch] = createSignal("")
  const filteredSessionOptions = createMemo(() => {
    const q = sessionSearch().trim().toLowerCase()
    if (!q) return sessionOptions()
    return sessionOptions().filter(
      (s) => s.title.toLowerCase().includes(q) || s.projectName.toLowerCase().includes(q),
    )
  })

  const loadSessions = async () => {
    const pr = await sdk.client.project.list().catch(() => null)
    type RawProject = { id?: string; worktree?: string; name?: string }
    const projects = ((pr?.data ?? []) as RawProject[]).filter(
      (p) => !!p.worktree && !p.worktree.includes("hivehack-test"),
    )
    const options: SessionOption[] = []
    await Promise.all(
      projects.map(async (p) => {
        const r = await sdk.client.session.list({ directory: p.worktree }).catch(() => null)
        type S = { id: string; title?: string; parentID?: string; time?: { updated?: number; archived?: number } }
        const sessions = ((r?.data ?? []) as S[]).filter((s) => !s.parentID && !s.time?.archived)
        for (const s of sessions) {
          options.push({
            id: s.id,
            title: s.title || s.id.slice(0, 8),
            directory: p.worktree!,
            projectName: p.name || p.worktree!.split(/[\\/]/).filter(Boolean).pop() || p.worktree!,
            timeUpdated: s.time?.updated,
          })
        }
      }),
    )
    options.sort((a, b) => (b.timeUpdated ?? 0) - (a.timeUpdated ?? 0))
    setSessionOptions(options)
  }
  void loadSessions()

  const [detail, setDetail] = createSignal<TrafficDetail | null>(null)

  // ── Sensitive-info jump (响应面板) ───────────────────────────────────────
  // The "敏感信息" button advances a cursor through every <mark> emitted by
  // highlightSensitive() inside the response <pre>. Each click scrolls the
  // next match into view and gives it an "active" outline so it stands out
  // from siblings; reset whenever the selected request changes or the detail
  // payload reloads (since the marks are re-rendered).
  let responsePreEl: HTMLPreElement | undefined
  const [sensitiveCursor, setSensitiveCursor] = createSignal(-1)
  const sensitiveCount = createMemo(() => detail()?.sensitive?.length ?? 0)
  const ACTIVE_CLASS = "ring-2 ring-yellow-300 ring-offset-1 ring-offset-black/30"
  const jumpToNextSensitive = () => {
    const root = responsePreEl
    if (!root) return
    const marks = root.querySelectorAll<HTMLElement>('mark[data-sensitive="1"]')
    if (marks.length === 0) {
      showToast({ title: "未在响应中找到敏感片段" })
      return
    }
    const next = (sensitiveCursor() + 1) % marks.length
    setSensitiveCursor(next)
    marks.forEach((el, i) => {
      const cls = ACTIVE_CLASS.split(" ")
      if (i === next) cls.forEach((c) => el.classList.add(c))
      else cls.forEach((c) => el.classList.remove(c))
    })
    marks[next].scrollIntoView({ behavior: "smooth", block: "center" })
  }
  // ── Sub-tab switcher (代理 / 重放) ───────────────────────────────────────
  const [activeView, setActiveView] = createSignal<"proxy" | "replay">("proxy")

  // ── Repeater-style replay tabs ───────────────────────────────────────────
  // Each tab is persisted server-side (proxy_replay table) so it survives
  // reloads and supports multiple Burp-like numbered tabs. The list is the
  // source of truth; per-tab response state lives on the row.
  const [replayTabs, setReplayTabs] = createStore<ReplayTab[]>([])
  const [activeTabID, setActiveTabID] = createSignal<string | null>(null)
  // Editor text is held locally per active tab so typing stays snappy; we
  // persist (PATCH) on blur / before send rather than on every keystroke.
  const [replayDraft, setReplayDraft] = createSignal("")
  const [replaySending, setReplaySending] = createSignal(false)
  const [replayAnalyzing, setReplayAnalyzing] = createSignal(false)
  const [replaySession, setReplaySession] = createSignal("")
  const [replayInstruction, setReplayInstruction] = createSignal("")
  let replayResponsePreEl: HTMLPreElement | undefined
  const [replaySensitiveCursor, setReplaySensitiveCursor] = createSignal(-1)

  const activeTab = createMemo(() => replayTabs.find((t) => t.id === activeTabID()) ?? null)
  const tabLabel = (t: ReplayTab) => t.name?.trim() || `#${t.seq}`
  const replaySensitiveCount = createMemo(() => activeTab()?.sensitive?.length ?? 0)
  const jumpToNextReplaySensitive = () => {
    const root = replayResponsePreEl
    if (!root) return
    const marks = root.querySelectorAll<HTMLElement>('mark[data-sensitive="1"]')
    if (marks.length === 0) {
      showToast({ title: "未在响应中找到敏感片段" })
      return
    }
    const next = (replaySensitiveCursor() + 1) % marks.length
    setReplaySensitiveCursor(next)
    marks.forEach((el, i) => {
      const cls = ACTIVE_CLASS.split(" ")
      if (i === next) cls.forEach((c) => el.classList.add(c))
      else cls.forEach((c) => el.classList.remove(c))
    })
    marks[next].scrollIntoView({ behavior: "smooth", block: "center" })
  }

  const loadReplayTabs = async (selectID?: string) => {
    const r = await fetch(`${apiBase()}/proxy/replay`, { headers: headers() })
    if (!r.ok) return
    const rows = (await r.json()) as ReplayTab[]
    setReplayTabs(reconcile(rows, { key: "id", merge: true }))
    const target = selectID ?? activeTabID()
    if (target && rows.some((t) => t.id === target)) {
      if (activeTabID() !== target) setActiveTabID(target)
    } else if (!activeTabID() && rows.length) {
      setActiveTabID(rows[0].id)
    } else if (rows.length === 0) {
      setActiveTabID(null)
    }
  }
  void loadReplayTabs()

  // Sync the editor draft whenever the active tab changes.
  createEffect(() => {
    const t = activeTab()
    setReplayDraft(t ? t.raw_request : "")
    setReplaySensitiveCursor(-1)
  })

  // Create a replay tab from the currently-selected captured request and jump
  // to the 重放 view (replaces the old modal "修改重放" flow).
  const createReplayTabFromDetail = async () => {
    const d = detail()
    if (!d) return
    const raw = buildRawRequest(d)
    try {
      const r = await fetch(`${apiBase()}/proxy/replay`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          scheme: d.scheme,
          method: d.method,
          host: d.host,
          port: d.port,
          path: d.path,
          query: d.query,
          raw_request: raw,
        }),
      })
      if (!r.ok) {
        const txt = await r.text().catch(() => "")
        showToast({ variant: "error", title: "创建重放标签失败", description: txt || `HTTP ${r.status}` })
        return
      }
      const tab = (await r.json()) as ReplayTab
      await loadReplayTabs(tab.id)
      setActiveView("replay")
      void loadSessions()
    } catch (err) {
      showToast({ variant: "error", title: "创建重放标签失败", description: String(err) })
    }
  }

  // Create a blank replay tab (e.g. the "+" button). Seeds an empty GET so the
  // editor is usable immediately; the user edits the request line as needed.
  const createBlankReplayTab = async () => {
    const seed = "GET / HTTP/1.1\r\nHost: example.com\r\n\r\n"
    try {
      const r = await fetch(`${apiBase()}/proxy/replay`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          scheme: "https",
          method: "GET",
          host: "example.com",
          port: 443,
          path: "/",
          query: null,
          raw_request: seed,
        }),
      })
      if (!r.ok) {
        showToast({ variant: "error", title: "新建标签失败", description: `HTTP ${r.status}` })
        return
      }
      const tab = (await r.json()) as ReplayTab
      await loadReplayTabs(tab.id)
    } catch (err) {
      showToast({ variant: "error", title: "新建标签失败", description: String(err) })
    }
  }

  // Persist the current editor text to the active tab.
  const saveReplayDraft = async () => {
    const t = activeTab()
    if (!t) return
    if (replayDraft() === t.raw_request) return
    await fetch(`${apiBase()}/proxy/replay/${encodeURIComponent(t.id)}`, {
      method: "PATCH",
      headers: headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({ raw_request: replayDraft() }),
    }).catch(() => undefined)
    setReplayTabs((row) => row.id === t.id, "raw_request", replayDraft())
  }

  const closeReplayTab = async (id: string) => {
    await fetch(`${apiBase()}/proxy/replay/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: headers(),
    }).catch(() => undefined)
    const remaining = replayTabs.filter((t) => t.id !== id)
    if (activeTabID() === id) setActiveTabID(remaining[0]?.id ?? null)
    await loadReplayTabs()
  }

  const sendReplayTab = async (analyze = false) => {
    const t = activeTab()
    if (!t) return
    await saveReplayDraft()
    if (analyze) setReplayAnalyzing(true)
    else setReplaySending(true)
    try {
      const body: Record<string, unknown> = {}
      if (analyze) {
        body.analyze = true
        if (replaySession()) body.sessionID = replaySession()
        const instruction = replayInstruction().trim()
        if (instruction) body.instruction = instruction
      }
      const r = await fetch(`${apiBase()}/proxy/replay/${encodeURIComponent(t.id)}/send`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      })
      if (!r.ok) {
        const txt = await r.text().catch(() => "")
        showToast({ variant: "error", title: analyze ? "发送分析失败" : "重放失败", description: txt || `HTTP ${r.status}` })
        return
      }
      const updated = (await r.json()) as ReplayTab
      setReplayTabs((row) => row.id === updated.id, reconcile(updated, { merge: true }))
      if (updated.error) {
        showToast({ variant: "error", title: "重放出错", description: updated.error })
      } else if (analyze) {
        showToast({ variant: "success", title: "已发送至会话分析", description: "proxy-agent 分析中" })
      } else {
        showToast({
          variant: "success",
          title: `重放完成 · ${updated.status}`,
          description: `${updated.duration_ms ?? 0} ms · ${fmtBytes(updated.response_body_size ?? 0)}`,
        })
      }
    } catch (err) {
      showToast({ variant: "error", title: analyze ? "发送分析失败" : "重放失败", description: String(err) })
    } finally {
      setReplaySending(false)
      setReplayAnalyzing(false)
    }
  }

  const replayResponseText = createMemo(() => {
    const t = activeTab()
    if (!t) return ""
    if (t.error) return `// 重放出错\n${t.error}`
    if (t.status === null) return ""
    const lines: string[] = [`HTTP/1.1 ${t.status} ${statusText(t.status)}`.trimEnd()]
    for (const [k, v] of Object.entries(t.response_headers ?? {})) lines.push(`${k}: ${v}`)
    lines.push("")
    if (t.response_body) lines.push(t.response_body)
    return lines.join("\r\n")
  })

  createEffect(() => {
    const id = selectedID()
    setSensitiveCursor(-1)
    if (!id) {
      setDetail(null)
      return
    }
    let cancelled = false
    fetch(`${apiBase()}/proxy/traffic/${encodeURIComponent(id)}`, { headers: headers() })
      .then(async (r) => {
        if (cancelled) return
        if (!r.ok) {
          setDetail(null)
          return
        }
        setDetail((await r.json()) as TrafficDetail)
      })
      .catch(() => {
        if (!cancelled) setDetail(null)
      })
    onCleanup(() => {
      cancelled = true
    })
  })

  // ── Detail panel: bottom dock, vertically resizable.
  // The panel is anchored at the bottom of the body region and split into two
  // equal columns (request | response). Users grab the 6px handle above the
  // panel header to drag it taller/shorter. Bounds keep the list usable.
  const [detailHeight, setDetailHeight] = createSignal(360)
  const startDetailResize = (e: MouseEvent) => {
    e.preventDefault()
    const startY = e.clientY
    const startH = detailHeight()
    const onMove = (mv: MouseEvent) => {
      const delta = startY - mv.clientY
      const max = Math.max(240, window.innerHeight - 240)
      const h = Math.max(160, Math.min(max, startH + delta))
      setDetailHeight(h)
    }
    const onUp = () => {
      window.removeEventListener("mousemove", onMove)
      window.removeEventListener("mouseup", onUp)
      document.body.style.cursor = ""
      document.body.style.userSelect = ""
    }
    document.body.style.cursor = "row-resize"
    document.body.style.userSelect = "none"
    window.addEventListener("mousemove", onMove)
    window.addEventListener("mouseup", onUp)
  }

  // ── Form fields ───────────────────────────────────────────────
  const [formPort, setFormPort] = createSignal(8080)
  const [formHost, setFormHost] = createSignal("127.0.0.1")
  const [formScope, setFormScope] = createSignal("")
  const [formSessionID, setFormSessionID] = createSignal("")
  const [formExcludeExt, setFormExcludeExt] = createSignal(DEFAULT_EXCLUDE_EXTENSIONS)
  const [formExcludeCT, setFormExcludeCT] = createSignal(DEFAULT_EXCLUDE_CONTENT_TYPES)
  const [formIncludePrefix, setFormIncludePrefix] = createSignal("")
  const [formMode, setFormMode] = createSignal<Mode>("realtime")
  // Dedup defaults to ON to suppress polling noise (the common case for the table
  // filling up with identical /api/poll requests). Users can disable per-run.
  const [formDedup, setFormDedup] = createSignal(true)
  const [busy, setBusy] = createSignal(false)
  const [batching, setBatching] = createSignal(false)
  // Config panel is collapsed by default — most users only need to glance
  // at status; expose a chevron toggle to reveal the form.
  const [configExpanded, setConfigExpanded] = createSignal(false)

  const splitCSV = (s: string) =>
    s
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean)

  // ── Polling ────────────────────────────────────────────────────────────
  let tableScrollRef: HTMLDivElement | undefined
  let trafficVersion = 0

  const fetchTraffic = async (force = false) => {
    if (!force && paused()) return
    if (!force && selectedID()) return
    const v = ++trafficVersion
    const params = new URLSearchParams()
    params.set("limit", String(LIST_LIMIT))
    if (filterHost().trim()) params.set("host", filterHost().trim())
    if (filterPath().trim()) params.set("path", filterPath().trim())
    if (filterMethod().length) params.set("method", filterMethod().join(","))
    if (filterStatus().length) params.set("status", filterStatus().join(","))
    if (scopeOnly()) params.set("scopeOnly", "true")
    if (hideStatic()) params.set("hideStatic", "true")
    const r = await fetch(`${apiBase()}/proxy/traffic?${params}`, { headers: headers() })
    if (!r.ok) return
    if (v !== trafficVersion) return
    const rows = (await r.json()) as TrafficSummary[]
    if (v !== trafficVersion) return
    rows.sort((a, b) => b.time_created - a.time_created)
    const scrollPos = tableScrollRef?.scrollTop ?? 0
    setTraffic(reconcile(rows, { key: "id", merge: true }))
    if (scrollPos > 0) setTimeout(() => { if (tableScrollRef) tableScrollRef.scrollTop = scrollPos }, 0)
  }


  let filtersReady = false
  createEffect(() => {
    filterHost().trim()
    filterPath().trim()
    filterMethod().join(",")
    filterStatus().join(",")
    scopeOnly()
    hideStatic()
    if (!filtersReady) {
      filtersReady = true
      return
    }
    // Filter changes are explicit user actions; force a refresh even when
    // scrolling is paused or a detail row is open.
    void fetchTraffic(true)
  })

  let timer: ReturnType<typeof setInterval> | null = null
  const tick = async (force = false) => {
    await Promise.all([refetchStatus(), refetchStats(), fetchTraffic(force)])
  }
  void tick()
  const armTimer = () => {
    if (timer) clearInterval(timer)
    if (autoRefresh()) timer = setInterval(() => void tick(false), REFRESH_MS)
  }
  armTimer()
  onCleanup(() => {
    if (timer) clearInterval(timer)
  })

  // ── Lifecycle actions ────────────────────────────────────────────
  const start = async () => {
    setBusy(true)
    try {
      const scope = splitCSV(formScope())
      const excludeExtensions = splitCSV(formExcludeExt())
      const excludeContentTypes = splitCSV(formExcludeCT())
      const includePathPrefix = formIncludePrefix().trim() || undefined
      const filters: Filters | undefined =
        excludeExtensions.length || excludeContentTypes.length || includePathPrefix
          ? {
              excludeExtensions: excludeExtensions.length ? excludeExtensions : undefined,
              excludeContentTypes: excludeContentTypes.length ? excludeContentTypes : undefined,
              includePathPrefix,
            }
          : undefined
      const r = await fetch(`${apiBase()}/proxy/start`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          port: formPort(),
          host: formHost() || undefined,
          scope: scope.length ? scope : undefined,
          sessionID: formSessionID().trim() || undefined,
          filters,
          mode: formMode(),
          dedup: formDedup(),
        }),
      })
      if (!r.ok) {
        const txt = await r.text().catch(() => "")
        showToast({ variant: "error", title: "启动失败", description: txt || `HTTP ${r.status}` })
        return
      }
      showToast({ variant: "success", title: "代理已启动" })
      await tick(true)
    } catch (err) {
      showToast({ variant: "error", title: "启动失败", description: String(err) })
    } finally {
      setBusy(false)
    }
  }

  const stop = async () => {
    setBusy(true)
    try {
      const r = await fetch(`${apiBase()}/proxy/stop`, { method: "POST", headers: headers() })
      if (!r.ok) {
        showToast({ variant: "error", title: "停止失败", description: `HTTP ${r.status}` })
        return
      }
      showToast({ variant: "success", title: "代理已停止" })
      await tick(true)
    } finally {
      setBusy(false)
    }
  }

  const clearAll = async () => {
    if (!confirm("确定清空所有抓包记录？此操作不可恢复。")) return
    const r = await fetch(`${apiBase()}/proxy/traffic`, { method: "DELETE", headers: headers() })
    if (!r.ok) {
      showToast({ variant: "error", title: "清空失败", description: `HTTP ${r.status}` })
      return
    }
    const json = (await r.json()) as { deleted: number }
    showToast({ variant: "success", title: `已清空 ${json.deleted} 条` })
    setSelectedID(null)
    clearPicked()
    setTraffic(reconcile([], { key: "id" }))
    await tick(true)
  }

  // Toggle capture-time dedup. While stopped this only stages the form's pending
  // value; while running it hits POST /proxy/dedup so subsequent traffic is
  // (or stops being) deduplicated without a restart.
  const setDedup = async (enabled: boolean) => {
    if (!isRunning()) {
      setFormDedup(enabled)
      return
    }
    setBusy(true)
    try {
      const r = await fetch(`${apiBase()}/proxy/dedup`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ dedup: enabled }),
      })
      if (!r.ok) {
        showToast({ variant: "error", title: "切换去重失败", description: `HTTP ${r.status}` })
        return
      }
      setFormDedup(enabled)
      showToast({
        variant: "success",
        title: enabled ? "已开启自动去重" : "已关闭自动去重",
        description: enabled ? "重复请求不再入库" : undefined,
      })
      await tick(true)
    } finally {
      setBusy(false)
    }
  }

  // Switch capture mode. While stopped this just updates the form; while running it
  // hits POST /proxy/mode so the change applies to subsequent traffic without restart.
  const setMode = async (mode: Mode) => {
    if (mode === activeMode()) return
    if (!isRunning()) {
      setFormMode(mode)
      return
    }
    setBusy(true)
    try {
      const r = await fetch(`${apiBase()}/proxy/mode`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ mode }),
      })
      if (!r.ok) {
        showToast({ variant: "error", title: "切换模式失败", description: `HTTP ${r.status}` })
        return
      }
      showToast({
        variant: "success",
        title: mode === "realtime" ? "已切换为实时模式" : "已切换为离线录制",
      })
      await tick(true)
    } finally {
      setBusy(false)
    }
  }

  // Batch-replay selected rows through proxy-agent (offline workflow).
  const ingestPicked = async () => {
    const ids = Array.from(picked())
    if (!ids.length) return
    setBatching(true)
    try {
      const body: Record<string, unknown> = {
        ids,
        instruction: batchInstruction().trim() || undefined,
      }
      if (targetSessionID()) body.sessionID = targetSessionID()
      const r = await fetch(`${apiBase()}/proxy/traffic/ingest`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify(body),
      })
      if (!r.ok) {
        const txt = await r.text().catch(() => "")
        showToast({ variant: "error", title: "批量分析失败", description: txt || `HTTP ${r.status}` })
        return
      }
      const json = (await r.json()) as {
        requested: number
        ingested: number
        skipped: number
        failed: number
        sessionID: string | null
      }
      const parts: string[] = []
      if (json.ingested) parts.push(`已分析 ${json.ingested}`)
      if (json.skipped) parts.push(`去重 ${json.skipped}`)
      if (json.failed) parts.push(`失败 ${json.failed}`)
      showToast({
        variant: json.failed && !json.ingested ? "error" : "success",
        title: `批量分析：${json.ingested}/${json.requested}`,
        description: parts.join(" · ") || undefined,
      })
      clearPicked()
      await tick(true)
    } catch (err) {
      showToast({ variant: "error", title: "批量分析失败", description: String(err) })
    } finally {
      setBatching(false)
    }
  }

  // ── Derived ────────────────────────────────────────────────────────────
  const isRunning = createMemo(() => status.running === true)
  // The MITM proxy listens on a single port for both plain HTTP requests and
  // HTTPS CONNECT tunnels, so we show the endpoint without a scheme prefix and
  // label the protocol set explicitly elsewhere in the UI.
  const proxyEndpoint = createMemo(() => {
    if (!status.running) return null
    return `${status.host ?? "127.0.0.1"}:${status.port}`
  })
  // While running, status.mode is the source of truth; otherwise show the form's pending choice.
  const activeMode = createMemo<Mode>(() => (isRunning() ? (status.mode ?? "realtime") : formMode()))
  const isOffline = createMemo(() => activeMode() === "offline")
  const activeDedup = createMemo(() => (isRunning() ? !!status.dedup : formDedup()))
  const dedupSkipped = createMemo(() => status.dedupSkipped ?? 0)
  const pickedCount = createMemo(() => picked().size)
  const visibleIDs = createMemo(() => traffic.map((r) => r.id))
  const allVisiblePicked = createMemo(() => {
    const ids = visibleIDs()
    if (!ids.length) return false
    const p = picked()
    return ids.every((id) => p.has(id))
  })
  const toggleAllVisible = () => {
    const ids = visibleIDs()
    if (!ids.length) return
    setPicked((prev) => {
      const next = new Set(prev)
      const allIn = ids.every((id) => next.has(id))
      if (allIn) for (const id of ids) next.delete(id)
      else for (const id of ids) next.add(id)
      return next
    })
  }

  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      {/* Header */}
      <div class="shrink-0 px-6 py-2 border-b border-border-weak-base flex items-center justify-between gap-4 flex-wrap">
        <div class="min-w-0">
          <h1 class="text-[20px] font-bold text-text-strong leading-tight tracking-wider">PROXY</h1>
          <p class="text-[13px] text-text-weak mt-0.5">
            <Show
              when={activeView() === "replay"}
              fallback={
                <>
                  本地 MITM 代理 ·
                  <Show
                    when={isOffline()}
                    fallback={
                      <>
                        {" 实时抓包入库 · 自动喂给 "}
                        <code class="text-text-strong">proxy-agent</code>
                        {" 分析。"}
                      </>
                    }
                  >
                    {" 离线录制 · 仅入库不走 "}
                    <code class="text-text-strong">proxy-agent</code>
                    {"，选中后手动批量分析。"}
                  </Show>
                </>
              }
            >
              数据包重放 · 编辑请求并发送，支持多标签，结果自动入库。
            </Show>
          </p>
        </div>
        <div class="flex items-center gap-2">
          <button
            type="button"
            onClick={() => dialog.show(() => <DialogImportHar onImported={() => void fetchTraffic(true)} />)}
            class="flex items-center gap-1.5 rounded-md bg-surface-brand-base px-3 py-1.5 text-[12.5px] font-medium text-background-base hover:bg-surface-brand-base/85 cursor-pointer transition-colors"
            title="导入 HAR 流量（浏览器 DevTools / Burp / Caido 导出）"
          >
            <Icon name="plus" size="small" />
            导入 HAR 流量
          </button>
          <Show when={activeView() === "proxy"}>
            <a
              href={`${apiBase()}/proxy/ca`}
              download="hivehack-proxy-ca.pem"
              class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-3 py-1.5 text-[12.5px] font-medium text-text-strong hover:bg-surface-base-hover cursor-pointer transition-colors"
              title="下载 CA 证书 (.pem)"
            >
              <Icon name="download" size="small" />
              CA .pem
            </a>
            <a
              href={`${apiBase()}/proxy/ca.crt`}
              download="hivehack-proxy-ca.crt"
              class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-3 py-1.5 text-[12.5px] font-medium text-text-strong hover:bg-surface-base-hover cursor-pointer transition-colors"
              title="下载 CA 证书 (.crt)"
            >
              <Icon name="download" size="small" />
              CA .crt
            </a>
          </Show>
        </div>
      </div>

      {/* Sub-tab switcher: 代理 / 重放 */}
      <div class="shrink-0 px-6 pt-3 flex items-center gap-1 border-b border-border-weak-base">
        <button
          type="button"
          onClick={() => setActiveView("proxy")}
          classList={{
            "flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium border-b-2 -mb-px cursor-pointer transition-colors": true,
            "border-surface-brand-base text-text-strong": activeView() === "proxy",
            "border-transparent text-text-weak hover:text-text-strong": activeView() !== "proxy",
          }}
        >
          <Icon name="link" size="small" />
          代理
        </button>
        <button
          type="button"
          onClick={() => { setActiveView("replay"); void loadSessions() }}
          classList={{
            "flex items-center gap-1.5 px-3 py-2 text-[13px] font-medium border-b-2 -mb-px cursor-pointer transition-colors": true,
            "border-surface-brand-base text-text-strong": activeView() === "replay",
            "border-transparent text-text-weak hover:text-text-strong": activeView() !== "replay",
          }}
        >
          <Icon name="arrow-right" size="small" />
          重放
          <Show when={replayTabs.length > 0}>
            <span class="ml-0.5 rounded-full bg-surface-base px-1.5 text-[10px] tabular-nums text-text-weak">
              {replayTabs.length}
            </span>
          </Show>
        </button>
      </div>

      {/* Body — 代理 */}
      <Show when={activeView() === "proxy"}>
      <div class="flex-1 min-h-0 w-full overflow-hidden flex flex-col">
        {/* Main column */}
        <div class="flex-1 min-w-0 min-h-0 flex flex-col">
          {/* Status + control card */}
          <div class="shrink-0 px-6 pt-5">
            <div class="rounded-lg border border-border-weak-base bg-surface-raised-base/50 p-4">
              <div class="flex items-start justify-between gap-4 flex-wrap">
                <div class="flex items-center gap-3 min-w-0">
                  <span
                    classList={{
                      "size-2.5 rounded-full shrink-0": true,
                      "bg-emerald-500 shadow-[0_0_8px_rgba(16,185,129,0.7)] animate-pulse": isRunning(),
                      "bg-text-weaker": !isRunning(),
                    }}
                  />
                  <div class="min-w-0">
                    <div class="text-[14px] font-semibold text-text-strong">
                      {isRunning() ? "运行中" : "已停止"}
                    </div>
                    <div class="text-[12px] text-text-weak truncate">
                      <Show when={isRunning()} fallback="点击 ‘启动代理’ 开始抓取流量">
                        监听{" "}
                        <code class="text-text-strong">{proxyEndpoint()}</code>
                        {" · "}
                        <span class="text-text-weaker">HTTP / HTTPS</span>
                        <Show when={status.scope?.length}>
                          {" · "}
                          作用域 <code class="text-text-strong">{status.scope?.join(", ")}</code>
                        </Show>
                      </Show>
                    </div>
                    <div class="mt-1.5 flex items-center gap-2.5 flex-wrap text-[12px]">
                      <span class="text-text-weaker">总请求 <span class="text-text-strong font-semibold tabular-nums">{stats.total}</span></span>
                      <span class="text-text-weaker/40">·</span>
                      <span class="text-text-weaker">已 ingest <span class="text-text-strong font-semibold tabular-nums">{stats.ingested}</span></span>
                      <span class="text-text-weaker/40">·</span>
                      <span class="text-text-weaker">主机数 <span class="text-text-strong font-semibold tabular-nums">{stats.hosts}</span></span>
                      <span class="text-text-weaker/40">·</span>
                      <span class="text-text-weaker">已去重 <span class="text-text-strong font-semibold tabular-nums">{dedupSkipped()}</span></span>
                      <Show when={stats.last}>
                        <span class="text-text-weaker/40">·</span>
                        <span class="text-text-weaker">最近 <span class="text-text-strong font-semibold tabular-nums">{new Date(stats.last!).toLocaleTimeString()}</span></span>
                      </Show>
                    </div>
                  </div>
                </div>
                <div class="flex items-center gap-2">
                  <label
                    class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[12px] font-medium text-text-strong cursor-pointer select-none hover:bg-surface-base-hover transition-colors disabled:opacity-50"
                    title="开启后，以相同 (method + URL + body) 为键去重重复请求不再入库/不再送给 agent"
                  >
                    <input
                      type="checkbox"
                      class="cursor-pointer"
                      checked={activeDedup()}
                      disabled={busy()}
                      onChange={(e) => void setDedup(e.currentTarget.checked)}
                    />
                    <span>自动去重</span>
                    <Show when={isRunning() && dedupSkipped() > 0}>
                      <span class="text-text-weaker tabular-nums">· {dedupSkipped()}</span>
                    </Show>
                  </label>
                  <ModeToggle
                    mode={activeMode()}
                    disabled={busy()}
                    onChange={(m: Mode) => void setMode(m)}
                  />
                  <Show when={!isRunning()}>
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[12.5px] font-medium text-text-strong hover:bg-surface-base-hover cursor-pointer transition-colors"
                      onClick={() => setConfigExpanded((v) => !v)}
                      title={configExpanded() ? "收起配置" : "展开配置"}
                    >
                      <Icon name="sliders" size="small" />
                      <span>{configExpanded() ? "收起配置" : "配置"}</span>
                      <Icon
                        name="chevron-down"
                        size="small"
                        class={configExpanded() ? "rotate-180 transition-transform" : "transition-transform"}
                      />
                    </button>
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-md bg-surface-brand-base px-3 py-1.5 text-[12.5px] font-medium text-background-base hover:bg-surface-brand-base/85 cursor-pointer transition-colors disabled:opacity-50"
                      disabled={busy()}
                      onClick={start}
                    >
                      <Icon name="arrow-right" size="small" />
                      启动代理
                    </button>
                  </Show>
                  <Show when={isRunning()}>
                    <button
                      type="button"
                      class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-3 py-1.5 text-[12.5px] font-medium text-text-strong hover:bg-surface-base-hover cursor-pointer transition-colors disabled:opacity-50"
                      disabled={busy()}
                      onClick={stop}
                    >
                      <Icon name="stop" size="small" />
                      停止
                    </button>
                  </Show>
                </div>
              </div>

              {/* Config form (only when stopped + manually expanded) */}
              <Show when={!isRunning() && configExpanded()}>
                <div class="mt-4 grid grid-cols-1 md:grid-cols-4 gap-3">
                  <Field label="监听端口" hint="HTTP / HTTPS 共用同一端口（默认 8080）">
                    <input
                      type="number"
                      min="1"
                      max="65535"
                      value={formPort()}
                      onInput={(e) => setFormPort(Number(e.currentTarget.value) || 0)}
                      class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none"
                    />
                  </Field>
                  <Field label="监听地址" hint="默认 127.0.0.1（仅本机）；改 0.0.0.0 可让全网访问">
                    <input
                      type="text"
                      value={formHost()}
                      onInput={(e) => setFormHost(e.currentTarget.value)}
                      placeholder="127.0.0.1"
                      class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none"
                    />
                  </Field>
                  <Field label="作用域 (glob, 逗号分隔)" hint="留空 = 抓取所有 host">
                    <input
                      type="text"
                      value={formScope()}
                      onInput={(e) => setFormScope(e.currentTarget.value)}
                      placeholder="*.target.com,api.example.org"
                      class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none"
                    />
                  </Field>
                  <Field label="固定会话 ID (可选)" hint="留空则首次抓包自动建会话">
                    <input
                      type="text"
                      value={formSessionID()}
                      onInput={(e) => setFormSessionID(e.currentTarget.value)}
                      placeholder="ses_..."
                      class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none"
                    />
                  </Field>
                </div>

                {/* Capture filters: drop noise before it hits SQLite + ingest */}
                <div class="mt-3 grid grid-cols-1 md:grid-cols-12 gap-3">
                  <div class="md:col-span-5">
                    <Field
                      label="排除扩展名 (黑名单, 逗号分隔)"
                      hint="按 URL 后缀丢弃，留空 = 不过滤"
                    >
                      <input
                        type="text"
                        value={formExcludeExt()}
                        onInput={(e) => setFormExcludeExt(e.currentTarget.value)}
                        placeholder={DEFAULT_EXCLUDE_EXTENSIONS}
                        class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none font-mono"
                      />
                    </Field>
                  </div>
                  <div class="md:col-span-4">
                    <Field
                      label="排除响应类型 (前缀, 逗号分隔)"
                      hint="按 Content-Type 前缀丢弃"
                    >
                      <input
                        type="text"
                        value={formExcludeCT()}
                        onInput={(e) => setFormExcludeCT(e.currentTarget.value)}
                        placeholder={DEFAULT_EXCLUDE_CONTENT_TYPES}
                        class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none font-mono"
                      />
                    </Field>
                  </div>
                  <div class="md:col-span-3">
                    <Field
                      label="API 路径前缀 (白名单)"
                      hint="留空 = 不限制；如 /api/"
                    >
                      <input
                        type="text"
                        value={formIncludePrefix()}
                        onInput={(e) => setFormIncludePrefix(e.currentTarget.value)}
                        placeholder="/api/"
                        class="w-full rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12.5px] text-text-strong focus:border-border-strong outline-none font-mono"
                      />
                    </Field>
                  </div>
                </div>
              </Show>

            </div>
          </div>

          {/* Toolbar */}
          <div class="shrink-0 px-6 pt-4 pb-2 flex items-center gap-2 flex-wrap">
            <SearchBox
              icon="magnifying-glass"
              placeholder="按 host 过滤"
              value={filterHost()}
              onInput={setFilterHost}
            />
            <SearchBox
              icon="magnifying-glass"
              placeholder="按路径过滤"
              value={filterPath()}
              onInput={setFilterPath}
            />
            <MultiSelect
              label="所有方法"
              options={["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS", "HEAD"].map((m) => ({ value: m, label: m }))}
              values={filterMethod()}
              onChange={setFilterMethod}
            />
            <MultiSelect
              label="所有状态"
              options={[
                { value: "2xx", label: "2xx 成功" },
                { value: "3xx", label: "3xx 重定向" },
                { value: "4xx", label: "4xx 客户端错误" },
                { value: "5xx", label: "5xx 服务端错误" },
                ...[200, 201, 204, 301, 302, 304, 400, 401, 403, 404, 405, 500, 502, 503].map((c) => ({
                  value: String(c),
                  label: String(c),
                })),
              ]}
              values={filterStatus()}
              onChange={setFilterStatus}
            />
            <label class="flex items-center gap-1.5 text-[12px] text-text-weak cursor-pointer select-none">
              <input
                type="checkbox"
                checked={scopeOnly()}
                onChange={(e) => setScopeOnly(e.currentTarget.checked)}
              />
              仅作用域内
            </label>
            <label class="flex items-center gap-1.5 text-[12px] text-text-weak cursor-pointer select-none">
              <input
                type="checkbox"
                checked={autoRefresh()}
                onChange={(e) => {
                  setAutoRefresh(e.currentTarget.checked)
                  armTimer()
                }}
              />
              自动刷新 (2s)
            </label>
            <label class="flex items-center gap-1.5 text-[12px] text-text-weak cursor-pointer select-none">
              <input
                type="checkbox"
                checked={hideStatic()}
                onChange={(e) => setHideStatic(e.currentTarget.checked)}
              />
              过滤静态文件
            </label>
            <label class="flex items-center gap-1.5 text-[12px] text-text-weak cursor-pointer select-none">
              <input
                type="checkbox"
                checked={paused()}
                onChange={(e) => setPaused(e.currentTarget.checked)}
              />
              暂停滚动
            </label>
            <div class="ml-auto flex items-center gap-2">
              <Show when={pickedCount() > 0}>
                <span class="text-[12px] text-text-weak">已选 {pickedCount()}</span>
                <button
                  type="button"
                  class="flex items-center gap-1 rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[12px] text-text-strong hover:bg-surface-base-hover cursor-pointer"
                  onClick={clearPicked}
                  title="取消选择"
                >
                  清除
                </button>
                <input
                  type="text"
                  placeholder="搜索会话…"
                  value={sessionSearch()}
                  onInput={(e) => setSessionSearch(e.currentTarget.value)}
                  class="rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12px] text-text-strong placeholder:text-text-weaker focus:border-border-strong outline-none w-[140px]"
                />
                <select
                  value={targetSessionID()}
                  onChange={(e) => setTargetSessionID(e.currentTarget.value)}
                  class="rounded-md border border-border-base bg-surface-base px-2 py-1.5 text-[12px] text-text-strong max-w-[180px]"
                  style={{ "color-scheme": "dark" }}
                >
                  <option value="" style={{ background: "#1a1a1a", color: "#e5e5e5" }}>新建会话</option>
                  <For each={filteredSessionOptions()}>
                    {(s) => (
                      <option value={s.id} style={{ background: "#1a1a1a", color: "#e5e5e5" }}>
                        {s.projectName} / {s.title}
                      </option>
                    )}
                  </For>
                </select>
                <input
                  type="text"
                  placeholder="分析指令（例如：重点检测SQL注入）"
                  value={batchInstruction()}
                  onInput={(e) => setBatchInstruction(e.currentTarget.value)}
                  class="rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[12px] text-text-strong placeholder:text-text-weaker focus:border-border-strong outline-none w-[220px]"
                />
                <button
                  type="button"
                  class="flex items-center gap-1 rounded-md bg-surface-brand-base px-2.5 py-1.5 text-[12px] font-medium text-background-base hover:bg-surface-brand-base/85 cursor-pointer transition-colors disabled:opacity-50"
                  disabled={batching()}
                  onClick={ingestPicked}
                  title="把选中的请求批量发送给 proxy-agent"
                >
                  <Icon name="arrow-right" size="small" />
                  {batching() ? "分析中…" : `批量分析 (${pickedCount()})`}
                </button>
                <span class="mx-1 h-4 w-px bg-border-weak-base" />
              </Show>
              <button
                  type="button"
                  class="flex items-center gap-1 rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[12px] text-text-strong hover:bg-surface-base-hover cursor-pointer"
                  onClick={() => void tick(true)}
                >
                  <Icon name="arrow-right" size="small" />
                  立即刷新
                </button>
              <button
                type="button"
                class="flex items-center gap-1 rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[12px] text-text-strong hover:bg-surface-base-hover hover:border-text-danger hover:text-text-danger cursor-pointer transition-colors"
                onClick={clearAll}
              >
                <Icon name="trash" size="small" />
                清空
              </button>
            </div>
          </div>

          {/* Traffic table */}
          <div ref={(el) => (tableScrollRef = el)} class="flex-1 min-h-0 overflow-auto px-6 pb-4 a31-scrollbar proxy-traffic-scroll">
            <table class="w-full text-[12px] border-separate border-spacing-0">
              <thead class="sticky top-0 z-10 bg-background-base">
                <tr class="text-left text-text-weak">
                  <Th class="w-[36px]">
                    <input
                      type="checkbox"
                      class="cursor-pointer"
                      checked={allVisiblePicked()}
                      onChange={toggleAllVisible}
                      title="全选当前可见行"
                      onClick={(e) => e.stopPropagation()}
                    />
                  </Th>
                  <Th class="w-[44px] text-right">#</Th>
                  <Th class="w-[60px]">方法</Th>
                  <Th>主机</Th>
                  <Th class="w-[40%]">路径</Th>
                  <Th class="w-[64px] text-right">状态</Th>
                  <Th class="w-[140px]">类型</Th>
                  <Th class="w-[88px] text-right">大小</Th>
                  <Th class="w-[96px]">时间</Th>
                  <Th class="w-[36px]"></Th>
                </tr>
              </thead>
              <tbody>
                <For each={traffic}>
                  {(row, index) => (
                    <tr
                      classList={{
                        "cursor-pointer transition-colors": true,
                        "hover:bg-surface-base-hover": true,
                        // Pale-green highlight when the response body contains
                        // sensitive info (overridden by the selected state).
                        "bg-emerald-500/10 hover:bg-emerald-500/15":
                          !!row.sensitive?.length && selectedID() !== row.id,
                        "bg-surface-brand-base/10": selectedID() === row.id,
                      }}
                      onClick={() => {
                        const pos = tableScrollRef?.scrollTop ?? 0
                        setSelectedID(row.id)
                        requestAnimationFrame(() => { if (tableScrollRef) tableScrollRef.scrollTop = pos })
                      }}
                    >
                      <Td>
                        <input
                          type="checkbox"
                          class="cursor-pointer"
                          checked={picked().has(row.id)}
                          onChange={() => togglePick(row.id)}
                          onClick={(e) => e.stopPropagation()}
                        />
                      </Td>
                      <Td class="text-right text-text-weaker tabular-nums">{traffic.length - index()}</Td>
                      <Td>
                        <span
                          classList={{
                            "inline-flex items-center justify-center rounded px-1.5 py-0.5 text-[10.5px] font-bold tracking-wide": true,
                            "bg-emerald-500/15 text-emerald-300": row.method === "GET",
                            "bg-sky-500/15 text-sky-300": row.method === "POST",
                            "bg-amber-500/15 text-amber-300": row.method === "PUT" || row.method === "PATCH",
                            "bg-rose-500/15 text-rose-300": row.method === "DELETE",
                            "bg-surface-base text-text-weak":
                              !["GET", "POST", "PUT", "PATCH", "DELETE"].includes(row.method),
                          }}
                        >
                          {row.method}
                        </span>
                      </Td>
                      <Td class="text-text-strong">
                        <span title={`${row.scheme}://${row.host}:${row.port}`}>
                          {row.host}
                          {row.port !== 80 && row.port !== 443 ? `:${row.port}` : ""}
                        </span>
                        <Show when={row.in_scope}>
                          <span class="ml-1 inline-block size-1.5 rounded-full bg-surface-brand-base align-middle" title="作用域内" />
                        </Show>
                      </Td>
                      <Td class="text-text-weak truncate max-w-0">
                        <span class="block truncate" title={row.path + (row.query ? "?" + row.query : "")}>
                          {row.path}
                          <Show when={row.query}>
                            <span class="text-text-weaker">?{row.query}</span>
                          </Show>
                        </span>
                      </Td>
                      <Td class="text-right">
                        <StatusBadge status={row.status} error={!!row.error} />
                      </Td>
                      <Td class="text-text-weak truncate max-w-0">
                        <span class="block truncate" title={row.content_type ?? ""}>
                          {fmtContentType(row.content_type)}
                        </span>
                      </Td>
                      <Td class="text-right text-text-weak tabular-nums">
                        {fmtBytes(row.request_body_size + row.response_body_size)}
                      </Td>
                      <Td class="text-text-weaker tabular-nums">
                        <span class="inline-flex items-center gap-1 align-middle">
                          {new Date(row.time_created).toLocaleTimeString()}
                          <Show when={row.sensitive?.length}>
                            <span
                              class="inline-flex items-center gap-0.5 px-1 py-px rounded bg-rose-500/20 text-rose-400 text-[9.5px] font-medium align-middle"
                              title={`检测到敏感信息: ${row.sensitive!.join("、")}`}
                            >
                              <Icon name="shield-alert" size="small" class="size-2.5" />
                              敏感
                            </span>
                          </Show>
                        </span>
                      </Td>
                      <Td>
                        <Show when={row.ingested}>
                          <Icon name="check-small" size="small" class="text-text-interactive-base" />
                        </Show>
                      </Td>
                    </tr>
                  )}
                </For>
                <Show when={!traffic.length}>
                  <tr>
                    <td colSpan={10} class="px-3 py-12 text-center text-text-weaker">
                      <Show
                        when={isRunning()}
                        fallback={<span>代理未启动 — 配置端口后点击 “启动代理”。</span>}
                      >
                        <Show
                          when={isOffline()}
                          fallback={
                            <span>
                              等待流量 — 把客户端 HTTP / HTTPS 代理指向 {proxyEndpoint()}
                            </span>
                          }
                        >
                          <span>
                            等待流量（离线模式，仅入库）— 把客户端 HTTP / HTTPS 代理指向 {proxyEndpoint()}
                          </span>
                        </Show>
                      </Show>
                    </td>
                  </tr>
                </Show>
              </tbody>
            </table>
          </div>
        </div>

        {/* Detail dock (bottom) — drag the top edge to resize. Two equal
            columns inside: request (left) | response (right). Each column
            owns its own vertical scroll so long bodies never push the
            handle / header off-screen. */}
        <Show when={selectedID()}>
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label="拖动以调整详情面板高度"
            onMouseDown={startDetailResize}
            class="shrink-0 h-1.5 cursor-row-resize bg-border-weak-base/60 hover:bg-surface-brand-base/70 transition-colors"
          />
          <aside
            class="shrink-0 border-t border-border-weak-base bg-surface-raised-base/30 flex flex-col min-h-0"
            style={{ height: `${detailHeight()}px` }}
          >
            <div class="flex-1 min-h-0 flex">
              {/* Request column */}
              <div class="flex-1 min-w-0 min-h-0 flex flex-col">
                <div class="shrink-0 px-3 py-1.5 text-[10.5px] uppercase tracking-wider font-semibold text-text-weak border-b border-border-weak-base/60 bg-surface-base/30 flex items-center justify-between">
                  <span>
                    请求
                    <Show when={detail()?.request_truncated}>
                      <span class="ml-2 text-text-weaker normal-case tracking-normal">(已截断)</span>
                    </Show>
                  </span>
                  <div class="flex items-center gap-1.5">
                    <button
                      type="button"
                      class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-base bg-surface-base hover:bg-surface-base-hover text-[10px] text-text-strong font-medium cursor-pointer transition-colors"
                      onClick={() => void createReplayTabFromDetail()}
                      title="在重放标签中编辑并重放该请求"
                    >
                      <Icon name="arrow-right" size="small" />
                      <span>修改重放</span>
                    </button>
                    <button
                      type="button"
                      class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-base bg-surface-base hover:bg-surface-base-hover text-[10px] text-text-strong font-medium cursor-pointer transition-colors"
                      onClick={async () => {
                        const reqDetail = detail()
                        if (!reqDetail) return
                        await navigator.clipboard.writeText(buildRawRequest(reqDetail))
                        showToast({ variant: "success", title: "请求内容已复制" })
                      }}
                      title="复制完整请求内容"
                    >
                      <Icon name="copy" size="small" />
                      <span>复制</span>
                    </button>
                  </div>
                </div>
                <HttpView
                  text={detail() ? buildRawRequest(detail()!) : "加载中…"}
                  class="flex-1 min-h-0"
                />
              </div>
              {/* Response column */}
              <div class="flex-1 min-w-0 min-h-0 flex flex-col border-l border-border-weak-base">
                <div class="shrink-0 px-3 py-1.5 text-[10.5px] uppercase tracking-wider font-semibold text-text-weak border-b border-border-weak-base/60 bg-surface-base/30 flex items-center justify-between">
                  <span>
                    响应
                    <Show when={detail()?.response_truncated}>
                      <span class="ml-2 text-text-weaker normal-case tracking-normal">(已截断)</span>
                    </Show>
                  </span>
                  <div class="flex items-center gap-1.5">
                    <Show when={detail() && (detail()!.response_headers || detail()!.response_body) && sensitiveCount() > 0}>
                      <button
                        type="button"
                        class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-[10px] text-rose-300 font-medium cursor-pointer transition-colors"
                        onClick={jumpToNextSensitive}
                        title={`跳转到敏感信息上下文 · 共 ${sensitiveCount()} 类命中`}
                      >
                        <Icon name="shield-alert" size="small" />
                        <span>敏感信息</span>
                      </button>
                    </Show>
                    <Show when={detail() && (detail()!.response_headers || detail()!.response_body)}>
                      <button
                        type="button"
                        class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-base bg-surface-base hover:bg-surface-base-hover text-[10px] text-text-strong font-medium cursor-pointer transition-colors"
                        onClick={async () => {
                          const respDetail = detail()
                          if (!respDetail) return
                          await navigator.clipboard.writeText(buildRawResponse(respDetail))
                          showToast({ variant: "success", title: "响应内容已复制" })
                        }}
                        title="复制完整响应内容"
                      >
                        <Icon name="copy" size="small" />
                        <span>复制</span>
                      </button>
                    </Show>
                    <button
                      type="button"
                      class="flex size-5 items-center justify-center rounded hover:bg-surface-base-hover cursor-pointer shrink-0"
                      onClick={() => {
                        setSelectedID(null)
                        void fetchTraffic(true)
                      }}
                      title="关闭"
                    >
                      <Icon name="close-small" size="small" />
                    </button>
                  </div>
                </div>
                <Show
                  when={detail() && (detail()!.response_headers || detail()!.response_body)}
                  fallback={
                    <pre class="flex-1 min-h-0 overflow-auto a31-scrollbar proxy-packet-scroll m-0 px-3 py-2 text-[11.5px] font-mono text-text-weaker">
                      无响应数据
                    </pre>
                  }
                >
                  <HttpView text={buildRawResponse(detail()!)} class="flex-1 min-h-0" highlightSensitive ref={(el) => (responsePreEl = el)} />
                </Show>
              </div>
            </div>
          </aside>
        </Show>
      </div>
      </Show>

      {/* Body — 重放 (Repeater-style, persisted multi-tab) */}
      <Show when={activeView() === "replay"}>
        <div class="flex-1 min-h-0 w-full overflow-hidden flex flex-col">
          {/* Tab bar */}
          <div class="shrink-0 px-4 pt-3 flex items-end gap-1 overflow-x-auto a31-scrollbar border-b border-border-weak-base">
            <For each={replayTabs}>
              {(t) => (
                <div
                  onClick={() => setActiveTabID(t.id)}
                  classList={{
                    "group flex items-center gap-1.5 px-3 py-1.5 rounded-t-md border border-b-0 cursor-pointer text-[12px] whitespace-nowrap transition-colors": true,
                    "bg-surface-raised-base/60 border-border-base text-text-strong": activeTabID() === t.id,
                    "bg-transparent border-transparent text-text-weak hover:text-text-strong hover:bg-surface-base/40": activeTabID() !== t.id,
                  }}
                  title={`${t.method} ${t.host}${t.path}`}
                >
                  <span class="font-medium tabular-nums">{tabLabel(t)}</span>
                  <span class="text-text-weaker max-w-[120px] truncate">{t.host}</span>
                  <button
                    type="button"
                    class="flex size-4 items-center justify-center rounded hover:bg-surface-base-hover opacity-60 group-hover:opacity-100"
                    onClick={(e) => { e.stopPropagation(); void closeReplayTab(t.id) }}
                    title="关闭标签"
                  >
                    <Icon name="close-small" size="small" />
                  </button>
                </div>
              )}
            </For>
            <button
              type="button"
              class="flex size-7 items-center justify-center rounded-md text-text-weak hover:text-text-strong hover:bg-surface-base/60 cursor-pointer shrink-0 mb-1"
              onClick={() => void createBlankReplayTab()}
              title="新建重放标签"
            >
              <Icon name="plus" size="small" />
            </button>
          </div>

          <Show
            when={activeTab()}
            fallback={
              <div class="flex-1 min-h-0 flex flex-col items-center justify-center gap-3 text-text-weaker">
                <span>暂无重放标签</span>
                <button
                  type="button"
                  class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-3 py-1.5 text-[12.5px] font-medium text-text-strong hover:bg-surface-base-hover cursor-pointer transition-colors"
                  onClick={() => void createBlankReplayTab()}
                >
                  <Icon name="plus" size="small" />
                  新建标签
                </button>
                <span class="text-[12px]">或在「代理」中选中一条流量，点击「修改重放」</span>
              </div>
            }
          >
            {/* Action bar */}
            <div class="shrink-0 px-4 py-2 flex items-center gap-2 flex-wrap border-b border-border-weak-base bg-surface-base/20">
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-md bg-surface-brand-base px-3 py-1.5 text-[12.5px] font-medium text-background-base hover:bg-surface-brand-base/85 cursor-pointer transition-colors disabled:opacity-50"
                disabled={replaySending() || replayAnalyzing()}
                onClick={() => void sendReplayTab(false)}
                title="把编辑后的请求发送到上游并查看响应"
              >
                <Icon name="arrow-right" size="small" />
                <span>{replaySending() ? "发送中…" : "发送"}</span>
              </button>
              <label class="flex items-center gap-1.5 text-[12px] text-text-weak select-none">
                <span class="text-text-weaker">分析会话</span>
                <input
                  type="text"
                  placeholder="搜索会话…"
                  value={sessionSearch()}
                  onInput={(e) => setSessionSearch(e.currentTarget.value)}
                  class="rounded-md border border-border-base bg-surface-base px-2 py-1 text-[12px] text-text-strong placeholder:text-text-weaker focus:border-border-strong outline-none w-[120px]"
                />
                <select
                  value={replaySession()}
                  onChange={(e) => setReplaySession(e.currentTarget.value)}
                  class="rounded-md border border-border-base bg-surface-base px-2 py-1 text-[12px] text-text-strong cursor-pointer outline-none focus:border-border-strong max-w-[200px]"
                  style={{ "color-scheme": "dark" }}
                >
                  <option value="" style={{ background: "#1a1a1a", color: "#e5e5e5" }}>新建会话</option>
                  <For each={filteredSessionOptions()}>
                    {(s) => (
                      <option value={s.id} style={{ background: "#1a1a1a", color: "#e5e5e5" }}>
                        {s.projectName} · {s.title}
                      </option>
                    )}
                  </For>
                </select>
              </label>
              <input
                type="text"
                placeholder="补充分析需求（可选）"
                value={replayInstruction()}
                onInput={(e) => setReplayInstruction(e.currentTarget.value)}
                class="rounded-md border border-border-base bg-surface-base px-2 py-1 text-[12px] text-text-strong placeholder:text-text-weaker focus:border-border-strong outline-none w-[180px]"
              />
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base px-3 py-1.5 text-[12.5px] font-medium text-text-strong hover:bg-surface-base-hover cursor-pointer transition-colors disabled:opacity-50"
                disabled={replaySending() || replayAnalyzing()}
                onClick={() => void sendReplayTab(true)}
                title="把编辑后的请求与响应发送给 proxy-agent 分析"
              >
                <Icon name="brain" size="small" />
                <span>{replayAnalyzing() ? "发送中…" : "发送至会话分析"}</span>
              </button>
              <Show when={activeTab()?.status != null}>
                <span class="ml-auto text-[12px] text-text-weak">
                  <span class="text-text-interactive-base font-semibold">{activeTab()!.status}</span>
                  {" · "}{activeTab()!.duration_ms ?? 0} ms · {fmtBytes(activeTab()!.response_body_size ?? 0)}
                  <Show when={activeTab()!.response_truncated}>
                    <span class="text-text-weaker"> (已截断)</span>
                  </Show>
                </span>
              </Show>
            </div>

            {/* Editor | Response */}
            <div class="flex-1 min-h-0 flex">
              {/* Request editor */}
              <div class="flex-1 min-w-0 min-h-0 flex flex-col">
                <div class="shrink-0 px-3 py-1.5 text-[10.5px] uppercase tracking-wider font-semibold text-text-weak border-b border-border-weak-base/60 bg-surface-base/30 flex items-center justify-between">
                  <span>请求（可编辑）</span>
                  <button
                    type="button"
                    class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-base bg-surface-base hover:bg-surface-base-hover text-[10px] text-text-strong font-medium cursor-pointer transition-colors"
                    onClick={async () => {
                      await navigator.clipboard.writeText(replayDraft())
                      showToast({ variant: "success", title: "请求内容已复制" })
                    }}
                    title="复制请求内容"
                  >
                    <Icon name="copy" size="small" />
                    <span>复制</span>
                  </button>
                </div>
                <textarea
                  class="flex-1 min-h-0 w-full resize-none overflow-x-hidden overflow-y-auto a31-scrollbar proxy-packet-scroll m-0 px-3 py-2 text-[11.5px] font-mono text-text-strong bg-surface-base/40 outline-none border-0 focus:bg-surface-base/60 whitespace-pre-wrap break-words select-text"
                  spellcheck={false}
                  value={replayDraft()}
                  onInput={(e) => setReplayDraft(e.currentTarget.value)}
                  onBlur={() => void saveReplayDraft()}
                />
              </div>
              {/* Response viewer */}
              <div class="flex-1 min-w-0 min-h-0 flex flex-col border-l border-border-weak-base">
                <div class="shrink-0 px-3 py-1.5 text-[10.5px] uppercase tracking-wider font-semibold text-text-weak border-b border-border-weak-base/60 bg-surface-base/30 flex items-center justify-between">
                  <span>响应</span>
                  <div class="flex items-center gap-1.5">
                    <Show when={replayResponseText() && replaySensitiveCount() > 0}>
                      <button
                        type="button"
                        class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 text-[10px] text-rose-300 font-medium cursor-pointer transition-colors"
                        onClick={jumpToNextReplaySensitive}
                        title={`跳转到敏感信息上下文 · 共 ${replaySensitiveCount()} 类命中`}
                      >
                        <Icon name="shield-alert" size="small" />
                        <span>敏感信息</span>
                      </button>
                    </Show>
                    <Show when={replayResponseText()}>
                      <button
                        type="button"
                        class="flex items-center gap-1 px-1.5 py-0.5 rounded border border-border-base bg-surface-base hover:bg-surface-base-hover text-[10px] text-text-strong font-medium cursor-pointer transition-colors"
                        onClick={async () => {
                          await navigator.clipboard.writeText(replayResponseText())
                          showToast({ variant: "success", title: "响应内容已复制" })
                        }}
                        title="复制响应内容"
                      >
                        <Icon name="copy" size="small" />
                        <span>复制</span>
                      </button>
                    </Show>
                  </div>
                </div>
                <Show
                  when={replayResponseText()}
                  fallback={
                    <pre class="flex-1 min-h-0 overflow-auto a31-scrollbar proxy-packet-scroll m-0 px-3 py-2 text-[11.5px] font-mono text-text-weaker">
                      尚未重放 — 点击 "发送" 获取响应。
                    </pre>
                  }
                >
                  <HttpView text={replayResponseText()} class="flex-1 min-h-0" highlightSensitive ref={(el) => (replayResponsePreEl = el)} />
                </Show>
              </div>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  )
}

// ── Sub components ─────────────────────────────────────────────────────

function Field(props: { label: string; hint?: string; children: JSX.Element }) {
  return (
    <label class="flex flex-col gap-1">
      <span class="text-[10.5px] uppercase tracking-wider font-medium text-text-weaker">{props.label}</span>
      {props.children}
      <Show when={props.hint}>
        <span class="text-[10.5px] text-text-weaker">{props.hint}</span>
      </Show>
    </label>
  )
}

function Stat(props: { label: string; value: string | number }) {
  return (
    <div class="rounded-md border border-border-weak-base bg-surface-base/40 px-3 py-2">
      <div class="text-[10.5px] uppercase tracking-wider text-text-weaker">{props.label}</div>
      <div class="text-[16px] font-bold text-text-strong tabular-nums mt-0.5">{props.value}</div>
    </div>
  )
}

function SearchBox(props: { icon: "magnifying-glass"; placeholder: string; value: string; onInput: (v: string) => void }) {
  return (
    <div class="relative">
      <span class="absolute left-2 top-1/2 -translate-y-1/2 text-text-weaker pointer-events-none">
        <Icon name={props.icon} size="small" />
      </span>
      <input
        type="text"
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        placeholder={props.placeholder}
        class="rounded-md border border-border-base bg-surface-base pl-7 pr-2 py-1.5 text-[12px] text-text-strong w-[220px] focus:border-border-strong outline-none"
      />
    </div>
  )
}

function Th(props: { children?: JSX.Element; class?: string }) {
  return (
    <th
      classList={{
        "sticky top-0 bg-background-base px-3 py-2 text-[10.5px] uppercase tracking-wider font-medium text-text-weaker border-b border-border-weak-base":
          true,
        [props.class ?? ""]: !!props.class,
      }}
    >
      {props.children}
    </th>
  )
}

function Td(props: { children?: JSX.Element; class?: string }) {
  return (
    <td
      classList={{
        "px-3 py-1.5 border-b border-border-weak-base/40 align-middle": true,
        [props.class ?? ""]: !!props.class,
      }}
    >
      {props.children}
    </td>
  )
}

function ModeToggle(props: {
  mode: Mode
  disabled?: boolean
  onChange: (mode: Mode) => void
}) {
  const Btn = (p: { value: Mode; label: string; hint: string }) => (
    <button
      type="button"
      disabled={props.disabled}
      onClick={() => props.onChange(p.value)}
      title={p.hint}
      classList={{
        "px-2.5 py-1 text-[11.5px] font-medium transition-colors cursor-pointer disabled:opacity-50": true,
        "bg-surface-brand-base text-background-base": props.mode === p.value,
        "bg-transparent text-text-weak hover:bg-surface-base-hover hover:text-text-strong": props.mode !== p.value,
      }}
    >
      {p.label}
    </button>
  )
  return (
    <div
      class="inline-flex items-center rounded-md border border-border-base bg-surface-base overflow-hidden"
      role="group"
      aria-label="抓包模式"
    >
      <Btn value="realtime" label="实时" hint="每个请求入库后立即喂给 proxy-agent" />
      <span class="h-4 w-px bg-border-base" />
      <Btn value="offline" label="离线录制" hint="只入库不调用 agent；表格选中后手动批量分析" />
    </div>
  )
}

function StatusBadge(props: { status: number | null; error: boolean }) {
  if (props.error || props.status == null) {
    return <span class="text-rose-400 tabular-nums">ERR</span>
  }
  const s = props.status
  const cls =
    s >= 500
      ? "text-rose-400"
      : s >= 400
        ? "text-amber-400"
        : s >= 300
          ? "text-sky-400"
          : "text-emerald-400"
  return <span classList={{ "tabular-nums": true, [cls]: true }}>{s}</span>
}

// ── HttpView: highlighted + pretty-printed HTTP viewer ───────────────
// Renders a raw HTTP message string with:
//   • Request-line / status-line highlighted
//   • Header names in muted color, values in normal text, auth tokens dimmed
//   • Query-string parameters key=value coloring
//   • JSON bodies pretty-printed and syntax-highlighted
//   • Long lines word-wrapped (no horizontal scroll bleed)
function HttpView(props: { text: string; class?: string; highlightSensitive?: boolean; ref?: (el: HTMLPreElement) => void }) {
  const rendered = () => {
    const html = renderHttp(props.text)
    return props.highlightSensitive ? highlightSensitive(html) : html
  }
  return (
    <pre
      ref={props.ref}
      class={`flex-1 min-h-0 overflow-auto a31-scrollbar proxy-packet-scroll m-0 px-3 py-2 text-[11.5px] font-mono whitespace-pre-wrap break-words select-text ${props.class ?? ""}`}
      // eslint-disable-next-line solid/no-innerhtml
      innerHTML={rendered()}
    />
  )
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;")
}

// Try to pretty-print + syntax-highlight a JSON string.
function renderJson(raw: string): string {
  let parsed: unknown
  try { parsed = JSON.parse(raw) } catch { return `<span class="text-text-strong">${esc(raw)}</span>` }
  const pretty = JSON.stringify(parsed, null, 2)
  // Simple regex-based JSON coloring. Handles the common pretty-printed form.
  const colored = pretty.replace(
    /("(?:[^"\\]|\\.)*")(\s*:)?|(\btrue\b|\bfalse\b|\bnull\b)|(-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/g,
    (m, str, colon, kw, num) => {
      if (str && colon) return `<span class="text-sky-300">${esc(str)}</span>${esc(colon)}`   // key
      if (str)          return `<span class="text-emerald-300">${esc(str)}</span>`              // string value
      if (kw)           return `<span class="text-purple-300">${esc(kw)}</span>`               // boolean/null
      if (num !== undefined) return `<span class="text-amber-300">${esc(num)}</span>`           // number
      return esc(m)
    }
  )
  return colored
}

// ─── Sensitive-info highlighting ────────────────────────────────────────
// Mirrors the backend DETECT_PATTERNS in proxy/extractor.ts: response packets
// flagged as containing sensitive data get the matched fragments wrapped in a
// yellow <mark> so operators can spot them at a glance. We post-process the
// already-rendered HTML so the existing JSON / header coloring is preserved.
const HIGHLIGHT_CLASS = "bg-yellow-400/25 text-yellow-100 font-semibold rounded px-0.5"
// Marker attribute used by the "敏感信息" jump button to locate matches in DOM.
const HIGHLIGHT_ATTR = `data-sensitive="1"`

const SENSITIVE_VALUE_PATTERNS: RegExp[] = [
  // JWT
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
  // AWS Access Key
  /\bAKIA[0-9A-Z]{16}\b/g,
  // Google API Key
  /\bAIza[0-9A-Za-z_-]{35}\b/g,
  // GitHub PAT
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  // Slack token
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  // OpenAI key
  /\bsk-[A-Za-z0-9]{20,}\b/g,
  // Private key block
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  // Email
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  // China mobile
  /(?<!\d)1[3-9]\d{9}(?!\d)/g,
  // China ID card
  /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dxX](?!\d)/g,
]

// Field names whose *value* is treated as sensitive even when the value alone
// looks innocuous (e.g. short passwords, opaque tokens). Match is case-
// insensitive against the key string.
const SENSITIVE_KEY_SET = new Set([
  "password", "passwd", "pwd",
  "secret", "secret_key", "secretkey",
  "api_key", "apikey", "api-key",
  "access_token", "accesstoken", "access-token",
  "refresh_token", "refreshtoken", "refresh-token",
  "private_key", "privatekey", "private-key",
  "token", "auth",
])

function decodeEntities(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
}

function wrapValueMatches(escapedText: string): string {
  if (!escapedText) return escapedText
  const decoded = decodeEntities(escapedText)
  type Range = [number, number]
  const ranges: Range[] = []
  for (const re of SENSITIVE_VALUE_PATTERNS) {
    re.lastIndex = 0
    let m: RegExpExecArray | null
    while ((m = re.exec(decoded))) {
      if (m[0].length === 0) { re.lastIndex++; continue }
      ranges.push([m.index, m.index + m[0].length])
    }
  }
  if (ranges.length === 0) return escapedText
  ranges.sort((a, b) => a[0] - b[0])
  const merged: Range[] = []
  for (const [s, e] of ranges) {
    const last = merged[merged.length - 1]
    if (last && s <= last[1]) last[1] = Math.max(last[1], e)
    else merged.push([s, e])
  }
  let out = ""
  let cursor = 0
  for (const [s, e] of merged) {
    if (cursor < s) out += esc(decoded.slice(cursor, s))
    out += `<mark ${HIGHLIGHT_ATTR} class="${HIGHLIGHT_CLASS}">${esc(decoded.slice(s, e))}</mark>`
    cursor = e
  }
  if (cursor < decoded.length) out += esc(decoded.slice(cursor))
  return out
}

function highlightSensitive(html: string): string {
  if (!html) return html

  // Pass 1: wrap pattern matches inside text segments, preserving tags. JSON
  // string values, header values, plain-text bodies are all single text nodes
  // after rendering, so this catches JWT / API keys / PII embedded anywhere.
  let out = html.replace(/(<[^>]*>)|([^<]+)/g, (_m, tag: string | undefined, text: string | undefined) => {
    if (tag) return tag
    return wrapValueMatches(text ?? "")
  })

  // Pass 2: JSON labeled fields. renderJson emits:
  //   <span class="text-sky-300">&quot;password&quot;</span>: <span class="text-emerald-300">&quot;secret&quot;</span>
  // For sensitive key names, wrap the value span so the value (which alone
  // looks like an arbitrary string) still gets highlighted.
  out = out.replace(
    /<span class="text-sky-300">&quot;([A-Za-z][A-Za-z0-9_-]*)&quot;<\/span>(\s*:\s*)(<span class="text-emerald-300">[\s\S]*?<\/span>)/g,
    (m, key: string, sep: string, valSpan: string) => {
      if (!SENSITIVE_KEY_SET.has(key.toLowerCase())) return m
      return `<span class="text-sky-300">&quot;${esc(key)}&quot;</span>${sep}<mark ${HIGHLIGHT_ATTR} class="${HIGHLIGHT_CLASS}">${valSpan}</mark>`
    },
  )

  // Pass 3: URL-encoded form / query labeled fields. renderQuery emits:
  //   <span class="text-sky-300">key</span><span class="text-text-weaker">=</span><span class="text-emerald-300">value</span>
  out = out.replace(
    /<span class="text-sky-300">([A-Za-z0-9._%+-]+)<\/span><span class="text-text-weaker">=<\/span>(<span class="text-emerald-300">[^<]*<\/span>)/g,
    (m, key: string, valSpan: string) => {
      if (!SENSITIVE_KEY_SET.has(key.toLowerCase())) return m
      return `<span class="text-sky-300">${esc(key)}</span><span class="text-text-weaker">=</span><mark ${HIGHLIGHT_ATTR} class="${HIGHLIGHT_CLASS}">${valSpan}</mark>`
    },
  )

  return out
}

// Highlight query-string parameters.
function renderQuery(qs: string): string {
  return qs.split("&").map((part) => {
    const eq = part.indexOf("=")
    if (eq === -1) return `<span class="text-amber-300">${esc(part)}</span>`
    const k = part.slice(0, eq)
    const v = part.slice(eq + 1)
    return `<span class="text-sky-300">${esc(k)}</span><span class="text-text-weaker">=</span><span class="text-emerald-300">${esc(v)}</span>`
  }).join(`<span class="text-text-weaker">&amp;</span>`)
}

// Color a header value: dim long opaque tokens (auth/bearer), leave rest normal.
function renderHeaderValue(name: string, value: string): string {
  const lc = name.toLowerCase()
  if ((lc === "authorization" || lc === "cookie" || lc === "set-cookie" || lc === "proxy-authorization")) {
    // Show first word (scheme / name) strong, rest dimmed.
    const spaceIdx = value.search(/\s/)
    if (spaceIdx > 0) {
      const scheme = esc(value.slice(0, spaceIdx))
      const rest   = esc(value.slice(spaceIdx))
      return `<span class="text-amber-200">${scheme}</span><span class="text-text-weaker">${rest}</span>`
    }
    return `<span class="text-text-weaker">${esc(value)}</span>`
  }
  return `<span class="text-text-strong">${esc(value)}</span>`
}

function renderHttp(raw: string): string {
  if (!raw) return ""
  // Normalise line endings.
  const text = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n")
  // Split head from body at the first blank line.
  const blankIdx = text.indexOf("\n\n")
  const headPart = blankIdx === -1 ? text : text.slice(0, blankIdx)
  const bodyPart = blankIdx === -1 ? "" : text.slice(blankIdx + 2)

  const lines = headPart.split("\n")
  const parts: string[] = []

  // First line: request/status line — highlight method / status code / path.
  const first = lines[0] ?? ""
  // Request line: METHOD /path?q HTTP/x.x
  const reqM = /^([A-Z]+)\s+(\S+)\s+(HTTP\/[\d.]+)$/.exec(first)
  // Status line: HTTP/x.x STATUS_CODE reason
  const statusM = /^(HTTP\/[\d.]+)\s+(\d{3})\s*(.*)$/.exec(first)
  if (reqM) {
    const [, method, target, proto] = reqM
    // Split path from query string for coloring.
    const qIdx = target.indexOf("?")
    const path = qIdx === -1 ? target : target.slice(0, qIdx)
    const qs   = qIdx === -1 ? "" : target.slice(qIdx + 1)
    const methodColor = method === "GET" ? "text-emerald-400"
      : method === "POST"   ? "text-amber-400"
      : method === "PUT"    ? "text-sky-400"
      : method === "DELETE" ? "text-rose-400"
      : method === "PATCH"  ? "text-purple-400"
      : "text-text-interactive-base"
    const pathHtml = `<span class="text-text-strong">${esc(path)}</span>`
    const qsHtml   = qs ? `<span class="text-text-weaker">?</span>${renderQuery(qs)}` : ""
    parts.push(
      `<span class="font-bold ${methodColor}">${esc(method)}</span> ${pathHtml}${qsHtml} <span class="text-text-weaker">${esc(proto)}</span>`
    )
  } else if (statusM) {
    const [, proto, code, reason] = statusM
    const n = Number(code)
    const codeColor = n >= 500 ? "text-rose-400" : n >= 400 ? "text-amber-400" : n >= 300 ? "text-sky-400" : "text-emerald-400"
    parts.push(
      `<span class="text-text-weaker">${esc(proto)}</span> <span class="font-bold ${codeColor}">${esc(code)}</span> <span class="text-text-weak">${esc(reason)}</span>`
    )
  } else {
    parts.push(`<span class="text-text-strong">${esc(first)}</span>`)
  }

  // Header lines.
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i]
    if (!line.trim()) { parts.push(""); continue }
    const colonIdx = line.indexOf(":")
    if (colonIdx === -1) { parts.push(`<span class="text-text-strong">${esc(line)}</span>`); continue }
    const name = line.slice(0, colonIdx)
    const value = line.slice(colonIdx + 1).trimStart()
    parts.push(
      `<span class="text-text-weaker">${esc(name)}</span><span class="text-text-weaker">: </span>${renderHeaderValue(name, value)}`
    )
  }

  // Body.
  if (bodyPart.trim()) {
    parts.push("") // blank separator
    const trimmed = bodyPart.trim()
    // Detect JSON: starts with { or [ (ignoring whitespace).
    if (/^\s*[{\[]/.test(trimmed)) {
      parts.push(renderJson(trimmed))
    } else if (/^\s*[a-zA-Z0-9_%+.-]+=/.test(trimmed)) {
      // URL-encoded form body — highlight like query string.
      parts.push(renderQuery(trimmed.replace(/\n/g, "&")))
    } else {
      parts.push(`<span class="text-text-strong">${esc(bodyPart)}</span>`)
    }
  }

  return parts.join("\n")
}

function fmtBytes(n: number): string {
  if (!n) return "0"
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(1)} MB`
}

// Display only the mime type, dropping charset/boundary params and whitespace.
// e.g. "application/json; charset=UTF-8" → "application/json"
function fmtContentType(ct: string | null): string {
  if (!ct) return "-"
  return ct.split(";")[0].trim() || "-"
}

function buildRawRequest(row: TrafficDetail): string {
  const target = `${row.path}${row.query ? "?" + row.query : ""}` || "/"
  const lines: string[] = [`${row.method} ${target} HTTP/1.1`]
  const headers = row.request_headers ?? {}
  if (!Object.keys(headers).some((k) => k.toLowerCase() === "host")) {
    const defaultPort = row.scheme === "https" ? 443 : 80
    const hostHeader = row.port && row.port !== defaultPort ? `${row.host}:${row.port}` : row.host
    lines.push(`Host: ${hostHeader}`)
  }
  for (const [k, v] of Object.entries(headers)) lines.push(`${k}: ${v}`)
  lines.push("")
  if (row.request_body) lines.push(row.request_body)
  return lines.join("\r\n")
}

function buildRawResponse(row: TrafficDetail): string {
  const status = row.status ?? 0
  const lines: string[] = [`HTTP/1.1 ${status} ${statusText(status)}`.trimEnd()]
  for (const [k, v] of Object.entries(row.response_headers ?? {})) lines.push(`${k}: ${v}`)
  lines.push("")
  if (row.response_body) lines.push(row.response_body)
  return lines.join("\r\n")
}

function statusText(s: number): string {
  const map: Record<number, string> = {
    200: "OK", 201: "Created", 204: "No Content",
    301: "Moved Permanently", 302: "Found", 304: "Not Modified",
    400: "Bad Request", 401: "Unauthorized", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed",
    500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable", 504: "Gateway Timeout",
  }
  return map[s] ?? ""
}
