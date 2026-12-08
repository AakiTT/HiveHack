import { createEffect, createMemo, createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useNavigate } from "@solidjs/router"
import { Icon } from "@hivehack-io/ui/icon"
import { showToast } from "@hivehack-io/ui/toast"
import { base64Encode } from "@hivehack-io/util/encode"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLayout } from "@/context/layout"
import { isRootVisibleSession } from "./layout/helpers"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"
import { Persist, persisted } from "@/utils/persist"

type SessionInfo = {
  id: string
  parentID?: string
  title?: string | null
  directory?: string | null
  time: { created: number; updated: number }
}

type HackbrowserPhase = "starting" | "crawling" | "paused" | "completed" | "failed"

type HackbrowserInfo = {
  sessionID: string
  phase: HackbrowserPhase
  target: string
  startedAt: number
  endedAt?: number
  pagesExplored: number
  capturedEndpoints: number
  errors: string[]
  lastEvent?: string
}

type StatusMap = Record<string, HackbrowserInfo>

type RequestRow = {
  id: string
  method: string
  normalized_path: string
  status: "queued" | "processing" | "processed"
  response_status?: number
  time: { created: number; updated: number }
}

const REFRESH_MS = 1000
// Cap on the "已捕获请求" preview list. Distinct from the per-task capture
// limit (`maxRequests`) configured in the launch form — that one belongs to
// each running task and triggers an automatic kill when reached.
const RECENT_PREVIEW_LIMIT = 25
const DEFAULT_MAX_REQUESTS = 50

const PHASE_LABEL: Record<HackbrowserPhase, string> = {
  starting: "启动中",
  crawling: "爬取中",
  paused: "已暂停",
  completed: "已完成",
  failed: "失败",
}

// Pill badge styling (status chip at the top of each card).
const PHASE_TONE: Record<HackbrowserPhase, string> = {
  starting: "bg-amber-500/15 text-amber-300 border-amber-500/30",
  crawling: "bg-emerald-500/15 text-emerald-300 border-emerald-500/30",
  paused: "bg-violet-500/15 text-violet-300 border-violet-500/30",
  completed: "bg-sky-500/15 text-sky-300 border-sky-500/30",
  failed: "bg-rose-500/15 text-rose-300 border-rose-500/30",
}

// Card-wide tint per phase: a narrow colored left rail + a faint surface
// tint so operators can spot which cards are still running vs done vs
// failed at a glance even before reading the chip. Kept intentionally
// subtle (10% alpha on the tint) so the selection highlight below can
// stack on top without fighting the phase color.
const PHASE_CARD: Record<HackbrowserPhase, { rail: string; tint: string }> = {
  starting: { rail: "bg-amber-400", tint: "bg-amber-500/[0.06]" },
  crawling: { rail: "bg-emerald-400", tint: "bg-emerald-500/[0.06]" },
  paused: { rail: "bg-violet-400", tint: "bg-violet-500/[0.06]" },
  completed: { rail: "bg-sky-400", tint: "bg-sky-500/[0.06]" },
  failed: { rail: "bg-rose-400", tint: "bg-rose-500/[0.06]" },
}

export default function HackbrowserPage() {
  const sdk = useGlobalSDK()
  const sync = useGlobalSync()
  const server = useServer()
  const navigate = useNavigate()
  const layout = useLayout()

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
  const [statusMap, setStatusMap] = createStore<StatusMap>({})
  const [sessions, setSessions] = createSignal<SessionInfo[]>([])
  // The page now always allocates a fresh project + session per launch, so
  // there is no longer a session dropdown. Operators run multiple tasks in
  // parallel — each click of「启动新任务」produces an independent backend
  // session that the status panel surfaces as its own card. `sessions` is
  // still fetched (used by "打开会话" deep-links from a run card).

  // Form fields are persisted so navigating to another menu and back, or
  // even fully restarting the desktop app, restores exactly what the
  // operator was about to launch. The keep-alive in app.tsx already
  // preserves DOM state across menu switches; this is a belt-and-
  // suspenders second layer that also survives reloads.
  // mode = "new":      every launch creates a brand-new project (named after
  //                    the target host) AND a fresh root session under it.
  //                    This is now the default — operators told us they
  //                    expect each crawl to be isolated by default.
  // mode = "existing": pick a session that already exists in the sidebar
  //                    and run hackbrowser against it (no project / session
  //                    creation). Mirrors HiveHack TUI when the operator
  //                    runs `hackbrowser` inside a session that already has
  //                    a directory + root session.
  const [form, setForm] = persisted(
    Persist.global("hackbrowser.form.v2"),
    createStore({
      mode: "new" as "new" | "existing",
      target: "https://",
      // Optional override of the auto-generated project name (mode="new").
      // Empty = derive from URL hostname + short timestamp.
      projectName: "",
      // Project directory selected when mode="existing".
      directory: "",
      // Existing root session ID inside `directory` to reuse (mode="existing").
      existingSessionID: "",
      credentialsRaw: "",
      scopeRaw: "",
      excludeRaw: "",
      steps: 50,
      maxRequests: DEFAULT_MAX_REQUESTS,
      headless: false,
    }),
  )

  // sessionID → maxRequests cap, persisted. The polling loop reads this to
  // decide whether to auto-kill a task that has captured enough endpoints.
  // We persist so the cap survives reloads while the backend task is still
  // alive on the sidecar.
  const [taskCaps, setTaskCaps] = persisted(
    Persist.global("hackbrowser.taskCaps.v1"),
    createStore({} as Record<string, number>),
  )
  const [taskDirs, setTaskDirs] = persisted(
    Persist.global("hackbrowser.taskDirs.v1"),
    createStore({} as Record<string, string>),
  )

  // SessionIDs we've already auto-killed for hitting their cap. Prevents the
  // polling loop from re-firing kill / re-toasting every second while the
  // backend takes a moment to flip phase to "completed" / "failed".
  const autoKilled = new Set<string>()

  const [busy, setBusy] = createSignal<boolean>(false)
  const [stoppingFor, setStoppingFor] = createSignal<string>("")
  const [lastError, setLastError] = createSignal<string>("")
  // Last started task's sessionID — used to scope the "已捕获请求" preview
  // list to the most recently launched task without forcing the operator to
  // pick a session manually.
  const [previewSessionID, setPreviewSessionID] = createSignal<string>("")
  const [recentRequests, setRecentRequests] = createSignal<RequestRow[]>([])
  const [clearing, setClearing] = createSignal<boolean>(false)

  // ── Polling ────────────────────────────────────────────────────────────
  const refetchStatus = async () => {
    const r = await fetch(`${apiBase()}/session/hackbrowser/status`, { headers: headers() })
    if (!r.ok) return
    const next = (await r.json()) as StatusMap
    // IMPORTANT: reconcile without `merge: true`. With `merge: true` solid's
    // reconciler only updates fields on keys that already exist in the store
    // and refuses to add brand-new keys. That was the reason "运行中的任务"
    // always stuck on the first task: the second / third parallel crawl
    // appeared in the backend map, the fetch returned all of them, but the
    // store kept dropping the new sessionID keys silently. `key: "sessionID"`
    // tells the reconciler to diff by sessionID (cheap & accurate) while
    // still allowing additions and deletions on each poll cycle.
    setStatusMap(reconcile(next, { key: "sessionID" }))
  }

  const refetchRequests = async () => {
    // Preview list is scoped to whichever task was launched most recently.
    // Operators running 3-4 crawls in parallel get the freshest stream at
    // the bottom of the page; per-task counters on the right keep the
    // overall progress legible.
    const sid = previewSessionID()
    if (!sid) {
      setRecentRequests([])
      return
    }

    const q = taskDirs[sid] ? `?directory=${encodeURIComponent(taskDirs[sid])}` : ""
    const r = await fetch(`${apiBase()}/session/${encodeURIComponent(sid)}/request${q}`, { headers: headers() })
    if (!r.ok) return
    const list = (await r.json()) as RequestRow[]
    list.sort((a, b) => b.time.created - a.time.created)
    setRecentRequests(list.slice(0, RECENT_PREVIEW_LIMIT))
  }

  const refetchSessions = async () => {
    // Pull a generous slice so a busy project with 30+ sessions still
    // populates the dropdown. The server caps the result internally; this
    // is just our hint.
    const r = await fetch(`${apiBase()}/session?limit=500&roots=true`, { headers: headers() })
    if (!r.ok) return
    const list = (await r.json()) as SessionInfo[]
    setSessions(list)
  }

  // Available projects to launch a crawl under. Sourced from the layout
  // context's already-opened project list — the same set the operator sees
  // in the left sidebar. Reactive so picking a project in the sidebar
  // immediately shows up in this page's dropdown.
  const projectList = createMemo(() => layout.projects.list())

  // Resolve which directory the "已有会话" dropdown should mirror. Falls
  // back to the first opened project so the dropdown is never blank when a
  // project is available. Synced into form.directory via the effect below.
  const resolvedDir = createMemo(() => {
    if (form.mode !== "existing") return ""
    const projects = projectList()
    if (!projects.length) return ""
    if (form.directory && projects.some((p) => p.worktree === form.directory)) return form.directory
    return projects[0]?.worktree ?? ""
  })

  createEffect(() => {
    const dir = resolvedDir()
    if (!dir) return
    if (dir !== form.directory) {
      setForm("directory", dir)
      setForm("existingSessionID", "")
    }
  })

  // Read directly from the same globalSync child store the sidebar and
  // tasks page use, then apply isRootVisibleSession so all three surfaces
  // show the EXACT same set of sessions (no more stale archived entries
  // sneaking into the dropdown).
  const projectSessions = createMemo<SessionInfo[]>(() => {
    const dir = resolvedDir()
    if (!dir) return []
    const [store] = sync.child(dir, { bootstrap: true })
    const list = store.session ?? []
    return list.filter((s) => isRootVisibleSession(s, dir)) as SessionInfo[]
  })

  createEffect(() => {
    if (form.mode !== "existing") return
    if (!form.existingSessionID) return
    if (projectSessions().some((s) => s.id === form.existingSessionID)) return
    setForm("existingSessionID", "")
  })

  const sessionsForSelectedDir = createMemo(() => {
    if (form.mode !== "existing") return []
    return projectSessions()
  })

  // Create a fresh project on the backend named after the target host (or
  // an explicit override). The TUI's hackbrowser-launcher does the same
  // thing when invoked outside any project. Returns the new directory so
  // we can immediately spawn a root session under it.
  const createNewProject = async (url: string, override: string): Promise<string | undefined> => {
    const hostname = (() => {
      try {
        return new URL(url).hostname
      } catch {
        return "hackbrowser"
      }
    })()
    // Project names must be unique per backend, so always suffix with a
    // short timestamp when auto-naming. If the operator typed an explicit
    // name we trust it as-is and surface a clearer error if it collides.
    const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(2, 12)
    const name = (override.trim() || `${hostname}-${stamp}`).replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 60)
    if (!name) {
      showToast({ variant: "error", title: "项目名无效", description: "请检查目标 URL 或自定义项目名。" })
      return undefined
    }
    const conn = server.current
    const h: Record<string, string> = { "Content-Type": "application/json", Accept: "application/json" }
    if (conn?.http.password) {
      h.Authorization = basicAuth(conn.http.username ?? "hivehack", conn.http.password)
    }
    try {
      const res = await fetch(`${apiBase()}/project/create`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ name }),
      })
      const data = (await res.json().catch(() => null)) as
        | { directory: string; name: string }
        | { errors?: Array<{ message?: string }> }
        | null
      if (!res.ok) {
        const msg =
          (data && "errors" in data && data.errors?.[0]?.message) ||
          (res.status === 400 ? "项目名不合法或已存在" : `创建项目失败 (${res.status})`)
        showToast({ variant: "error", title: "创建项目失败", description: msg })
        return undefined
      }
      if (!data || !("directory" in data)) {
        showToast({ variant: "error", title: "创建项目失败", description: "返回数据格式异常" })
        return undefined
      }
      // Surface the new project in the sidebar right away.
      layout.projects.open(data.directory)
      return data.directory
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showToast({ variant: "error", title: "创建项目失败", description: msg })
      return undefined
    }
  }

  // Create a fresh root session under the chosen project directory and use
  // it for the next crawl. Mirrors the HiveHack TUI's home.tsx logic:
  // the project itself is NOT (re)created — we just append a new root
  // session titled `浏览器爬虫 - <host>` to whichever project the
  // operator selected. Multiple parallel tasks therefore appear as
  // sibling root sessions under the same project, identical to launching
  // hackbrowser repeatedly from the TUI inside one cwd.
  const createSessionUnder = async (
    dir: string,
    url: string,
  ): Promise<{ sessionID: string; directory: string } | undefined> => {
    try {
      const client = sdk.createClient({ directory: dir, throwOnError: true })
      const hostname = (() => {
        try {
          return new URL(url).hostname
        } catch {
          return url
        }
      })()
      const created = await client.session.create({ title: `浏览器爬虫 - ${hostname}` })
      const sess = created.data
      if (!sess) throw new Error("会话创建返回为空")
      // Ensure the project is opened in the sidebar so the operator can
      // immediately jump into the running session from a task card.
      layout.projects.open(dir)
      await refetchSessions()
      return { sessionID: sess.id, directory: dir }
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showToast({
        variant: "error",
        title: "创建会话失败",
        description: msg,
      })
      return undefined
    }
  }

  // Enforce per-task capture caps. Runs every poll cycle; for any active
  // task whose backend-reported `capturedEndpoints` has reached its
  // configured cap, hit /hackbrowser/kill once and toast the operator.
  // The autoKilled set prevents repeated kill calls while the backend is
  // still transitioning phase.
  const enforceCaps = async () => {
    for (const info of Object.values(statusMap)) {
      const cap = taskCaps[info.sessionID]
      if (!cap || cap <= 0) continue
      if (info.phase !== "starting" && info.phase !== "crawling") continue
      if (info.capturedEndpoints < cap) continue
      if (autoKilled.has(info.sessionID)) continue
      autoKilled.add(info.sessionID)
      try {
        await fetch(`${apiBase()}/session/${encodeURIComponent(info.sessionID)}/hackbrowser/kill`, {
          method: "POST",
          headers: headers(),
        })
        showToast({
          variant: "success",
          title: "已达到捕获上限",
          description: `任务 ${info.sessionID.slice(0, 8)}… 已捕获 ${info.capturedEndpoints} 个请求（上限 ${cap}），已自动停止。`,
        })
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e)
        showToast({ variant: "error", title: "自动停止失败", description: msg })
        // Allow a retry on the next poll cycle if the kill request itself
        // failed mid-flight.
        autoKilled.delete(info.sessionID)
      }
    }
  }

  refetchStatus()
  void refetchSessions()
  refetchRequests()
  const timer = setInterval(() => {
    refetchStatus().then(enforceCaps)
    refetchRequests()
  }, REFRESH_MS)
  onCleanup(() => clearInterval(timer))

  // ── Derived ────────────────────────────────────────────────────────────
  const activeRuns = createMemo(() => {
    return Object.values(statusMap).sort((a, b) => b.startedAt - a.startedAt)
  })

  // ── Actions ────────────────────────────────────────────────────────────
  const splitList = (raw: string): string[] => {
    return raw
      .split(/[\n,]/g)
      .map((s) => s.trim())
      .filter(Boolean)
  }

  const launch = async () => {
    if (busy()) return
    setLastError("")
    const url = form.target.trim()
    if (!url) {
      setLastError("请填写目标 URL")
      return
    }
    try {
      new URL(url)
    } catch {
      setLastError("目标 URL 格式无效")
      return
    }
    const cap = Math.max(1, Math.min(10000, Number(form.maxRequests) || DEFAULT_MAX_REQUESTS))

    const credentials = splitList(form.credentialsRaw)
    const scope = splitList(form.scopeRaw)
    const exclude = splitList(form.excludeRaw)

    setBusy(true)
    try {
      // Resolve { sessionID, directory } depending on the launch mode.
      //
      // mode="new":      provision a brand-new project (named after the
      //                  target host) and a fresh root session under it.
      //                  This is the default — every crawl is isolated.
      //
      // mode="existing": reuse the operator's explicit project + session
      //                  pick. No project / session creation; hackbrowser
      //                  attaches to the chosen root session and starts.
      //                  The session itself is identified by ID + the
      //                  project directory it lives in.
      let resolved: { sessionID: string; directory: string } | undefined
      if (form.mode === "existing") {
        const projects = projectList()
        const dir = form.directory
        if (!dir || !projects.some((p) => p.worktree === dir)) {
          setLastError("请选择一个已打开的项目。")
          return
        }
        const sid = form.existingSessionID
        if (!sid) {
          setLastError("请选择该项目下的一个已有会话。")
          return
        }
        // Sanity-check that the session still exists (it might have been
        // deleted in another tab between selection and click).
        const meta = projectSessions().find((s) => s.id === sid)
        if (!meta) {
          setLastError("所选会话不存在或已被删除，请重新选择。")
          return
        }
        resolved = { sessionID: sid, directory: dir }
      } else {
        const dir = await createNewProject(url, form.projectName)
        if (!dir) {
          setLastError("创建项目失败。")
          return
        }
        const created = await createSessionUnder(dir, url)
        if (!created) {
          setLastError("创建会话失败。")
          return
        }
        resolved = created
      }

      const created = resolved
      const sid = created.sessionID

      const r = await fetch(`${apiBase()}/session/${encodeURIComponent(sid)}/hackbrowser/launch?directory=${encodeURIComponent(created.directory)}`, {
        method: "POST",
        headers: headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({
          target: url,
          credentials: credentials.length ? credentials : undefined,
          scope: scope.length ? scope : undefined,
          exclude: exclude.length ? exclude : undefined,
          steps: form.steps,
          headless: credentials.length > 0 ? false : form.headless,
        }),
      })
      if (!r.ok) {
        const text = await r.text().catch(() => "")
        showToast({ variant: "error", title: "启动失败", description: text || `HTTP ${r.status}` })
        setLastError(text || `HTTP ${r.status}`)
        return
      }
      const data = (await r.json()) as { sessionID: string; started: boolean; message: string }
      // Record the cap BEFORE the first poll cycle, otherwise enforceCaps
      // could miss tasks that hit the limit immediately on a tiny site.
      setTaskCaps(sid, cap)
      setTaskDirs(sid, created.directory)
      autoKilled.delete(sid)
      setPreviewSessionID(sid)
      showToast({
        variant: data.started ? "success" : "default",
        title: data.started ? "已启动新任务" : "未启动",
        description: data.message,
      })
      refetchStatus()
      refetchRequests()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showToast({ variant: "error", title: "启动失败", description: msg })
      setLastError(msg)
    } finally {
      setBusy(false)
    }
  }

  const clearRequests = async () => {
    const sid = previewSessionID()
    if (!sid) return
    if (!confirm("确认清空当前预览会话的所有已捕获请求？该操作不可恢复。")) return
    setClearing(true)
    try {
      const q = taskDirs[sid] ? `?directory=${encodeURIComponent(taskDirs[sid])}` : ""
      const r = await fetch(`${apiBase()}/session/${encodeURIComponent(sid)}/request${q}`, {
        method: "DELETE",
        headers: headers(),
      })
      if (!r.ok) {
        showToast({ variant: "error", title: "清空失败", description: `HTTP ${r.status}` })
        return
      }
      const data = (await r.json().catch(() => ({ removed: 0 }))) as { removed: number }
      showToast({
        variant: "success",
        title: "已清空",
        description: `共删除 ${data.removed} 条捕获请求。`,
      })
      setRecentRequests([])
      refetchRequests()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showToast({ variant: "error", title: "清空失败", description: msg })
    } finally {
      setClearing(false)
    }
  }

  const openSession = (sid: string) => {
    const meta = sessions().find((s) => s.id === sid)
    const dir = meta?.directory ?? taskDirs[sid]
    if (!dir) {
      showToast({
        variant: "error",
        title: "无法打开会话",
        description: "未找到该会话对应的项目目录。请先在主页选择项目。",
      })
      return
    }
    layout.projects.open(dir)
    navigate(`/${base64Encode(dir)}/session/${sid}`)
  }

  const callRunAction = async (
    sid: string,
    action: "pause" | "resume" | "kill",
    labels: { busy: string; ok: string; noop: string; description: { ok: string; noop: string } },
  ) => {
    setStoppingFor(`${sid}:${action}`)
    try {
      const r = await fetch(`${apiBase()}/session/${encodeURIComponent(sid)}/hackbrowser/${action}`, {
        method: "POST",
        headers: headers(),
      })
      if (!r.ok) {
        showToast({ variant: "error", title: `${labels.busy}失败`, description: `HTTP ${r.status}` })
        return
      }
      const ok = (await r.json()) as boolean
      showToast({
        variant: ok ? "success" : "default",
        title: ok ? labels.ok : labels.noop,
        description: ok ? labels.description.ok : labels.description.noop,
      })
      refetchStatus()
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e)
      showToast({ variant: "error", title: `${labels.busy}失败`, description: msg })
    } finally {
      setStoppingFor("")
    }
  }

  const pause = (sid: string) =>
    callRunAction(sid, "pause", {
      busy: "暂停",
      ok: "已暂停",
      noop: "无活动运行",
      description: {
        ok: "AI 将在当前页结束后挂起；浏览器窗口保留，可手动登录或操作。",
        noop: "该会话当前没有活动的浏览器爬虫任务。",
      },
    })

  const resume = (sid: string) =>
    callRunAction(sid, "resume", {
      busy: "继续",
      ok: "已继续",
      noop: "无可恢复任务",
      description: {
        ok: "AI 已重新接管浏览器，从暂停处继续爬取。",
        noop: "该会话没有处于暂停状态的爬虫任务。",
      },
    })

  const kill = (sid: string) =>
    callRunAction(sid, "kill", {
      busy: "结束",
      ok: "已结束",
      noop: "无活动运行",
      description: {
        ok: "已关闭浏览器并终止 worker 进程。",
        noop: "该会话当前没有可结束的浏览器爬虫任务。",
      },
    })

  // ── Render ─────────────────────────────────────────────────────────────
  const fmtDuration = (ms: number): string => {
    if (ms < 1000) return `${ms}ms`
    const s = Math.floor(ms / 1000)
    if (s < 60) return `${s}s`
    const m = Math.floor(s / 60)
    return `${m}m ${s % 60}s`
  }

  const runningTime = (info: HackbrowserInfo): string => {
    const end = info.endedAt ?? Date.now()
    return fmtDuration(end - info.startedAt)
  }

  const methodTone = (m: string): string => {
    const u = m.toUpperCase()
    if (u === "GET") return "bg-sky-500/15 text-sky-300 border-sky-500/30"
    if (u === "POST") return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
    if (u === "PUT" || u === "PATCH") return "bg-amber-500/15 text-amber-300 border-amber-500/30"
    if (u === "DELETE") return "bg-rose-500/15 text-rose-300 border-rose-500/30"
    return "bg-surface-base text-text-weak border-border-base"
  }

  const statusTone = (s: number | undefined): string => {
    if (!s) return "text-text-weaker"
    if (s >= 500) return "text-rose-300"
    if (s >= 400) return "text-amber-300"
    if (s >= 300) return "text-sky-300"
    return "text-emerald-300"
  }

  const fmtAgo = (ms: number): string => {
    const d = Date.now() - ms
    if (d < 1000) return "刚刚"
    if (d < 60_000) return `${Math.floor(d / 1000)}s 前`
    if (d < 3_600_000) return `${Math.floor(d / 60_000)}m 前`
    return `${Math.floor(d / 3_600_000)}h 前`
  }

  const renderForm = (): JSX.Element => (
    <div class="rounded-lg border border-border-base bg-surface-raised-base p-4 flex flex-col gap-3">
      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2">
          <Icon name="brain" size="small" class="text-text-interactive-base" />
          <span class="text-[14px] font-medium text-text-strong">新建爬虫任务</span>
        </div>
        <span class="text-[10.5px] text-text-weaker">
          {form.mode === "new" ? "为本次爬取创建独立项目和会话" : "复用已有会话"}
        </span>
      </div>

      {/* Mode chips: "新建项目+会话" (default) vs "已有会话". Persisted, so
          the operator's preferred workflow survives reloads. */}
      <div class="flex items-center gap-1.5 rounded-md border border-border-base bg-surface-base p-1">
        <button
          type="button"
          onClick={() => setForm("mode", "new")}
          class="flex-1 rounded px-2 py-1 text-[12px] font-medium transition-colors cursor-pointer"
          classList={{
            "bg-text-interactive-base/15 text-text-interactive-base": form.mode === "new",
            "text-text-weak hover:text-text-strong": form.mode !== "new",
          }}
        >
          新建项目 + 会话（默认）
        </button>
        <button
          type="button"
          onClick={() => setForm("mode", "existing")}
          class="flex-1 rounded px-2 py-1 text-[12px] font-medium transition-colors cursor-pointer"
          classList={{
            "bg-text-interactive-base/15 text-text-interactive-base": form.mode === "existing",
            "text-text-weak hover:text-text-strong": form.mode !== "existing",
          }}
        >
          使用已有会话
        </button>
      </div>

      <Show when={form.mode === "new"}>
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">
            项目名 <span class="text-text-weaker">（可选，留空将按目标主机名自动命名）</span>
          </span>
          <input
            type="text"
            value={form.projectName}
            onInput={(e) => setForm("projectName", e.currentTarget.value)}
            placeholder="留空 = 例如 app.example.com-2603081245"
            class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base placeholder:text-text-weaker"
          />
        </label>
      </Show>

      <Show when={form.mode === "existing"}>
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">目标项目</span>
          <Show
            when={projectList().length > 0}
            fallback={
              <div class="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-amber-300">
                当前没有已打开的项目。请先在侧栏新建/打开项目，或切换为「新建项目 + 会话」模式。
              </div>
            }
          >
            <select
              value={form.directory || projectList()[0]?.worktree || ""}
              onChange={(e) => {
                setForm("directory", e.currentTarget.value)
                // Project changed → previous session selection no longer
                // belongs here; clear it so the operator picks anew.
                setForm("existingSessionID", "")
              }}
              style={{ "color-scheme": "dark" }}
              class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base"
            >
              <For each={projectList()}>
                {(p) => (
                  <option
                    value={p.worktree}
                    style={{ "background-color": "#1a1d24", color: "#e5e7eb" }}
                  >
                    {(p.name?.trim() || p.worktree).slice(0, 80)}
                  </option>
                )}
              </For>
            </select>
          </Show>
        </label>

        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">已有会话</span>
          <Show
            when={sessionsForSelectedDir().length > 0}
            fallback={
              <div class="rounded-md border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-[11.5px] text-amber-300">
                所选项目下暂无会话。请先在该项目内新建会话，或切换为「新建项目 + 会话」模式。
              </div>
            }
          >
            <select
              value={form.existingSessionID}
              onChange={(e) => setForm("existingSessionID", e.currentTarget.value)}
              style={{ "color-scheme": "dark" }}
              class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base"
            >
              <option value="" style={{ "background-color": "#1a1d24", color: "#9ca3af" }}>
                — 请选择会话 —
              </option>
              <For each={sessionsForSelectedDir()}>
                {(s) => (
                  <option
                    value={s.id}
                    style={{ "background-color": "#1a1d24", color: "#e5e7eb" }}
                  >
                    {(s.title?.trim() || s.id).slice(0, 80)}
                  </option>
                )}
              </For>
            </select>
          </Show>
        </label>
      </Show>

      <label class="flex flex-col gap-1.5">
        <span class="text-[12px] text-text-weak">目标 URL</span>
        <input
          type="text"
          value={form.target}
          onInput={(e) => setForm("target", e.currentTarget.value)}
          placeholder="https://app.example.com/login"
          class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base placeholder:text-text-weaker"
        />
      </label>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">
            最大捕获请求数 <span class="text-text-weaker">(默认 {DEFAULT_MAX_REQUESTS})</span>
          </span>
          <input
            type="number"
            min={1}
            max={10000}
            value={form.maxRequests}
            onInput={(e) =>
              setForm(
                "maxRequests",
                Math.max(1, Math.min(10000, Number(e.currentTarget.value) || DEFAULT_MAX_REQUESTS)),
              )
            }
            class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base"
          />
          <span class="text-[10.5px] text-text-weaker">达到该数量后任务自动停止</span>
        </label>
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">最大步数（1-200）</span>
          <input
            type="number"
            min={1}
            max={200}
            value={form.steps}
            onInput={(e) =>
              setForm("steps", Math.max(1, Math.min(200, Number(e.currentTarget.value) || 50)))
            }
            class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base"
          />
        </label>
      </div>

      <label class="flex flex-col gap-1.5">
        <span class="text-[12px] text-text-weak">凭证 ID（逗号分隔，可选）</span>
        <input
          type="text"
          value={form.credentialsRaw}
          onInput={(e) => setForm("credentialsRaw", e.currentTarget.value)}
          placeholder="cred_admin, cred_user"
          class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base placeholder:text-text-weaker"
        />
        <span class="text-[10.5px] text-text-weaker">填写后将打开可见浏览器供人工登录</span>
      </label>

      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">作用域（逗号分隔，可选）</span>
          <input
            type="text"
            value={form.scopeRaw}
            onInput={(e) => setForm("scopeRaw", e.currentTarget.value)}
            placeholder="*.example.com, api.example.com"
            class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base placeholder:text-text-weaker"
          />
        </label>
        <label class="flex flex-col gap-1.5">
          <span class="text-[12px] text-text-weak">排除标签（逗号分隔，可选）</span>
          <input
            type="text"
            value={form.excludeRaw}
            onInput={(e) => setForm("excludeRaw", e.currentTarget.value)}
            placeholder="Delete Account, Cancel Subscription"
            class="w-full rounded-md border border-border-base bg-surface-base px-2.5 py-1.5 text-[13px] text-text-strong outline-none focus:border-border-interactive-base placeholder:text-text-weaker"
          />
        </label>
      </div>

      <label class="flex items-center gap-2 select-none">
        <input
          type="checkbox"
          checked={form.headless}
          onChange={(e) => setForm("headless", e.currentTarget.checked)}
          disabled={form.credentialsRaw.trim().length > 0}
          class="size-4 accent-text-interactive-base"
        />
        <span class="text-[12.5px] text-text-weak">无头模式（headless）</span>
        <Show when={form.credentialsRaw.trim().length > 0}>
          <span class="text-[10.5px] text-text-weaker">— 凭证模式下强制可见浏览器</span>
        </Show>
      </label>

      <Show when={lastError()}>
        <div class="rounded-md border border-rose-500/30 bg-rose-500/10 px-2.5 py-1.5 text-[12px] text-rose-300">
          {lastError()}
        </div>
      </Show>

      {/* Launch is gated only when the form is internally inconsistent.
          mode="new" can always launch (it provisions a new project on
          submit). mode="existing" needs a project AND a session pick. */}
      {(() => {
        const existingBlocked =
          form.mode === "existing" &&
          (projectList().length === 0 || !form.existingSessionID)
        const disabled = busy() || existingBlocked
        const label = busy()
          ? "启动中…"
          : form.mode === "existing" && projectList().length === 0
            ? "请先打开一个项目"
            : form.mode === "existing" && !form.existingSessionID
              ? "请选择一个已有会话"
              : "启动新任务"
        return (
          <button
            type="button"
            disabled={disabled}
            onClick={launch}
            class="w-full flex items-center justify-center gap-1.5 rounded-md border border-text-interactive-base bg-text-interactive-base/15 px-3 py-2 text-[12.5px] font-medium text-text-interactive-base hover:bg-text-interactive-base/25 disabled:opacity-50 disabled:cursor-not-allowed transition-colors cursor-pointer"
          >
            <Icon name="arrow-up" size="small" />
            <span>{label}</span>
          </button>
        )
      })()}
      <span class="text-[10.5px] text-text-weaker text-center">
        支持多任务并行；表单填写自动缓存
      </span>
    </div>
  )

  const renderRunRow = (info: HackbrowserInfo): JSX.Element => {
    const tone = PHASE_TONE[info.phase] ?? "bg-surface-base text-text-weak border-border-base"
    const card = PHASE_CARD[info.phase] ?? { rail: "bg-border-strong-base", tint: "" }
    const cap = taskCaps[info.sessionID] ?? 0
    const pct = cap > 0 ? Math.min(100, Math.round((info.capturedEndpoints / cap) * 100)) : 0
    const isPreview = previewSessionID() === info.sessionID
    return (
      <div
        class="relative overflow-hidden rounded-lg border bg-surface-base p-3 pl-4 flex flex-col gap-2 transition-all cursor-pointer"
        classList={{
          // Selected: bright interactive-tone border + soft brand glow +
          // a slight lift so the card stands out from siblings. The left
          // rail also thickens below.
          "border-text-interactive-base ring-2 ring-text-interactive-base/40 shadow-[0_0_0_1px_rgba(var(--color-text-interactive-base-rgb),0.2)] bg-text-interactive-base/[0.04]":
            isPreview,
          "border-border-base hover:border-border-strong-base": !isPreview,
        }}
        onClick={() => setPreviewSessionID(info.sessionID)}
        title="点击在下方「已捕获请求」中查看该任务的请求流"
      >
        {/* Phase rail — colored vertical bar on the left edge. Thickens
            to 3px when the card is selected so operators can tell which
            task is currently being previewed at a glance, even if the
            chip/border colors blend in at lower zoom. */}
        <span
          class={`absolute inset-y-0 left-0 transition-[width] ${card.rail}`}
          classList={{
            "w-[3px]": !isPreview,
            "w-[5px]": isPreview,
          }}
          aria-hidden="true"
        />
        {/* Phase tint — very faint wash across the whole card so a panel
            of many cards reads as a color-coded list (green = running,
            blue = done, red = failed, violet = paused, amber = starting)
            before reading the chip. `pointer-events-none` so clicks still
            fall through to the card onClick. */}
        <Show when={card.tint}>
          <span class={`pointer-events-none absolute inset-0 ${card.tint}`} aria-hidden="true" />
        </Show>
        {/* Everything below must sit above the tint overlay. */}
        <div class="relative flex items-center justify-between gap-2 flex-wrap">
          <div class="flex items-center gap-2 min-w-0">
            <span
              class={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-medium ${tone}`}
            >
              <span class="size-1.5 rounded-full bg-current" />
              {PHASE_LABEL[info.phase] ?? info.phase}
            </span>
            <span class="font-mono text-[11.5px] text-text-weaker truncate" title={info.sessionID}>
              {info.sessionID.slice(0, 10)}…
            </span>
            <Show when={isPreview}>
              <span class="inline-flex items-center gap-1 rounded-full border border-text-interactive-base/60 bg-text-interactive-base/15 px-2 py-0.5 text-[10px] font-semibold text-text-interactive-base">
                <Icon name="check" size="small" />
                预览中
              </span>
            </Show>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              onClick={() => openSession(info.sessionID)}
              class="flex items-center gap-1 rounded-md border border-text-interactive-base/40 bg-text-interactive-base/10 px-2.5 py-1 text-[11.5px] font-medium text-text-interactive-base hover:bg-text-interactive-base/20 cursor-pointer transition-colors"
            >
              <Icon name="arrow-right" size="small" />
              打开会话
            </button>
            <Show when={info.phase === "starting" || info.phase === "crawling"}>
              <button
                type="button"
                onClick={() => pause(info.sessionID)}
                disabled={stoppingFor() === `${info.sessionID}:pause`}
                title="暂停 AI 爬取，但保留浏览器窗口；可在浏览器内手动登录或操作"
                class="flex items-center gap-1 rounded-md border border-violet-500/40 bg-violet-500/10 px-2.5 py-1 text-[11.5px] font-medium text-violet-300 hover:bg-violet-500/20 disabled:opacity-50 cursor-pointer transition-colors"
              >
                <Icon name="pause" size="small" />
                {stoppingFor() === `${info.sessionID}:pause` ? "暂停中…" : "暂停"}
              </button>
              <button
                type="button"
                onClick={() => kill(info.sessionID)}
                disabled={stoppingFor() === `${info.sessionID}:kill`}
                title="关闭浏览器并结束本次任务"
                class="flex items-center gap-1 rounded-md border border-border-base bg-surface-raised-base px-2.5 py-1 text-[11.5px] font-medium text-text-strong hover:bg-surface-base-hover disabled:opacity-50 cursor-pointer transition-colors"
              >
                <Icon name="stop" size="small" />
                {stoppingFor() === `${info.sessionID}:kill` ? "结束中…" : "结束"}
              </button>
            </Show>
            <Show when={info.phase === "paused"}>
              <button
                type="button"
                onClick={() => resume(info.sessionID)}
                disabled={stoppingFor() === `${info.sessionID}:resume`}
                title="让 AI 接管浏览器并继续从暂停处爬取"
                class="flex items-center gap-1 rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-[11.5px] font-medium text-emerald-300 hover:bg-emerald-500/20 disabled:opacity-50 cursor-pointer transition-colors"
              >
                <Icon name="play" size="small" />
                {stoppingFor() === `${info.sessionID}:resume` ? "继续中…" : "继续"}
              </button>
              <button
                type="button"
                onClick={() => kill(info.sessionID)}
                disabled={stoppingFor() === `${info.sessionID}:kill`}
                title="关闭浏览器并结束本次任务"
                class="flex items-center gap-1 rounded-md border border-border-base bg-surface-raised-base px-2.5 py-1 text-[11.5px] font-medium text-text-strong hover:bg-surface-base-hover disabled:opacity-50 cursor-pointer transition-colors"
              >
                <Icon name="stop" size="small" />
                {stoppingFor() === `${info.sessionID}:kill` ? "结束中…" : "结束"}
              </button>
            </Show>
          </div>
        </div>

        <div class="relative text-[12.5px] text-text-strong truncate" title={info.target}>
          {info.target}
        </div>

        <div class="relative grid grid-cols-3 gap-2 text-[11.5px]">
          <div class="rounded-md bg-surface-inset-base px-2 py-1.5">
            <div class="text-text-weaker text-[10.5px]">已探索页面</div>
            <div class="text-text-strong font-mono text-[14px]">{info.pagesExplored}</div>
          </div>
          <div class="rounded-md bg-surface-inset-base px-2 py-1.5">
            <div class="text-text-weaker text-[10.5px]">已捕获接口</div>
            <div class="text-text-strong font-mono text-[14px]">
              {info.capturedEndpoints}
              <Show when={cap > 0}>
                <span class="text-text-weaker text-[11px]"> / {cap}</span>
              </Show>
            </div>
          </div>
          <div class="rounded-md bg-surface-inset-base px-2 py-1.5">
            <div class="text-text-weaker text-[10.5px]">运行时长</div>
            <div class="text-text-strong font-mono text-[14px]">{runningTime(info)}</div>
          </div>
        </div>

        <Show when={cap > 0}>
          <div class="relative flex flex-col gap-1">
            <div class="flex items-center justify-between text-[10.5px] text-text-weaker">
              <span>捕获进度</span>
              <span class="font-mono">{pct}%</span>
            </div>
            <div class="h-1.5 w-full rounded-full bg-surface-inset-base overflow-hidden">
              <div
                class="h-full transition-all"
                style={{
                  width: `${pct}%`,
                  "background-color":
                    pct >= 100 ? "var(--icon-success-base)" : "var(--text-interactive-base)",
                }}
              />
            </div>
          </div>
        </Show>

        <Show when={info.lastEvent}>
          <div class="relative text-[11px] text-text-weaker truncate" title={info.lastEvent}>
            <Icon name="arrow-right" size="small" class="inline-block mr-1 align-middle" />
            {info.lastEvent}
          </div>
        </Show>

        <Show when={info.errors.length > 0}>
          <div class="relative rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1.5 text-[11px] text-rose-300 flex flex-col gap-1">
            <For each={info.errors.slice(0, 3)}>{(e) => <div class="truncate">· {e}</div>}</For>
            <Show when={info.errors.length > 3}>
              <div class="text-rose-300/70">…还有 {info.errors.length - 3} 条错误</div>
            </Show>
          </div>
        </Show>
      </div>
    )
  }

  return (
    <div class="size-full overflow-auto">
      <div class="mx-auto max-w-[1280px] p-6 flex flex-col gap-5">
        <header class="flex items-center justify-between gap-4">
          <div class="flex items-center gap-3">
            <div class="flex size-9 items-center justify-center rounded-lg bg-surface-brand-base/15 text-text-interactive-base">
              <Icon name="brain" size="medium" />
            </div>
            <div class="flex flex-col leading-tight">
              <h1 class="text-[18px] font-semibold text-text-strong">浏览器爬虫</h1>
              <span class="text-[12px] text-text-weaker">AI 驱动的自动化 Web 渗透爬虫</span>
            </div>
          </div>
          <a
            href="https://playwright.dev/docs/intro"
            target="_blank"
            rel="noreferrer"
            class="flex items-center gap-1 rounded-md border border-border-base bg-surface-raised-base px-2.5 py-1.5 text-[12px] text-text-weak hover:bg-surface-base-hover hover:text-text-strong transition-colors"
            title="首次使用需安装 Chromium：npx playwright install chromium"
          >
            <Icon name="link" size="small" />
            Playwright 文档
          </a>
        </header>

        {/* Two-column workspace: form on the left, running tasks on the
            right. On narrow viewports they stack. Each column scrolls its
            own content so the form stays visible while many tasks pile up. */}
        <div class="grid grid-cols-1 lg:grid-cols-[420px_1fr] gap-5 items-start">
          {renderForm()}

          <div class="flex flex-col gap-3 min-w-0">
            <div class="flex items-center justify-between">
              <div class="flex items-center gap-2">
                <Icon name="checklist" size="small" class="text-text-weak" />
                <span class="text-[14px] font-medium text-text-strong">运行中的任务</span>
                <span class="text-[11.5px] text-text-weaker">
                  共 {activeRuns().length} 个 · 每 {REFRESH_MS / 1000}s 刷新
                </span>
              </div>
              <button
                type="button"
                onClick={refetchStatus}
                class="flex items-center gap-1 rounded-md border border-border-base bg-surface-raised-base px-2 py-1 text-[11.5px] text-text-weak hover:bg-surface-base-hover hover:text-text-strong cursor-pointer transition-colors"
              >
                <Icon name="arrow-right" size="small" />
                刷新
              </button>
            </div>

            <Show
              when={activeRuns().length > 0}
              fallback={
                <div class="rounded-lg border border-dashed border-border-weak-base px-4 py-8 text-center text-[12.5px] text-text-weaker">
                  当前无活动或最近完成的浏览器爬虫任务。
                  <br />
                  填写左侧表单并点击「启动新任务」开始抓取。
                </div>
              }
            >
              <div class="flex flex-col gap-2.5">
                <For each={activeRuns()}>{(info) => renderRunRow(info)}</For>
              </div>
            </Show>
          </div>
        </div>

        <div class="flex flex-col gap-3">
          <div class="flex items-center justify-between">
            <div class="flex items-center gap-2">
              <Icon name="link" size="small" class="text-text-weak" />
              <span class="text-[14px] font-medium text-text-strong">已捕获请求</span>
              <span class="text-[11.5px] text-text-weaker">
                <Show
                  when={previewSessionID()}
                  fallback={<>点击右上方任务卡片查看其请求流</>}
                >
                  预览任务 <span class="font-mono">{previewSessionID().slice(0, 10)}…</span> ·
                  最近 {recentRequests().length} / {RECENT_PREVIEW_LIMIT}
                </Show>
              </span>
            </div>
            <div class="flex items-center gap-1.5">
              <button
                type="button"
                onClick={clearRequests}
                disabled={clearing() || !previewSessionID() || recentRequests().length === 0}
                class="flex items-center gap-1 rounded-md border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11.5px] text-rose-300 hover:bg-rose-500/20 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition-colors"
              >
                <Icon name="trash" size="small" />
                {clearing() ? "清空中…" : "清空"}
              </button>
              <button
                type="button"
                onClick={refetchRequests}
                class="flex items-center gap-1 rounded-md border border-border-base bg-surface-raised-base px-2 py-1 text-[11.5px] text-text-weak hover:bg-surface-base-hover hover:text-text-strong cursor-pointer transition-colors"
              >
                <Icon name="arrow-right" size="small" />
                刷新
              </button>
            </div>
          </div>

          <Show
            when={recentRequests().length > 0}
            fallback={
              <div class="rounded-lg border border-dashed border-border-weak-base px-4 py-6 text-center text-[12.5px] text-text-weaker">
                当前会话尚无捕获到的 HTTP 请求。
                <br />
                若爬虫已运行一段时间仍为空：检查目标 URL 是否在「作用域」内，或取消「无头模式」观察实际行为。
              </div>
            }
          >
            <div class="rounded-lg border border-border-base bg-surface-raised-base divide-y divide-border-weak-base">
              <For each={recentRequests()}>
                {(r) => (
                  <div class="flex items-center gap-2 px-3 py-1.5 text-[12px] hover:bg-surface-base/40 transition-colors">
                    <span
                      class={`inline-flex items-center justify-center rounded border px-1.5 py-0.5 text-[10.5px] font-mono font-medium min-w-[3.5rem] ${methodTone(r.method)}`}
                    >
                      {r.method}
                    </span>
                    <span class="font-mono text-text-strong truncate flex-1" title={r.normalized_path}>
                      {r.normalized_path}
                    </span>
                    <Show when={r.response_status}>
                      <span class={`font-mono text-[11px] ${statusTone(r.response_status)}`}>{r.response_status}</span>
                    </Show>
                    <span class="text-[10.5px] text-text-weaker w-12 text-right">
                      {r.status === "processed" ? "已分析" : r.status === "processing" ? "分析中" : "排队中"}
                    </span>
                    <span class="text-[10.5px] text-text-weaker w-14 text-right">{fmtAgo(r.time.created)}</span>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>

        <details class="rounded-lg border border-border-weak-base bg-surface-base/40 p-3 text-[12px] text-text-weak">
          <summary class="cursor-pointer text-text-strong text-[12.5px] font-medium select-none">
            首次使用须知
          </summary>
          <div class="mt-2 flex flex-col gap-1 text-text-weak">
            <span>1. 浏览器爬虫通过 Playwright 启动 Chromium，首次需要执行：</span>
            <code class="rounded bg-surface-inset-base px-2 py-1 font-mono text-[11.5px] text-text-strong">
              npx playwright install chromium
            </code>
            <span>2. 凭证模式下浏览器会以可见窗口打开，请人工完成登录后爬虫自动接管。</span>
            <span>
              3. 爬虫捕获的 HTTP 请求会异步流入所选会话，可在 <strong>PROXY</strong> 与 <strong>VULN</strong> 页面查看。
            </span>
          </div>
        </details>
      </div>
    </div>
  )
}
