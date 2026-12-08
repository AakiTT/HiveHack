import {
  type Agent,
  type Config,
  type Path,
  type Project,
  type ProviderAuthResponse,
  type ProviderListResponse,
  createHiveHackClient,
} from "@hivehack-io/sdk/v2/client"
import { createStore, produce, reconcile } from "solid-js/store"
import { useGlobalSDK } from "./global-sdk"
import type { InitError } from "../pages/error"
import {
  createContext,
  createEffect,
  untrack,
  getOwner,
  useContext,
  onCleanup,
  onMount,
  type ParentProps,
  Switch,
  Match,
} from "solid-js"
import { showToast } from "@hivehack-io/ui/toast"
import { getFilename } from "@hivehack-io/util/path"
import { usePlatform } from "./platform"
import { useLanguage } from "@/context/language"
import { Persist, persisted } from "@/utils/persist"
import { createRefreshQueue } from "./global-sync/queue"
import { createChildStoreManager } from "./global-sync/child-store"
import { trimSessions } from "./global-sync/session-trim"
import { estimateRootSessionTotal, loadRootSessionsWithFallback } from "./global-sync/session-load"
import { applyDirectoryEvent, applyGlobalEvent } from "./global-sync/event-reducer"
import { bootstrapDirectory, bootstrapGlobal } from "./global-sync/bootstrap"
import { sanitizeProject } from "./global-sync/utils"
import type { ProjectMeta } from "./global-sync/types"
import { SESSION_RECENT_LIMIT } from "./global-sync/types"

type GlobalStore = {
  ready: boolean
  error?: InitError
  path: Path
  project: Project[]
  provider: ProviderListResponse
  provider_auth: ProviderAuthResponse
  config: Config
  // Filled by bootstrap (app.agents). Initialized to [] so the agent selector
  // renders before (or without) bootstrap instead of crashing on undefined.
  agent: Agent[]
  reload: undefined | "pending" | "complete"
}

function errorMessage(error: unknown) {
  if (error instanceof Error && error.message) return error.message
  if (typeof error === "string" && error) return error
  return "Unknown error"
}

function setDevStats(value: {
  activeDirectoryStores: number
  evictions: number
  loadSessionsFullFetchFallback: number
}) {
  ;(globalThis as { __HIVEHACK_GLOBAL_SYNC_STATS?: typeof value }).__HIVEHACK_GLOBAL_SYNC_STATS = value
}

function createGlobalSync() {
  const globalSDK = useGlobalSDK()
  const platform = usePlatform()
  const language = useLanguage()
  const owner = getOwner()
  if (!owner) throw new Error("GlobalSync must be created within owner")

  const stats = {
    evictions: 0,
    loadSessionsFallback: 0,
  }

  const sdkCache = new Map<string, ReturnType<typeof createHiveHackClient>>()
  const booting = new Map<string, Promise<void>>()
  const sessionLoads = new Map<string, Promise<void>>()
  const sessionMeta = new Map<string, { limit: number }>()

  const [projectCache, setProjectCache, , projectCacheReady] = persisted(
    Persist.global("globalSync.project", ["globalSync.project.v1"]),
    createStore({ value: [] as Project[] }),
  )

  const [globalStore, setGlobalStore] = createStore<GlobalStore>({
    ready: false,
    path: { state: "", config: "", worktree: "", directory: "", home: "", exe: "", projects: "", defaultProject: "" },
    project: projectCache.value,
    provider: { all: [], connected: [], default: {} },
    provider_auth: {},
    config: {},
    agent: [],
    reload: undefined,
  })

  const updateStats = (activeDirectoryStores: number) => {
    if (!import.meta.env.DEV) return
    setDevStats({
      activeDirectoryStores,
      evictions: stats.evictions,
      loadSessionsFullFetchFallback: stats.loadSessionsFallback,
    })
  }

  const paused = () => untrack(() => globalStore.reload) !== undefined

  const queue = createRefreshQueue({
    paused,
    bootstrap,
    bootstrapInstance,
  })

  const children = createChildStoreManager({
    owner,
    markStats: updateStats,
    incrementEvictions: () => {
      stats.evictions += 1
      updateStats(Object.keys(children.children).length)
    },
    isBooting: (directory) => booting.has(directory),
    isLoadingSessions: (directory) => sessionLoads.has(directory),
    onBootstrap: (directory) => {
      void bootstrapInstance(directory)
    },
    onDispose: (directory) => {
      queue.clear(directory)
      sessionMeta.delete(directory)
      sdkCache.delete(directory)
    },
  })

  const sdkFor = (directory: string) => {
    const cached = sdkCache.get(directory)
    if (cached) return cached
    const sdk = globalSDK.createClient({
      directory,
      throwOnError: true,
    })
    sdkCache.set(directory, sdk)
    return sdk
  }

  createEffect(() => {
    if (!projectCacheReady()) return
    if (globalStore.project.length !== 0) return
    const cached = projectCache.value
    if (cached.length === 0) return
    setGlobalStore("project", cached)
  })

  createEffect(() => {
    if (!projectCacheReady()) return
    const projects = globalStore.project
    // Before bootstrap completes, an empty projects[] may simply mean
    // we haven't fetched from the server yet — in that case keep the
    // cached value to avoid a flicker. After bootstrap, an empty array
    // is the real state (user deleted everything) and must overwrite
    // the cache, otherwise deleted projects come back on next reload.
    if (!globalStore.ready && projects.length === 0) {
      const cachedLength = untrack(() => projectCache.value.length)
      if (cachedLength !== 0) return
    }
    setProjectCache("value", projects.map(sanitizeProject))
  })

  createEffect(() => {
    if (globalStore.reload !== "complete") return
    setGlobalStore("reload", undefined)
    queue.refresh()
  })

  async function loadSessions(directory: string) {
    const pending = sessionLoads.get(directory)
    if (pending) return pending

    children.pin(directory)
    const [store, setStore] = children.child(directory, { bootstrap: false })
    const meta = sessionMeta.get(directory)
    if (meta && meta.limit >= store.limit) {
      const next = trimSessions(store.session, { limit: store.limit, permission: store.permission })
      if (next.length !== store.session.length) {
        setStore("session", reconcile(next, { key: "id" }))
      }
      children.unpin(directory)
      return
    }

    const limit = Math.max(store.limit + SESSION_RECENT_LIMIT, SESSION_RECENT_LIMIT)
    const promise = loadRootSessionsWithFallback({
      directory,
      limit,
      list: (query) => globalSDK.client.session.list(query),
      onFallback: () => {
        stats.loadSessionsFallback += 1
        updateStats(Object.keys(children.children).length)
      },
    })
      .then((x) => {
        const nonArchived = (x.data ?? [])
          .filter((s) => !!s?.id)
          .filter((s) => !s.time?.archived)
          .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        const limit = store.limit
        const childSessions = store.session.filter((s) => !!s.parentID)
        const sessions = trimSessions([...nonArchived, ...childSessions], { limit, permission: store.permission })
        setStore(
          "sessionTotal",
          estimateRootSessionTotal({ count: nonArchived.length, limit: x.limit, limited: x.limited }),
        )
        setStore("session", reconcile(sessions, { key: "id" }))
        sessionMeta.set(directory, { limit })
      })
      .catch((err) => {
        console.error("Failed to load sessions", err)
        const project = getFilename(directory)
        showToast({
          title: language.t("toast.session.listFailed.title", { project }),
          description: errorMessage(err),
        })
      })

    sessionLoads.set(directory, promise)
    promise.finally(() => {
      sessionLoads.delete(directory)
      children.unpin(directory)
    })
    return promise
  }

  // Each directory bootstrap fans out ~13 requests (project/provider/agent/
  // config + session/mcp/skill/lsp/...). The sidebar triggers one for every
  // expanded project, so on large installs dozens fire at once and flood the
  // browser's 6-connection per-origin pool — starving health checks and the
  // global bootstrap. Pace them at BOOT_CONCURRENCY concurrent directories.
  const bootQueue: Array<() => Promise<void>> = []
  let bootRunning = 0
  const BOOT_CONCURRENCY = 2

  function pump() {
    while (bootRunning < BOOT_CONCURRENCY && bootQueue.length > 0) {
      const job = bootQueue.shift()
      if (!job) return
      bootRunning++
      void job()
        .catch(() => undefined)
        .finally(() => {
          bootRunning--
          pump()
        })
    }
  }

  async function bootstrapInstance(directory: string) {
    if (!directory) return
    const pending = booting.get(directory)
    if (pending) return pending

    children.pin(directory)
    const promise = new Promise<void>((resolve) => {
      bootQueue.push(async () => {
        try {
          const child = children.ensureChild(directory)
          const cache = children.vcsCache.get(directory)
          if (!cache) return
          const sdk = sdkFor(directory)
          await bootstrapDirectory({
            directory,
            sdk,
            store: child[0],
            setStore: child[1],
            vcsCache: cache,
            loadSessions,
          })
        } finally {
          children.unpin(directory)
          resolve()
        }
      })
    })
    pump()
    booting.set(directory, promise)
    promise.finally(() => {
      booting.delete(directory)
    })
    return promise
  }

  // Badge-only bootstrap for projects the user has NOT opened. The sidebar
  // renders just the session list, live status and git branch, yet the full
  // bootstrapDirectory fetch pulls the heavy per-directory payload (provider
  // ≈6.7MB, command ≈1.3MB, agent, config, skill) for every project at startup
  // — ~170MB and hundreds of requests across a large install, which starves the
  // browser's 6-connection pool and delays first paint of real data. The heavy
  // data is fetched on demand when the project is actually opened (the normal
  // bootstrapDirectory path), so nothing the sidebar needs is lost.
  function bootstrapBadges(directory: string) {
    if (!directory) return
    const child = children.ensureChild(directory)
    const sdk = sdkFor(directory)
    void loadSessions(directory)
    void sdk.session
      .status()
      .then((x) => child[1]("session_status", x.data!))
      .catch(() => {})
    void sdk.vcs
      .get()
      .then((x) => {
        const next = x.data ?? child[0].vcs
        child[1]("vcs", next)
        if (next?.branch) children.vcsCache.get(directory)?.setStore("value", next)
      })
      .catch(() => {})
  }

  const unsub = globalSDK.event.listen((e) => {
    const directory = e.name
    const event = e.details

    if (directory === "global") {
      // On SSE (re)connection, refresh session_status for all active
      // directory stores to clear stale entries that may have persisted
      // if idle events were missed during a disconnection.
      if (event.type === "server.connected") {
        for (const dir of Object.keys(children.children)) {
          const [store, setStore] = children.children[dir]
          const hasActive = Object.values(store.session_status ?? {}).some(
            (s) => s?.type === "busy" || s?.type === "retry" || s?.type === "queued"
          )
          if (!hasActive) continue

          sdkFor(dir)
            .session.status()
            .then((x) => {
              setStore("session_status", reconcile(x.data ?? {}))
            })
            .catch(() => {})
        }
      }

      applyGlobalEvent({
        event,
        project: globalStore.project,
        refresh: queue.refresh,
        setGlobalProject(next) {
          if (typeof next === "function") {
            setGlobalStore("project", produce(next))
            return
          }
          setGlobalStore("project", next)
        },
      })
      return
    }

    const existing = children.children[directory]
    if (!existing) return
    children.mark(directory)
    const [store, setStore] = existing
    applyDirectoryEvent({
      event,
      directory,
      store,
      setStore,
      push: queue.push,
      vcsCache: children.vcsCache.get(directory),
      loadLsp: () => {
        sdkFor(directory)
          .lsp.status()
          .then((x) => setStore("lsp", x.data ?? []))
      },
    })
  })

  onCleanup(unsub)
  onCleanup(() => {
    queue.dispose()
  })
  onCleanup(() => {
    for (const directory of Object.keys(children.children)) {
      children.disposeDirectory(directory)
    }
  })

  async function bootstrap() {
    await bootstrapGlobal({
      globalSDK: globalSDK.client,
      connectErrorTitle: language.t("dialog.server.add.error"),
      connectErrorDescription: language.t("error.globalSync.connectFailed", { url: globalSDK.url }),
      requestFailedTitle: language.t("common.requestFailed"),
      setGlobalStore,
    })
  }

  onMount(() => {
    void bootstrap()
  })

  const projectApi = {
    loadSessions,
    bootstrapBadges,
    meta(directory: string, patch: ProjectMeta) {
      children.projectMeta(directory, patch)
    },
    icon(directory: string, value: string | undefined) {
      children.projectIcon(directory, value)
    },
  }

  const updateConfig = async (config: Config) => {
    setGlobalStore("reload", "pending")
    return globalSDK.client.global.config
      .update({ config })
      .then(bootstrap)
      .then(() => {
        setGlobalStore("reload", "complete")
        // New sessions resolve their model from the per-directory child store
        // (useSync().data), which still holds the pre-update provider list and
        // config. Re-bootstrap those so a freshly set default model / newly
        // added provider takes effect without a project switch or page reload.
        //
        // This is fire-and-forget on purpose: bootstrapInstance re-lists each
        // directory's providers (a heavy backend rebuild of Provider.state).
        // Awaiting it here would block the "保存中" button on that work for
        // every active directory. The child stores update reactively when the
        // background reload lands, so the dialog can close immediately.
        for (const dir of Object.keys(children.children)) void bootstrapInstance(dir)
      })
      .catch((error) => {
        setGlobalStore("reload", undefined)
        throw error
      })
  }

  return {
    data: globalStore,
    set: setGlobalStore,
    get ready() {
      return globalStore.ready
    },
    get error() {
      return globalStore.error
    },
    child: children.child,
    bootstrap,
    updateConfig,
    project: projectApi,
  }
}

const GlobalSyncContext = createContext<ReturnType<typeof createGlobalSync>>()

export function GlobalSyncProvider(props: ParentProps) {
  const value = createGlobalSync()
  return (
    <Switch>
      <Match when={value.ready}>
        <GlobalSyncContext.Provider value={value}>{props.children}</GlobalSyncContext.Provider>
      </Match>
    </Switch>
  )
}

export function useGlobalSync() {
  const context = useContext(GlobalSyncContext)
  if (!context) throw new Error("useGlobalSync must be used within GlobalSyncProvider")
  return context
}

export { canDisposeDirectory, pickDirectoriesToEvict } from "./global-sync/eviction"
export { estimateRootSessionTotal, loadRootSessionsWithFallback } from "./global-sync/session-load"
