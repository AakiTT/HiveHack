import { BrowserWindow, screen } from "electron"
import path from "node:path"
import { Logger } from "./logger"

// Frameless, transparent, always-on-top splash window that runs while the
// Bun sidecar is spawning, the SPA is being fetched and skill / provider /
// config endpoints are warming up. Exposes a tiny imperative API the main
// process can drive via webContents.executeJavaScript:
//
//   splash.progress(pct, msg)
//   splash.setVersion(v)
//   splash.fadeOutAndClose()

export class Splash {
  private win: BrowserWindow | null = null

  show(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win

    const display = screen.getPrimaryDisplay()
    const W = 1024
    const H = 640
    const x = Math.round(display.workArea.x + (display.workArea.width - W) / 2)
    const y = Math.round(display.workArea.y + (display.workArea.height - H) / 2)

    this.win = new BrowserWindow({
      width: W,
      height: H,
      x,
      y,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      minimizable: true,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: false,
      show: false,
      hasShadow: false,
      backgroundColor: "#00000000",
      title: "HiveHack",
      webPreferences: {
        // Reuse the main-window preload so the splash HTML can call
        // window.hivehackDesktop.minimizeWindow() / closeWindow() for the
        // custom titlebar buttons (the window is frameless).
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })

    // Splash ships next to main.cjs (build.mjs copies it in).
    const file = path.join(__dirname, "splash.html")
    void this.win.loadFile(file).catch((e) => Logger.error(`[splash] load failed: ${e}`))

    this.win.once("ready-to-show", () => this.win?.show())
    this.win.on("closed", () => {
      this.win = null
    })
    return this.win
  }

  progress(pct: number, msg?: string) {
    const w = this.win
    if (!w || w.isDestroyed()) return
    const safeMsg = JSON.stringify(msg ?? "")
    void w.webContents
      .executeJavaScript(`window.__hivehackSplash && window.__hivehackSplash(${pct}, ${safeMsg})`)
      .catch(() => {})
  }

  setVersion(v: string) {
    const w = this.win
    if (!w || w.isDestroyed()) return
    void w.webContents
      .executeJavaScript(`window.__hivehackSplashSetVersion && window.__hivehackSplashSetVersion(${JSON.stringify(v)})`)
      .catch(() => {})
  }

  /**
   * Show the disclaimer overlay inside the splash window and wait for the
   * user's choice. Resolves true on accept, false on reject. Resolves false
   * if the splash has been destroyed before a choice is made.
   */
  async awaitDisclaimer(): Promise<boolean> {
    const w = this.win
    if (!w || w.isDestroyed()) return false
    try {
      const accepted = await w.webContents.executeJavaScript(
        "window.__hivehackSplashAwaitDisclaimer && window.__hivehackSplashAwaitDisclaimer()",
        true,
      )
      return accepted === true
    } catch (e) {
      Logger.error(`[splash] awaitDisclaimer failed: ${e}`)
      return false
    }
  }

  /** Fade out then close. Resolves after the close happens. */
  async fadeOutAndClose(durationMs = 500): Promise<void> {
    const w = this.win
    if (!w || w.isDestroyed()) return
    try {
      await w.webContents.executeJavaScript("window.__hivehackSplashFadeOut && window.__hivehackSplashFadeOut()")
    } catch {
      /* ignore */
    }
    await new Promise((r) => setTimeout(r, durationMs))
    if (w && !w.isDestroyed()) w.close()
    this.win = null
  }

  closeImmediately() {
    if (this.win && !this.win.isDestroyed()) this.win.close()
    this.win = null
  }
}
