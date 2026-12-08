// electron-builder afterPack hook — invoked after each platform's app dir is
// assembled and before the final installer (AppImage/deb/dmg/nsis) is built.
//
// On Windows hosts NTFS does not store unix executable bits, so the sidecar
// binary copied into resources/bin loses its `+x` mode by the time it lands
// inside the Linux/macOS bundle. This hook explicitly re-applies 0o755 to
// every file in resources/bin/ for non-Windows targets so the sidecar can
// actually be exec'd at runtime.

const fs = require("node:fs")
const path = require("node:path")

exports.default = async function afterPack(context) {
  const { electronPlatformName, appOutDir } = context
  if (electronPlatformName === "win32") return

  const resourcesBin =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources", "bin")
      : path.join(appOutDir, "resources", "bin")

  if (!fs.existsSync(resourcesBin)) return

  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(p)
      else if (entry.isFile()) {
        // web/ static assets only need read perms; the sidecar binary is the
        // only thing we strictly need executable, so just chmod everything 0o755
        // for simplicity (no-op for already-correct files).
        try {
          fs.chmodSync(p, 0o755)
        } catch (e) {
          console.warn(`[after-pack] chmod failed for ${p}: ${e.message}`)
        }
      }
    }
  }
  walk(resourcesBin)
  console.log(`[after-pack] chmod 0o755 applied under ${resourcesBin}`)
}
