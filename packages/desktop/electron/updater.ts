import { app, dialog } from "electron"
import { Logger } from "./logger"

// Auto-update is opt-in: only wire up electron-updater when a feed URL has
// been configured at build time (electron-builder publish channel). Otherwise
// `checkForUpdates` becomes a no-op so dev / sideload builds don't try to
// hit a missing GitHub release feed.
let initialised = false
let autoUpdater: typeof import("electron-updater").autoUpdater | null = null

function shouldEnable(): boolean {
  if (!app.isPackaged) return false
  if (process.env.HIVEHACK_DISABLE_UPDATER === "1") return false
  return true
}

export function initUpdater() {
  if (initialised) return
  initialised = true
  if (!shouldEnable()) {
    Logger.info("[updater] disabled (dev or HIVEHACK_DISABLE_UPDATER=1)")
    return
  }
  try {
    // Lazy-load so dev builds don't pay for it.
    autoUpdater = require("electron-updater").autoUpdater
    autoUpdater!.logger = Logger as unknown as Console
    autoUpdater!.autoDownload = true
    autoUpdater!.autoInstallOnAppQuit = true
    autoUpdater!.on("error", (err) => Logger.error(`[updater] ${err.message}`))
    autoUpdater!.on("update-available", (info) =>
      Logger.info(`[updater] update available: ${info.version}`),
    )
    autoUpdater!.on("update-downloaded", (info) => {
      Logger.info(`[updater] update downloaded: ${info.version} (will install on quit)`)
    })
    void autoUpdater!.checkForUpdatesAndNotify().catch((e) => Logger.warn(`[updater] ${e}`))
  } catch (e) {
    Logger.warn(`[updater] failed to initialise: ${(e as Error).message}`)
  }
}

export async function checkForUpdatesInteractive() {
  if (!shouldEnable() || !autoUpdater) {
    await dialog.showMessageBox({
      type: "info",
      message: "Updates are not configured for this build.",
      detail: "This is a development or unsigned build. Download a fresh release manually.",
    })
    return
  }
  try {
    const result = await autoUpdater.checkForUpdates()
    if (!result || !result.updateInfo) {
      await dialog.showMessageBox({ type: "info", message: "You're already on the latest version." })
    }
  } catch (err) {
    Logger.error(`[updater] manual check failed: ${(err as Error).message}`)
    await dialog.showMessageBox({
      type: "error",
      message: "Failed to check for updates.",
      detail: (err as Error).message,
    })
  }
}
