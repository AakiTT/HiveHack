import log from "electron-log/main"
import { app } from "electron"

// Centralised logging. electron-log writes to:
//   - Linux:   ~/.config/<appName>/logs/desktop.log
//   - macOS:   ~/Library/Logs/<appName>/desktop.log
//   - Windows: %USERPROFILE%\AppData\Roaming\<appName>\logs\desktop.log
log.transports.file.fileName = "desktop.log"
log.transports.file.maxSize = 5 * 1024 * 1024 // 5 MB rolling
log.transports.console.level = process.env.HIVEHACK_DESKTOP_ENV === "development" ? "debug" : "info"
log.transports.file.level = "info"
log.initialize?.({ preload: true })

export function logsDir() {
  return app.getPath("logs")
}

export const Logger = {
  info: (...args: unknown[]) => log.info(...args),
  warn: (...args: unknown[]) => log.warn(...args),
  error: (...args: unknown[]) => log.error(...args),
  debug: (...args: unknown[]) => log.debug(...args),
}
