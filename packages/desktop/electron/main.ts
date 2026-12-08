import { app, BrowserWindow, ipcMain, shell, session, Menu } from "electron"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { spawn } from "node:child_process"
import fs from "node:fs"
import fsPromises from "node:fs/promises"
import { Sidecar } from "./sidecar"
import { Paths } from "./paths"
import { Logger, logsDir } from "./logger"
import { createTray, destroyTray } from "./tray"
import { initUpdater, checkForUpdatesInteractive } from "./updater"
import { Splash } from "./splash"

// =============================================================================
// HiveHack Electron main process
//
// Lifecycle:
//   1. Acquire single-instance lock (subsequent launches focus the existing window).
//   2. Register the `hivehack://` deep-link scheme.
//   3. Spawn the Bun sidecar; wait for it to report a listening URL.
//   4. Open a BrowserWindow pointed at the sidecar.
//   5. Wire up tray, IPC, auto-updater, deep-link forwarding.
// =============================================================================

app.name = "HiveHack"
// Windows silently drops Toast notifications unless the process declares an
// AppUserModelID. The NSIS installer registers Start Menu shortcuts with this
// exact AUMID (electron-builder appId), so renderer web Notifications resolve
// to the installed HiveHack app. Without this call, system notifications
// (e.g. vulnerability popups) fail silently even when everything else works.
app.setAppUserModelId("io.hivehack.desktop")
const DEEP_LINK_SCHEME = "hivehack"
let mainWindow: BrowserWindow | null = null
let sidecar: Sidecar | null = null
let pendingDeepLinks: string[] = []
let resolveHomeReady: (() => void) | null = null
// Buffer home-ready if the renderer fires it before waitForHomeReady registers
// (mount happens right after did-finish-load — the IPC can win the race).
let homeReadyFired = false

// --- Renderer crash recovery -------------------------------------------------
// When the renderer (or GPU) process crashes the window goes black and JS is
// dead, so recovery must live in the main process. We auto-reload up to
// CRASH_MAX_RETRIES within a rolling CRASH_WINDOW_MS; beyond that we stop
// retrying and show a diagnostic window so the user isn't stuck on a black
// screen in a crash loop.
const CRASH_WINDOW_MS = 60_000
const CRASH_MAX_RETRIES = 3
let crashCount = 0
let lastCrashTime = 0

// --- Single-instance lock --------------------------------------------------
const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on("second-instance", (_event, argv) => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore()
      mainWindow.show()
      mainWindow.focus()
    }
    // Forward any deep-link argv from the second invocation.
    const url = argv.find((a) => a.startsWith(`${DEEP_LINK_SCHEME}://`))
    if (url) handleDeepLink(url)
  })
}

// --- Deep-link registration ------------------------------------------------
if (process.defaultApp && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME, process.execPath, [path.resolve(process.argv[1]!)])
} else {
  app.setAsDefaultProtocolClient(DEEP_LINK_SCHEME)
}

app.on("open-url", (event, url) => {
  event.preventDefault()
  handleDeepLink(url)
})

function handleDeepLink(url: string) {
  Logger.info(`[deep-link] ${url}`)
  if (mainWindow && !mainWindow.webContents.isLoading()) {
    mainWindow.webContents.send("hivehack:deep-link", url)
  } else {
    pendingDeepLinks.push(url)
  }
}

// --- App ready -------------------------------------------------------------
app.whenReady().then(async () => {
  Logger.info(
    `[main] starting HiveHack desktop ` +
      `v${process.env.HIVEHACK_DESKTOP_VERSION ?? "?"} on ${process.platform}-${process.arch}`,
  )

  configureSession()
  registerIpc()

  // 1) Splash up immediately so the user has visual feedback within ~200ms.
  const splash = new Splash()
  splash.show()
  splash.setVersion(process.env.HIVEHACK_DESKTOP_VERSION ?? "0.1.0")

  splash.progress(5, "唤醒核心运行时...")

  // 2) Spawn the sidecar; we cannot create the main window until it is up.
  sidecar = new Sidecar()
  Sidecar.activeInstance = sidecar
  splash.progress(15, "启动引擎...")
  let serverUrl: URL
  try {
    serverUrl = await sidecar.start()
  } catch (err) {
    Logger.error(`[main] sidecar failed to start: ${(err as Error).message}`)
    splash.closeImmediately()
    showFatalErrorWindow(err as Error)
    return
  }
  splash.progress(45, "建立本地通信通道...")

  // 3) Warm up the sidecar by hitting a few critical endpoints in parallel.
  // Failures are non-fatal — the SPA can still load and report partial state.
  await warmUpSidecar(serverUrl, splash)

  // 4) Pre-load the SPA off-screen so when we swap windows there is no flash.
  splash.progress(92, "渲染界面...")
  mainWindow = createWindow(serverUrl)
  createTray(() => mainWindow, () => void checkForUpdatesInteractive())
  initUpdater()

  mainWindow.webContents.once("did-finish-load", async () => {
    splash.progress(96, "等待中...")
    await waitForHomeReady(mainWindow!, 8000)
    splash.progress(100, "请阅读并确认免责声明")

    // Disclaimer gate displayed inside the splash window itself.
    // The user must explicitly accept; otherwise the app quits.
    const accepted = await splash.awaitDisclaimer()
    if (!accepted) {
      Logger.info("[disclaimer] user rejected — quitting")
      splash.closeImmediately()
      app.quit()
      return
    }
    Logger.info("[disclaimer] user accepted")

    await new Promise((r) => setTimeout(r, 200))
    await splash.fadeOutAndClose()

    mainWindow?.show()
    mainWindow?.focus()

    // Drain any deep-link payloads that arrived before the window existed.
    for (const url of pendingDeepLinks.splice(0)) {
      mainWindow?.webContents.send("hivehack:deep-link", url)
    }
  })
})

// =============================================================================
// Sidecar warm-up
// =============================================================================

interface WarmupStep {
  pct: number
  msg: string
  /** Endpoint to probe (relative to serverUrl). Skipped if undefined. */
  path?: string
  /** Optional max time before the step is treated as soft-failed. */
  timeoutMs?: number
}

const WARMUP_STEPS: WarmupStep[] = [
  { pct: 55, msg: "加载全局配置...", path: "/config", timeoutMs: 4000 },
  { pct: 65, msg: "扫描技能库 (Skills)...", path: "/skill", timeoutMs: 4000 },
  { pct: 75, msg: "枚举模型 Provider...", path: "/provider", timeoutMs: 4000 },
  { pct: 85, msg: "校验权限策略...", path: "/permission", timeoutMs: 3000 },
]

async function warmUpSidecar(serverUrl: URL, splash: Splash) {
  for (const step of WARMUP_STEPS) {
    splash.progress(step.pct, step.msg)
    if (!step.path) continue
    const target = new URL(step.path, serverUrl).toString()
    const ctrl = new AbortController()
    const timer = setTimeout(() => ctrl.abort(), step.timeoutMs ?? 4000)
    try {
      const r = await fetch(target, { signal: ctrl.signal, headers: { accept: "application/json" } })
      Logger.debug(`[warmup] GET ${target} -> ${r.status}`)
      // Drain body so the connection is reusable.
      await r.text().catch(() => "")
    } catch (e) {
      // 404 / network error / abort — log and continue. The SPA will retry.
      Logger.warn(`[warmup] ${target} failed: ${(e as Error).message}`)
    } finally {
      clearTimeout(timer)
    }
  }
}

async function waitForHomeReady(win: BrowserWindow, timeoutMs: number) {
  if (win.isDestroyed()) return
  if (homeReadyFired) return
  await new Promise<void>((resolve) => {
    let timer: NodeJS.Timeout
    const done = () => {
      clearTimeout(timer)
      win.off("closed", done)
      if (resolveHomeReady === done) resolveHomeReady = null
      resolve()
    }
    timer = setTimeout(() => {
      Logger.warn(`[startup] home-ready timeout after ${timeoutMs}ms; showing window anyway`)
      done()
    }, timeoutMs)
    win.once("closed", done)
    resolveHomeReady = done
  })
}

app.on("window-all-closed", () => {
  // On macOS we keep the app in the dock until Cmd+Q. Elsewhere, quit.
  if (process.platform !== "darwin") app.quit()
})

app.on("activate", async () => {
  if (BrowserWindow.getAllWindows().length === 0 && sidecar) {
    const url = sidecar.getUrl()
    if (url) mainWindow = createWindow(url)
  }
})

app.on("before-quit", () => {
  destroyTray()
})

// --- Session / security ----------------------------------------------------
function configureSession() {
  const ses = session.defaultSession

  // The renderer is loaded via http://127.0.0.1:<port>/ and only ever talks
  // to that origin. Block any attempt to navigate elsewhere; external links
  // are explicitly opened in the user's default browser.
  ses.webRequest.onBeforeRequest({ urls: ["*://*/*"] }, (details, cb) => {
    try {
      const u = new URL(details.url)
      const allowed =
        u.hostname === "127.0.0.1" ||
        u.hostname === "localhost" ||
        // Allow CDN-style hosts the SPA may legitimately fetch (fonts, icons).
        u.hostname.endsWith(".hivehack.io") ||
        u.protocol === "data:" ||
        u.protocol === "blob:"
      if (!allowed && (details.resourceType === "mainFrame" || details.resourceType === "subFrame")) {
        Logger.warn(`[security] blocking nav to ${details.url}`)
        cb({ cancel: true })
        return
      }
    } catch {
      /* malformed url, allow electron to handle */
    }
    cb({})
  })
}

// --- Window ----------------------------------------------------------------
function createWindow(serverUrl: URL): BrowserWindow {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 600,
    backgroundColor: "#0a0a0a",
    show: false,
    autoHideMenuBar: true,
    icon: Paths.iconPath(),
    title: "HiveHack",
    titleBarStyle: "hidden",
    titleBarOverlay: {
      color: "#0a0a0a",
      symbolColor: "#888888",
      height: 32,
    },
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      // The sidecar already sets a strict CSP via its SPA serve handler.
    },
  })

  // Hide the default menu in production; keep it in dev for DevTools shortcut.
  if (!Paths.isDev) Menu.setApplicationMenu(null)

  // Prevent the renderer from popping new BrowserWindows. External targets
  // are pushed to the OS browser instead.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost")) {
      return { action: "allow" }
    }
    openExternal(url)
    return { action: "deny" }
  })

  win.webContents.on("will-navigate", (event, url) => {
    if (!url.startsWith(serverUrl.origin)) {
      event.preventDefault()
      openExternal(url)
    }
  })

  // Note: we deliberately do NOT show on `ready-to-show`. The splash window
  // owns the foreground until `did-finish-load` fires and the splash fades.

  win.on("closed", () => {
    if (mainWindow === win) mainWindow = null
  })

  // Auto-reload on renderer crash (the most common cause of the "black screen"
  // when switching into a long session). GPU crashes are handled at the app
  // level via `child-process-gone` below.
  win.webContents.on("render-process-gone", (_event, details) => {
    Logger.error(
      `[main] render-process-gone: reason=${details.reason} exitCode=${details.exitCode}`,
    )
    recoverRenderer(win, `渲染进程崩溃（${details.reason}）`)
  })

  void win.loadURL(serverUrl.toString())
  return win
}

// GPU process crashes also produce a black screen even though the renderer
// process itself is still alive. Reload the page so Chromium re-acquires a
// fresh GPU process and repaints.
app.on("child-process-gone", (_event, details) => {
  if (details.type !== "GPU") return
  Logger.error(`[main] child-process-gone: type=${details.type} reason=${details.reason}`)
  recoverRenderer(mainWindow, `GPU 进程崩溃（${details.reason}）`)
})

function recoverRenderer(win: BrowserWindow | null, reason: string) {
  if (!win || win.isDestroyed()) return

  const now = Date.now()
  if (now - lastCrashTime > CRASH_WINDOW_MS) crashCount = 0
  crashCount += 1
  lastCrashTime = now

  if (crashCount > CRASH_MAX_RETRIES) {
    Logger.error(
      `[main] renderer crashed ${crashCount} times within ${CRASH_WINDOW_MS}ms — giving up auto-reload`,
    )
    showCrashRecoveryWindow(win, reason, crashCount)
    return
  }

  Logger.info(`[main] reloading renderer after crash (${crashCount}/${CRASH_MAX_RETRIES}): ${reason}`)
  win.webContents.reload()
}

function showFatalErrorWindow(err: Error) {
  const win = new BrowserWindow({
    width: 720,
    height: 480,
    title: "HiveHack — startup failed",
    autoHideMenuBar: true,
    backgroundColor: "#0a0a0a",
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  })
  const html = `<!doctype html><html><head><meta charset="utf-8"/>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'"/>
    <style>
      body{margin:0;padding:32px;font-family:Inter,system-ui,sans-serif;background:#0a0a0a;color:#eaeaea}
      h1{margin-top:0;font-size:18px}
      pre{background:#161616;padding:16px;border-radius:6px;white-space:pre-wrap;font-size:12px;line-height:1.5;border:1px solid #222}
      a{color:#7fb6ff}
    </style></head><body>
    <h1>HiveHack failed to start its background service.</h1>
    <p>Check the log directory for details:</p>
    <pre>${escapeHtml(logsDir())}</pre>
    <p>Error:</p>
    <pre>${escapeHtml(err.stack ?? err.message)}</pre>
  </body></html>`
  void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
  mainWindow = win
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) =>
    c === "&" ? "&amp;" : c === "<" ? "&lt;" : c === ">" ? "&gt;" : c === '"' ? "&quot;" : "&#39;",
  )
}

function showCrashRecoveryWindow(win: BrowserWindow, reason: string, count: number) {
  if (win.isDestroyed()) return
  // Reset the crash window so the user's next manual reload gets a fresh
  // quota of auto-retries instead of instantly hitting the limit again.
  crashCount = 0
  lastCrashTime = 0

  const serverUrl = sidecar?.getUrl()?.toString() ?? ""
  const reload = serverUrl
    ? `<a href="${escapeHtml(serverUrl)}" style="display:inline-block;margin-top:8px;padding:10px 24px;font-size:14px;background:#2563eb;color:#fff;text-decoration:none;border-radius:6px;font-family:inherit">重新加载应用</a>`
    : `<p style="color:#f87171">无法定位后端地址,请重启应用。</p>`

  const html = `<!doctype html><html><head><meta charset="utf-8"/>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' 'unsafe-inline'"/>
    <style>
      body{margin:0;padding:40px;font-family:Inter,system-ui,sans-serif;background:#0a0a0a;color:#eaeaea;display:flex;flex-direction:column;align-items:center;justify-content:center;height:100vh;gap:8px;text-align:center}
      h1{margin:0;font-size:20px;font-weight:600}
      p{margin:0;color:#888;font-size:13px;line-height:1.6;max-width:480px}
      .reason{color:#f59e0b;font-size:12px;font-family:ui-monospace,monospace}
      .log{margin-top:12px;font-size:11px;color:#555}
    </style></head><body>
    <h1>页面渲染崩溃,已自动尝试恢复 ${count} 次</h1>
    <p class="reason">${escapeHtml(reason)}</p>
    <p>通常是某个会话历史过长或单条工具输出过大,导致渲染进程内存溢出。点击下方按钮重新加载应用;如果反复崩溃,请打开一个较短的新会话。</p>
    ${reload}
    <p class="log">日志目录:${escapeHtml(logsDir())}</p>
  </body></html>`
  void win.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(html))
}

// --- Renderer storage ------------------------------------------------------
// The sidecar binds to a random localhost port on every launch, so the SPA
// origin (and therefore localStorage) changes each run. Persist UI state
// through the main process filesystem instead so it survives restarts.
const STORAGE_DIR = path.join(app.getPath("userData"), "storage")

function storageFileName(name?: string): string {
  const base = name ?? "default"
  return base.replace(/[\\/]/g, "_") + ".json"
}

async function readStorageFile(name?: string): Promise<Record<string, string>> {
  await fsPromises.mkdir(STORAGE_DIR, { recursive: true })
  const file = path.join(STORAGE_DIR, storageFileName(name))
  try {
    const raw = await fsPromises.readFile(file, "utf8")
    const parsed = JSON.parse(raw)
    if (typeof parsed === "object" && parsed !== null) return parsed as Record<string, string>
  } catch (error) {
    // Missing or corrupt file — start empty.
    Logger.debug(`[storage] failed to read ${file}: ${(error as Error).message}`)
  }
  return {}
}

// Serialize read-modify-write cycles per storage file. ipcMain.handle runs
// concurrently: without this queue two overlapping set/remove calls each read
// the old file and the later write silently drops the earlier one's key —
// which is how low-frequency keys (e.g. sidebar session marks) vanished while
// high-frequency keys (layout, notifications) kept rewriting themselves.
const storageLocks = new Map<string, Promise<unknown>>()

function storageQueue<T>(name: string | undefined, task: () => Promise<T>): Promise<T> {
  const file = storageFileName(name)
  const prev = storageLocks.get(file) ?? Promise.resolve()
  const next = prev.then(task, task)
  storageLocks.set(
    file,
    next.catch(() => undefined),
  )
  return next
}

async function writeStorageFile(name: string | undefined, data: Record<string, string>): Promise<void> {
  await fsPromises.mkdir(STORAGE_DIR, { recursive: true })
  const file = path.join(STORAGE_DIR, storageFileName(name))
  try {
    await fsPromises.writeFile(file, JSON.stringify(data), "utf8")
  } catch (error) {
    Logger.error(`[storage] failed to write ${file}: ${(error as Error).message}`)
    throw error
  }
}

// --- Opening local paths ----------------------------------------------------
// Handing a path that does not exist to the shell makes Windows pop its own
// modal "Windows 找不到文件" dialog on top of the app (and there is nothing the
// renderer can do about it). Everything that opens a local path goes through
// these two helpers so a missing file turns into a value the renderer can show
// as an in-app toast instead.
type OpenPathResult = { ok: boolean; error?: string; path?: string }

function exists(target: string): boolean {
  try {
    fs.accessSync(target)
    return true
  } catch {
    return false
  }
}

async function openLocal(target: string): Promise<OpenPathResult> {
  if (!exists(target)) {
    Logger.warn(`[open-path] path does not exist: ${target}`)
    return { ok: false, error: "not-found", path: target }
  }
  const error = await shell.openPath(target)
  if (error) {
    Logger.warn(`[open-path] shell refused ${target}: ${error}`)
    return { ok: false, error, path: target }
  }
  return { ok: true, path: target }
}

/** Open an external target (http/https/file) without ever handing a missing
 *  local path to the OS shell. */
function openExternal(target: string) {
  if (target.startsWith("file:")) {
    let local: string
    try {
      local = fileURLToPath(target)
    } catch {
      Logger.warn(`[open-external] invalid file url: ${target}`)
      return
    }
    void openLocal(local)
    return
  }
  void shell.openExternal(target)
}

// --- IPC -------------------------------------------------------------------
function registerIpc() {
  ipcMain.handle("hivehack:get-server-url", () => sidecar?.getUrl()?.toString() ?? null)
  ipcMain.handle("hivehack:get-logs-dir", () => logsDir())
  ipcMain.handle("hivehack:open-logs", () => shell.openPath(logsDir()))
  ipcMain.handle("hivehack:open-path", async (_evt, rawPath: unknown): Promise<OpenPathResult> => {
    const target = typeof rawPath === "string" ? rawPath.trim() : ""
    if (!target) return { ok: false, error: "empty-path" }
    return openLocal(target)
  })
  ipcMain.handle("hivehack:check-updates", () => checkForUpdatesInteractive())
  ipcMain.handle("hivehack:open-in-edge", (_evt, rawUrl: unknown) => {
    const url = typeof rawUrl === "string" ? rawUrl : ""
    if (!/^https?:\/\//i.test(url)) return false
    if (process.platform === "win32") {
      // Try common install paths first; fall back to msedge.exe on PATH and
      // finally to the system default browser.
      const candidates = [
        process.env["ProgramFiles(x86)"] && path.join(process.env["ProgramFiles(x86)"]!, "Microsoft/Edge/Application/msedge.exe"),
        process.env["ProgramFiles"] && path.join(process.env["ProgramFiles"]!, "Microsoft/Edge/Application/msedge.exe"),
        process.env["LOCALAPPDATA"] && path.join(process.env["LOCALAPPDATA"]!, "Microsoft/Edge/Application/msedge.exe"),
      ].filter((p): p is string => !!p)
      const exe = candidates.find((p) => { try { return fs.existsSync(p) } catch { return false } }) ?? "msedge.exe"
      try {
        const child = spawn(exe, [url], { detached: true, stdio: "ignore", windowsHide: false })
        child.on("error", () => { void shell.openExternal(url) })
        child.unref()
        return true
      } catch {
        void shell.openExternal(url)
        return false
      }
    }
    if (process.platform === "darwin") {
      try {
        const child = spawn("open", ["-a", "Microsoft Edge", url], { detached: true, stdio: "ignore" })
        child.on("error", () => { void shell.openExternal(url) })
        child.unref()
        return true
      } catch {
        void shell.openExternal(url)
        return false
      }
    }
    // Linux: try `microsoft-edge` then fall back.
    try {
      const child = spawn("microsoft-edge", [url], { detached: true, stdio: "ignore" })
      child.on("error", () => { void shell.openExternal(url) })
      child.unref()
      return true
    } catch {
      void shell.openExternal(url)
      return false
    }
  })
  ipcMain.on("hivehack:home-ready", (event, payload) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return
    Logger.info(`[startup] home-ready ${JSON.stringify(payload ?? {})}`)
    homeReadyFired = true
    resolveHomeReady?.()
  })
  // Generic frameless-titlebar helpers — act on whichever BrowserWindow owns
  // the sender's webContents (splash or main). Safe to call from any window.
  ipcMain.on("hivehack:window-minimize", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) win.minimize()
  })
  ipcMain.on("hivehack:window-close", (event) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (win && !win.isDestroyed()) win.close()
  })
  ipcMain.handle("hivehack:set-overlay-theme", (event, dark: boolean) => {
    const win = BrowserWindow.fromWebContents(event.sender)
    if (!win || win.isDestroyed()) return
    try {
      win.setTitleBarOverlay({
        color: dark ? "#000000" : "#ffffff",
        symbolColor: dark ? "#888888" : "#333333",
      })
    } catch { /* setTitleBarOverlay not available on all platforms */ }
  })

  ipcMain.handle("hivehack:storage-get", (_evt, rawName: unknown, rawKey: unknown) => {
    const name = typeof rawName === "string" ? rawName : undefined
    const key = typeof rawKey === "string" ? rawKey : ""
    return storageQueue(name, async () => {
      const data = await readStorageFile(name)
      return data[key] ?? null
    })
  })
  ipcMain.handle("hivehack:storage-set", (_evt, rawName: unknown, rawKey: unknown, rawValue: unknown) => {
    const name = typeof rawName === "string" ? rawName : undefined
    const key = typeof rawKey === "string" ? rawKey : ""
    const value = typeof rawValue === "string" ? rawValue : ""
    return storageQueue(name, async () => {
      const data = await readStorageFile(name)
      data[key] = value
      await writeStorageFile(name, data)
    })
  })
  ipcMain.handle("hivehack:storage-remove", (_evt, rawName: unknown, rawKey: unknown) => {
    const name = typeof rawName === "string" ? rawName : undefined
    const key = typeof rawKey === "string" ? rawKey : ""
    return storageQueue(name, async () => {
      const data = await readStorageFile(name)
      delete data[key]
      await writeStorageFile(name, data)
    })
  })

  // Push CPU + memory metrics to renderer every 2 s.
  let prevTimes = os.cpus().map((c) => ({ ...c.times }))
  const pushMetrics = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    const cpus = os.cpus()
    let idle = 0, total = 0
    cpus.forEach((cpu, i) => {
      const prev = prevTimes[i] ?? cpu.times
      const dt = (Object.values(cpu.times) as number[]).reduce((a, b) => a + b, 0)
             - (Object.values(prev) as number[]).reduce((a, b) => a + b, 0)
      const di = cpu.times.idle - prev.idle
      idle += di; total += dt
    })
    prevTimes = cpus.map((c) => ({ ...c.times }))
    const cpu = total > 0 ? Math.round(((total - idle) / total) * 1000) / 10 : 0
    const mem = Math.round((1 - os.freemem() / os.totalmem()) * 1000) / 10
    mainWindow.webContents.send("hivehack:sysmetrics", { cpu, mem })
  }
  const metricsTimer = setInterval(pushMetrics, 2000)
  app.on("before-quit", () => clearInterval(metricsTimer))
}
