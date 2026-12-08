import { contextBridge, ipcRenderer, webFrame } from "electron"

/** Result of a main-process "open this local path" request. `error` is either
 *  `not-found` (we never handed the path to the shell) or the shell's own
 *  message, so the renderer can show a toast instead of a Windows modal. */
export type OpenPathResult = { ok: boolean; error?: string; path?: string }

// ----- Zoom control --------------------------------------------------------
// Defaults: slightly compressed UI for laptop screens; user can override with
// Ctrl + wheel / Ctrl + plus / Ctrl + minus / Ctrl + 0. Persisted across runs
// via localStorage on the SPA origin.
const ZOOM_KEY = "hivehack.desktop.zoomFactor"
const ZOOM_MIN = 0.5
const ZOOM_MAX = 2.0
const ZOOM_STEP = 0.05
const ZOOM_DEFAULT = 0.9

function clampZoom(z: number): number {
  if (!Number.isFinite(z)) return ZOOM_DEFAULT
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Number(z.toFixed(3))))
}

function loadInitialZoom(): number {
  try {
    const raw = localStorage.getItem(ZOOM_KEY)
    const v = raw ? parseFloat(raw) : NaN
    return clampZoom(Number.isFinite(v) ? v : ZOOM_DEFAULT)
  } catch {
    return ZOOM_DEFAULT
  }
}

function applyZoom(z: number) {
  const c = clampZoom(z)
  webFrame.setZoomFactor(c)
  try {
    localStorage.setItem(ZOOM_KEY, String(c))
  } catch {
    /* ignore quota errors */
  }
}

function adjustZoom(delta: number) {
  applyZoom(webFrame.getZoomFactor() + delta)
}

// Apply once on document load.
window.addEventListener("DOMContentLoaded", () => {
  applyZoom(loadInitialZoom())
})

// Ctrl + wheel — zoom in/out. Use capture phase + non-passive so the page
// cannot intercept and scroll instead.
window.addEventListener(
  "wheel",
  (e: WheelEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return
    e.preventDefault()
    e.stopPropagation()
    // deltaY: positive = scroll down -> zoom out; invert sign.
    const step = e.deltaY > 0 ? -ZOOM_STEP : ZOOM_STEP
    adjustZoom(step)
  },
  { passive: false, capture: true },
)

// Ctrl/Cmd + (+ / - / 0) accelerators.
window.addEventListener(
  "keydown",
  (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey)) return
    if (e.key === "=" || e.key === "+") {
      e.preventDefault()
      adjustZoom(ZOOM_STEP)
    } else if (e.key === "-" || e.key === "_") {
      e.preventDefault()
      adjustZoom(-ZOOM_STEP)
    } else if (e.key === "0") {
      e.preventDefault()
      applyZoom(ZOOM_DEFAULT)
    }
  },
  { capture: true },
)


type AsyncStorage = {
  getItem(key: string): Promise<string | null>
  setItem(key: string, value: string): Promise<void>
  removeItem(key: string): Promise<void>
}

const storage: (name?: string) => AsyncStorage = (name) => ({
  getItem: (key) => ipcRenderer.invoke("hivehack:storage-get", name ?? "default", key),
  setItem: (key, value) => ipcRenderer.invoke("hivehack:storage-set", name ?? "default", key, value),
  removeItem: (key) => ipcRenderer.invoke("hivehack:storage-remove", name ?? "default", key),
})

// Minimal, deliberately narrow IPC surface exposed to the renderer.
// The renderer talks to HiveHack purely over HTTP against the sidecar URL,
// so we only need a few host-control hooks here.
contextBridge.exposeInMainWorld("hivehackDesktop", {
  version: process.env.HIVEHACK_DESKTOP_VERSION ?? "0.0.0-dev",
  platform: process.platform,
  arch: process.arch,
  /** Returns the sidecar base URL the main process is currently bound to. */
  getServerUrl: (): Promise<string> => ipcRenderer.invoke("hivehack:get-server-url"),
  /** Returns the absolute path to the desktop log directory (for support). */
  getLogsDir: (): Promise<string> => ipcRenderer.invoke("hivehack:get-logs-dir"),
  /** Reveal the log directory in the OS file explorer. */
  openLogs: (): Promise<void> => ipcRenderer.invoke("hivehack:open-logs"),
  /** Reveal an arbitrary path in the OS file explorer. */
  openPath: (path: string): Promise<OpenPathResult> => ipcRenderer.invoke("hivehack:open-path", path),
  /** Trigger an explicit auto-update check. */
  checkForUpdates: (): Promise<void> => ipcRenderer.invoke("hivehack:check-updates"),
  /** Launch Microsoft Edge with the given URL (falls back to default browser). */
  openInEdge: (url: string): Promise<boolean> => ipcRenderer.invoke("hivehack:open-in-edge", url),
  homeReady: (payload?: { route?: string; projects?: number; skills?: number }) =>
    ipcRenderer.send("hivehack:home-ready", payload ?? {}),
  /** Receive deep-link payloads (hivehack://...) sent from the OS. */
  onDeepLink: (cb: (url: string) => void) => {
    const listener = (_: unknown, url: string) => cb(url)
    ipcRenderer.on("hivehack:deep-link", listener)
    return () => ipcRenderer.removeListener("hivehack:deep-link", listener)
  },
  /** Minimise the window that owns this webContents (frameless titlebar btn). */
  minimizeWindow: () => ipcRenderer.send("hivehack:window-minimize"),
  /** Close the window that owns this webContents. */
  closeWindow: () => ipcRenderer.send("hivehack:window-close"),
  /** Subscribe to periodic CPU+MEM pushes. Returns an unsubscribe function. */
  onSysMetrics: (cb: (metrics: { cpu: number; mem: number }) => void): (() => void) => {
    const listener = (_: unknown, metrics: { cpu: number; mem: number }) => cb(metrics)
    ipcRenderer.on("hivehack:sysmetrics", listener)
    return () => ipcRenderer.removeListener("hivehack:sysmetrics", listener)
  },
  /** Update the native titleBarOverlay colors for light/dark theme. */
  setOverlayTheme: (dark: boolean): Promise<void> => ipcRenderer.invoke("hivehack:set-overlay-theme", dark),
  /** Persistent key-value storage backed by the main process filesystem. */
  storage,
})

declare global {
  interface Window {
    hivehackDesktop: {
      version: string
      platform: NodeJS.Platform
      arch: string
      getServerUrl(): Promise<string>
      getLogsDir(): Promise<string>
      openLogs(): Promise<void>
      openPath(path: string): Promise<OpenPathResult>
      checkForUpdates(): Promise<void>
      minimizeWindow(): void
      closeWindow(): void
      openInEdge(url: string): Promise<boolean>
      homeReady(payload?: { route?: string; projects?: number; skills?: number }): void
      onDeepLink(cb: (url: string) => void): () => void
      onSysMetrics(cb: (metrics: { cpu: number; mem: number }) => void): () => void
      setOverlayTheme(dark: boolean): Promise<void>
      storage(name?: string): AsyncStorage
    }
  }
}
