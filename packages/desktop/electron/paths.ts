import path from "node:path"
import fs from "node:fs"
import { app } from "electron"

// Resolve runtime paths for the bundled HiveHack sidecar binary and web
// assets. In dev we read from the repo's dist-exe/ output (or fall back to
// running the TypeScript source via Bun). In production we read from the
// asar-unpacked resources/ directory shipped with the installer.
export const Paths = {
  isDev: process.env.HIVEHACK_DESKTOP_ENV === "development" || !app.isPackaged,

  resourcesDir(): string {
    if (this.isDev) {
      // packages/desktop/dist/main/main.cjs -> packages/desktop/resources
      return path.resolve(__dirname, "..", "..", "resources")
    }
    // electron-builder unpacks our extraResources into process.resourcesPath
    return process.resourcesPath
  },

  /** Look up the sidecar binary, preferring platform-suffixed name. */
  sidecarBinary(): string | null {
    const bin = path.join(this.resourcesDir(), "bin")
    const ext = process.platform === "win32" ? ".exe" : ""
    const candidates = [
      `hivehack-${process.platform}-${process.arch}${ext}`,
      `hivehack${ext}`,
    ]
    for (const name of candidates) {
      const p = path.join(bin, name)
      if (fs.existsSync(p)) return p
    }
    // Dev fallback: repo-level dist-exe/
    if (this.isDev) {
      const repoRoot = path.resolve(__dirname, "..", "..", "..", "..")
      const distExe = path.join(repoRoot, "dist-exe", `hivehack${ext}`)
      if (fs.existsSync(distExe)) return distExe
    }
    return null
  },

  /** Optional bundled web assets (sidecar serves these from `web/` next to exe). */
  webDir(): string | null {
    const candidates = [
      path.join(this.resourcesDir(), "web"),
      path.join(path.dirname(this.sidecarBinary() ?? ""), "web"),
    ]
    for (const p of candidates) {
      if (p && fs.existsSync(path.join(p, "index.html"))) return p
    }
    return null
  },

  iconPath(): string {
    const dir = this.resourcesDir()
    const ico = path.join(dir, "icon.ico")
    if (fs.existsSync(ico) && process.platform === "win32") return ico
    const png = path.join(dir, "icon.png")
    if (fs.existsSync(png)) return png
    // Fallback to packaged web favicon if no platform icon ships
    return path.join(dir, "web", "favicon-v3.svg")
  },
}
