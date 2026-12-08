// One-time migration to Agent31 defaults (theme + language)
if (!localStorage.getItem("agent31-migrated-v2")) {
  localStorage.setItem("hivehack-theme-id", "agent31")
  localStorage.setItem("hivehack-color-scheme", "dark")
  localStorage.setItem("hivehack.global.dat:language", JSON.stringify({ locale: "zh" }))
  localStorage.setItem("agent31-migrated-v2", "1")
}

import "@/index.css"
import {
  createEffect,
  createMemo,
  createSignal,
  ErrorBoundary,
  Match,
  Show,
  Suspense,
  Switch,
  lazy,
  type Component,
  type JSX,
  type ParentProps,
} from "solid-js"
import { Router, Route, Navigate, useLocation } from "@solidjs/router"
import { MetaProvider } from "@solidjs/meta"
import { Font } from "@hivehack-io/ui/font"
import { MarkedProvider } from "@hivehack-io/ui/context/marked"
import { DiffComponentProvider } from "@hivehack-io/ui/context/diff"
import { CodeComponentProvider } from "@hivehack-io/ui/context/code"
import { I18nProvider } from "@hivehack-io/ui/context"
import { Diff } from "@hivehack-io/ui/diff"
import { Code } from "@hivehack-io/ui/code"
import { ThemeProvider } from "@hivehack-io/ui/theme"
import { GlobalSyncProvider } from "@/context/global-sync"
import { PermissionProvider } from "@/context/permission"
import { LayoutProvider } from "@/context/layout"
import { GlobalSDKProvider } from "@/context/global-sdk"
import { normalizeServerUrl, ServerProvider, useServer } from "@/context/server"
import { HubConnectScreen } from "@/components/hub-connect"
import { LoginScreen } from "@/components/login-screen"
import { SettingsProvider } from "@/context/settings"
import { TerminalProvider } from "@/context/terminal"
import { PromptProvider } from "@/context/prompt"
import { FileProvider } from "@/context/file"
import { CommentsProvider } from "@/context/comments"
import { NotificationProvider } from "@/context/notification"
import { ModelsProvider } from "@/context/models"
import { DialogProvider } from "@hivehack-io/ui/context/dialog"
import { CommandProvider } from "@/context/command"
import { LanguageProvider, useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { HighlightsProvider } from "@/context/highlights"
import { Spinner } from "@hivehack-io/ui/spinner"
import Layout from "@/pages/layout"
import DirectoryLayout from "@/pages/directory-layout"
import { ErrorPage } from "./pages/error"

function safeLazy<T extends Component>(factory: () => Promise<{ default: T }>) {
  return lazy(async () => {
    try {
      return await factory()
    } catch (error) {
      return {
        default: (() => <ErrorPage error={error} />) as unknown as T,
      }
    }
  })
}

const Home = safeLazy(() => import("@/pages/home"))
const Session = safeLazy(() => import("@/pages/session"))
const SettingsPage = safeLazy(() => import("@/pages/settings"))
const McpPage = safeLazy(() => import("@/pages/mcp"))
const SkillsPage = safeLazy(() => import("@/pages/skills"))
const TasksPage = safeLazy(() => import("@/pages/tasks"))
const VulnerabilitiesPage = safeLazy(() => import("@/pages/vulnerabilities"))
const ProxyPage = safeLazy(() => import("@/pages/proxy"))
const HackbrowserPage = safeLazy(() => import("@/pages/hackbrowser"))
const DashboardPage = safeLazy(() => import("@/pages/dashboard"))
const Loading = () => (
  <div class="size-full flex flex-col items-center justify-center bg-background-base gap-3">
    <Spinner class="size-8 text-icon-brand-base" />
    <span class="text-12-regular text-text-weaker animate-pulse">正在加载…</span>
  </div>
)

const HomeRoute = () => (
  <Suspense fallback={<Loading />}>
    <Home />
  </Suspense>
)

const DashboardRoute = () => (
  <Suspense fallback={<Loading />}>
    <DashboardPage />
  </Suspense>
)

const SettingsRoute = () => (
  <Suspense fallback={<Loading />}>
    <SettingsPage />
  </Suspense>
)

const McpRoute = () => (
  <Suspense fallback={<Loading />}>
    <McpPage />
  </Suspense>
)

const SkillsRoute = () => (
  <Suspense fallback={<Loading />}>
    <SkillsPage />
  </Suspense>
)

const TasksRoute = () => (
  <Suspense fallback={<Loading />}>
    <TasksPage />
  </Suspense>
)

const SessionRoute = () => (
  <SessionProviders>
    <Suspense fallback={<Loading />}>
      <Session />
    </Suspense>
  </SessionProviders>
)

const SessionIndexRoute = () => <Navigate href="session" />

// ────────────────────────────────────────────────────────────────────────────
// Keep-alive pages
//
// SolidJS Router unmounts a route's component as soon as the user navigates
// away, which destroys any local signals/stores. For pages that hold real
// session UI state (selected row, filters, captured request feed, form
// values) this means switching to a sibling menu and back loses everything
// the user had set up. The pages below are mounted lazily on first visit
// inside the app shell *outside* of the matching <Route>, and then kept
// mounted forever — only their `display` toggles between `contents` (when
// active) and `none` (when on a different route). The corresponding <Route>
// entries render nothing to avoid double-mounting.
//
// Trade-off: the page's setInterval polling keeps running in the background
// after the first visit. That is intentional — it's the cost of having a
// "live" capture feed that is up-to-date the moment the user comes back.
// Pages not in this list (Home, Settings, MCP, Skills, Tasks, Session,…)
// keep their default per-mount lifecycle.
const KEEP_ALIVE_ROUTES = ["/proxy", "/vulnerabilities", "/hackbrowser"] as const
type KeepAliveRoute = (typeof KEEP_ALIVE_ROUTES)[number]

const isMobileUA = () => {
  if (typeof navigator === "undefined") return false
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
}

function KeepAlivePage(props: { match: KeepAliveRoute; children: JSX.Element }) {
  const loc = useLocation()
  const active = createMemo(() => loc.pathname === props.match)
  // Lazy-mount on first activation; once true, never flip back. The page
  // continues to live in the DOM (display:none) so all its state survives.
  const [mounted, setMounted] = createSignal(false)
  createEffect(() => {
    if (active()) setMounted(true)
  })
  return (
    <Show when={mounted()}>
      <div
        // `display: contents` makes this wrapper transparent to layout when
        // visible — the page's own root flex container slots directly into
        // <main> exactly as it would without keep-alive.
        style={{ display: active() ? "contents" : "none" }}
        aria-hidden={!active()}
      >
        {props.children}
      </div>
    </Show>
  )
}

function PersistentPages() {
  return (
    <>
      <Show when={!isMobileUA()}>
        <KeepAlivePage match="/proxy">
          <Suspense fallback={<Loading />}>
            <ProxyPage />
          </Suspense>
        </KeepAlivePage>
        <KeepAlivePage match="/hackbrowser">
          <Suspense fallback={<Loading />}>
            <HackbrowserPage />
          </Suspense>
        </KeepAlivePage>
      </Show>
      <KeepAlivePage match="/vulnerabilities">
        <Suspense fallback={<Loading />}>
          <VulnerabilitiesPage />
        </Suspense>
      </KeepAlivePage>
    </>
  )
}

// Empty placeholder rendered by the matching <Route>. The actual page lives
// inside <PersistentPages /> and is toggled via `display`.
const NullRoute = () => null

function UiI18nBridge(props: ParentProps) {
  const language = useLanguage()
  return <I18nProvider value={{ locale: language.locale, t: language.t }}>{props.children}</I18nProvider>
}

declare global {
  interface Window {
    __HIVEHACK__?: { updaterEnabled?: boolean; serverPassword?: string; deepLinks?: string[]; wsl?: boolean }
    hivehackDesktop?: {
      homeReady(payload?: { route?: string; projects?: number; skills?: number }): void
    }
  }
}

function MarkedProviderWithNativeParser(props: ParentProps) {
  const platform = usePlatform()
  return <MarkedProvider nativeParser={platform.parseMarkdown}>{props.children}</MarkedProvider>
}

function AppShellProviders(props: ParentProps<{ persistent?: JSX.Element }>) {
  return (
    <SettingsProvider>
      <PermissionProvider>
        <LayoutProvider>
          <NotificationProvider>
            <ModelsProvider>
              <CommandProvider>
                <HighlightsProvider>
                  <Layout persistent={props.persistent}>{props.children}</Layout>
                </HighlightsProvider>
              </CommandProvider>
            </ModelsProvider>
          </NotificationProvider>
        </LayoutProvider>
      </PermissionProvider>
    </SettingsProvider>
  )
}

function SessionProviders(props: ParentProps) {
  return (
    <TerminalProvider>
      <FileProvider>
        <PromptProvider>
          <CommentsProvider>{props.children}</CommentsProvider>
        </PromptProvider>
      </FileProvider>
    </TerminalProvider>
  )
}

function RouterRoot(props: ParentProps<{ appChildren?: JSX.Element }>) {
  return (
    <AppShellProviders persistent={props.appChildren}>
      {props.children}
    </AppShellProviders>
  )
}

const getStoredDefaultServerUrl = (platform: ReturnType<typeof usePlatform>) => {
  if (platform.platform !== "web") return
  const result = platform.getDefaultServerUrl?.()
  if (result instanceof Promise) return
  if (!result) return
  return normalizeServerUrl(result)
}

const resolveDefaultServerUrl = (props: {
  defaultUrl?: string
  storedDefaultServerUrl?: string
  hostname: string
  origin: string
  isDev: boolean
  devHost?: string
  devPort?: string
}) => {
  if (props.defaultUrl) return props.defaultUrl
  // Hub mode: always show connect screen (storedDefault may point to stale localhost)
  if (props.hostname.includes("hivehack.io")) return ""
  if (props.storedDefaultServerUrl) return props.storedDefaultServerUrl
  if (props.isDev) return `http://${props.devHost ?? "localhost"}:${props.devPort ?? "4096"}`
  return props.origin
}

export function AppBaseProviders(props: ParentProps) {
  return (
    <MetaProvider>
      <Font />
      <ThemeProvider defaultTheme="agent31">
        <LanguageProvider>
          <UiI18nBridge>
            <ErrorBoundary fallback={(error) => <ErrorPage error={error} />}>
              <DialogProvider>
                <MarkedProviderWithNativeParser>
                  <DiffComponentProvider component={Diff}>
                    <CodeComponentProvider component={Code}>{props.children}</CodeComponentProvider>
                  </DiffComponentProvider>
                </MarkedProviderWithNativeParser>
              </DialogProvider>
            </ErrorBoundary>
          </UiI18nBridge>
        </LanguageProvider>
      </ThemeProvider>
    </MetaProvider>
  )
}

function HubGate(props: ParentProps & { active: boolean }) {
  const server = useServer()
  const gate = createMemo(() => {
    if (!props.active) return "pass"
    if (!server.current) return "connect"
    return server.healthy() === true ? "pass" : "connect"
  })
  return (
    <Switch>
      <Match when={gate() === "pass"}>{props.children}</Match>
      <Match when={gate() === "connect"}>
        <HubConnectScreen />
      </Match>
    </Switch>
  )
}

function ServerKey(props: ParentProps) {
  const server = useServer()
  const key = createMemo(() => {
    const c = server.current
    if (!c) return ""
    return `${c.http.url}\n${c.http.username ?? ""}\n${c.http.password ?? ""}`
  })
  return (
    <Show when={key()} keyed>
      {props.children}
    </Show>
  )
}

function AuthGate(props: ParentProps) {
  const server = useServer()
  return (
    <Switch>
      <Match when={server.needsAuth()}>
        <LoginScreen />
      </Match>
      <Match when={!server.needsAuth()}>
        {props.children}
      </Match>
    </Switch>
  )
}

export function AppInterface(props: { defaultUrl?: string; children?: JSX.Element; isSidecar?: boolean }) {
  const platform = usePlatform()
  const storedDefaultServerUrl = getStoredDefaultServerUrl(platform)
  const isHub = !props.defaultUrl && !props.isSidecar && location.hostname.includes("hivehack.io")
  if (isHub) console.info("[hivehack] hub mode:", location.hostname)
  const defaultServerUrl = resolveDefaultServerUrl({
    defaultUrl: props.defaultUrl,
    storedDefaultServerUrl,
    hostname: location.hostname,
    origin: window.location.origin,
    isDev: import.meta.env.DEV,
    devHost: import.meta.env.VITE_HIVEHACK_SERVER_HOST,
    devPort: import.meta.env.VITE_HIVEHACK_SERVER_PORT,
  })

  return (
    <ServerProvider defaultUrl={defaultServerUrl} isSidecar={props.isSidecar}>
      <HubGate active={isHub}>
        <ServerKey>
          <AuthGate>
            <GlobalSDKProvider>
              <GlobalSyncProvider>
                <Router
                  root={(routerProps) => (
                    <RouterRoot
                      appChildren={
                        <>
                          <PersistentPages />
                          {props.children}
                        </>
                      }
                    >
                      {routerProps.children}
                    </RouterRoot>
                  )}
                >
                  <Route path="/" component={HomeRoute} />
                  <Route path="/dashboard" component={DashboardRoute} />
                  <Route path="/settings" component={SettingsRoute} />
                  <Route path="/mcp" component={McpRoute} />
                  <Route path="/skills" component={SkillsRoute} />
                  <Route path="/tasks" component={TasksRoute} />
                  {/* Keep-alive routes — actual UI lives in <PersistentPages />. */}
                  <Route path="/vulnerabilities" component={NullRoute} />
                  <Route path="/proxy" component={NullRoute} />
                  <Route path="/hackbrowser" component={NullRoute} />
                  <Route path="/providers" component={() => <Navigate href="/settings" />} />
                  <Route path="/server" component={() => <Navigate href="/settings" />} />
                  <Route path="/:dir" component={DirectoryLayout}>
                    <Route path="/" component={SessionIndexRoute} />
                    <Route path="/session/:id?" component={SessionRoute} />
                  </Route>
                </Router>
              </GlobalSyncProvider>
            </GlobalSDKProvider>
          </AuthGate>
        </ServerKey>
      </HubGate>
    </ServerProvider>
  )
}
