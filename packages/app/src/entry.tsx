// @refresh reload
import "@fontsource-variable/space-grotesk"
import { render } from "solid-js/web"
import { AppBaseProviders, AppInterface } from "@/app"
import { Platform, PlatformProvider } from "@/context/platform"
import type { AsyncStorage } from "@solid-primitives/storage"
import { dict as en } from "@/i18n/en"
import { dict as zh } from "@/i18n/zh"
import { handleNotificationClick } from "@/utils/notification-click"
import { showToast } from "@hivehack-io/ui/toast"
import pkg from "../package.json"

const DEFAULT_SERVER_URL_KEY = "hivehack.settings.dat:defaultServerUrl"

const getLocale = () => {
  if (typeof navigator !== "object") return "en" as const
  const languages = navigator.languages?.length ? navigator.languages : [navigator.language]
  for (const language of languages) {
    if (!language) continue
    if (language.toLowerCase().startsWith("zh")) return "zh" as const
  }
  return "en" as const
}

const getRootNotFoundError = () => {
  const key = "error.dev.rootNotFound" as const
  const locale = getLocale()
  return locale === "zh" ? (zh[key] ?? en[key]) : en[key]
}

const getStorage = (key: string) => {
  if (typeof localStorage === "undefined") return null
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

const setStorage = (key: string, value: string | null) => {
  if (typeof localStorage === "undefined") return
  try {
    if (value !== null) {
      localStorage.setItem(key, value)
      return
    }
    localStorage.removeItem(key)
  } catch {
    return
  }
}

const readDefaultServerUrl = () => getStorage(DEFAULT_SERVER_URL_KEY)
const writeDefaultServerUrl = (url: string | null) => setStorage(DEFAULT_SERVER_URL_KEY, url)

const notify: Platform["notify"] = async (title, description, href, force) => {
  const locale = getLocale()
  const goLabel = locale === "zh" ? zh["notification.action.goToSession"] : en["notification.action.goToSession"]
  // In-app toast fallback: system notifications can fail silently on Windows
  // (unregistered AppUserModelID, notification permission denied). Never lose
  // the notification — surface it in-app so the user still sees it.
  const fallback = () => {
    showToast({
      title,
      description,
      actions: [
        ...(href ? [{ label: goLabel, onClick: () => handleNotificationClick(href) }] : []),
        { label: locale === "zh" ? "关闭" : "Dismiss", onClick: "dismiss" as const },
      ],
    })
  }

  if (!("Notification" in window)) {
    console.warn("[notify] Notification API unavailable, falling back to in-app toast")
    fallback()
    return
  }

  const permission =
    Notification.permission === "default"
      ? await Notification.requestPermission().catch(() => "denied" as NotificationPermission)
      : Notification.permission

  if (permission !== "granted") {
    console.warn("[notify] permission not granted:", permission)
    fallback()
    return
  }

  const inView = document.visibilityState === "visible" && document.hasFocus()
  if (inView && !force) return

  try {
    const notification = new Notification(title, {
      body: description ?? "",
      icon: "https://hivehack.io/favicon-96x96-v3.png",
    })

    notification.onclick = () => {
      handleNotificationClick(href)
      notification.close()
    }
    notification.onerror = () => {
      // Windows drops toasts when the AppUserModelID is unregistered
      // (e.g. unpackaged dev builds); fall back to the in-app toast.
      console.warn("[notify] system notification error, falling back to in-app toast")
      fallback()
    }
  } catch (err) {
    console.warn("[notify] system notification threw, falling back to in-app toast", err)
    fallback()
  }
}

const openLink: Platform["openLink"] = (url) => {
  window.open(url, "_blank")
}

const back: Platform["back"] = () => {
  window.history.back()
}

const forward: Platform["forward"] = () => {
  window.history.forward()
}

const restart: Platform["restart"] = async () => {
  window.location.reload()
}

const desktop =
  typeof window !== "undefined"
    ? (window as unknown as { hivehackDesktop?: { storage?: (name?: string) => AsyncStorage } }).hivehackDesktop
    : undefined

const root = document.getElementById("root")
if (!(root instanceof HTMLElement) && import.meta.env.DEV) {
  throw new Error(getRootNotFoundError())
}

const platform: Platform = {
  platform: "web",
  version: pkg.version,
  openLink,
  back,
  forward,
  restart,
  notify,
  getDefaultServerUrl: readDefaultServerUrl,
  setDefaultServerUrl: writeDefaultServerUrl,
  storage: desktop?.storage,
}

// --- Uncaught error guard --------------------------------------------------
// SolidJS <Switch>/<Show> have a disposal race: if such a component is unmounted
// while its render memo is still queued for a deferred flush, the queued
// computation can run after its owner is gone. The matcher memo (never
// evaluated before disposal) returns undefined, so the render memo's `n()()`
// throws `TypeError: n(...) is not a function`. Because the owner is already
// cleared, the error escapes <ErrorBoundary> and surfaces as an uncaught
// window error — typically when rapidly switching sessions or closing file
// tabs (FileTabContent's <Switch> unmounts mid-flush).
//
// The failing render targets a component that is leaving the DOM anyway, so
// the error is benign. We detect it by signature (TypeError ending in
// "is not a function" + a SolidJS `at Object.fn (` computation frame) and
// suppress the noisy default, logging it once per signature. Other uncaught
// errors/rejections are logged loudly so real bugs stay visible.
const recentRace = new Map<string, number>()
const RACE_DEDUP_MS = 5_000

const isSolidDisposalRace = (err: unknown): boolean => {
  if (!(err instanceof TypeError)) return false
  if (!/is not a function$/.test(err.message ?? "")) return false
  // SolidJS invokes computation callbacks as `computation.fn(...)`, which V8
  // labels `at Object.fn (` — a signature app code never produces.
  return /at Object\.fn \(/.test(err.stack ?? "")
}

const onUncaught = (event: ErrorEvent) => {
  const err = event.error ?? event.message
  if (isSolidDisposalRace(err)) {
    const stack = err instanceof Error ? err.stack ?? "" : ""
    const key = `${(err as Error)?.message ?? err}@${stack.split("\n")[1] ?? ""}`
    const now = Date.now()
    if (now - (recentRace.get(key) ?? 0) > RACE_DEDUP_MS) {
      recentRace.set(key, now)
      console.warn("[hivehack] suppressed benign SolidJS disposal-race error:", err)
    }
    event.preventDefault()
    return
  }
  console.error("[hivehack] uncaught error:", err)
}

const onRejection = (event: PromiseRejectionEvent) => {
  console.error("[hivehack] unhandled rejection:", event.reason)
}

window.addEventListener("error", onUncaught)
window.addEventListener("unhandledrejection", onRejection)

if (root instanceof HTMLElement) {
  render(
    () => (
      <PlatformProvider value={platform}>
        <AppBaseProviders>
          <AppInterface />
        </AppBaseProviders>
      </PlatformProvider>
    ),
    root,
  )
}
