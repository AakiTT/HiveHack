import { Tray, Menu, nativeImage, BrowserWindow, app, shell } from "electron"
import path from "node:path"
import { Paths } from "./paths"
import { Logger } from "./logger"

let tray: Tray | null = null

export function createTray(getWindow: () => BrowserWindow | null, onCheckUpdates?: () => void) {
  if (tray) return tray
  let icon = nativeImage.createFromPath(Paths.iconPath())
  if (icon.isEmpty()) {
    // Last-resort transparent 16x16 so Tray() never crashes on a bad path.
    icon = nativeImage.createEmpty()
  }
  // macOS uses template images; resize for taskbar density.
  if (process.platform === "darwin") icon.setTemplateImage(true)

  tray = new Tray(icon.resize({ width: 18, height: 18 }))
  tray.setToolTip("HiveHack")

  const menu = Menu.buildFromTemplate([
    {
      label: "Show HiveHack",
      click: () => {
        const win = getWindow()
        if (!win) return
        if (win.isMinimized()) win.restore()
        win.show()
        win.focus()
      },
    },
    {
      label: "Open logs folder",
      click: () => shell.openPath(app.getPath("logs")).catch((e) => Logger.warn(e)),
    },
    {
      label: "Check for updates...",
      click: () => onCheckUpdates?.(),
    },
    { type: "separator" },
    {
      label: "Quit",
      click: () => {
        app.quit()
      },
    },
  ])
  tray.setContextMenu(menu)
  tray.on("click", () => {
    const win = getWindow()
    if (!win) return
    win.isVisible() ? win.hide() : win.show()
  })
  return tray
}

export function destroyTray() {
  if (tray && !tray.isDestroyed()) {
    tray.destroy()
    tray = null
  }
}
