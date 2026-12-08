#!/usr/bin/env node
// Copy the requested-platform `hivehack` binary (and web UI assets) from
// ../../dist-exe/ (or packages/hivehack/dist/) into ./resources/bin/ so
// electron-builder / dev runs can locate a ready-to-run sidecar.
//
// Defaults to the current host platform. Override via CLI flags or env vars
// when packaging for a different OS (e.g. Linux installer from a Windows host):
//   node copy-resources.mjs --platform=linux --arch=x64
//   TARGET_PLATFORM=linux TARGET_ARCH=x64 node copy-resources.mjs
//
// Lookup order for the sidecar binary, given (platform, arch):
//   1. dist-exe/hivehack-<platform>-<arch>[.exe]                (cross-build output)
//   2. packages/hivehack/dist/hivehack-<platform>-<arch>/bin/hivehack[.exe]
//      (raw `bun script/build-web.ts --target=bun-<platform>-<arch>` output)
//   3. dist-exe/hivehack[.exe]                                  (host-build fallback)

import fs from "node:fs"
import path from "node:path"
import url from "node:url"
import { createRequire } from "node:module"

const require = createRequire(import.meta.url)

const __dirname = path.dirname(url.fileURLToPath(import.meta.url))
const pkgRoot = path.resolve(__dirname, "..")
const repoRoot = path.resolve(pkgRoot, "../..")
const distExe = path.join(repoRoot, "dist-exe")
const hivehackDist = path.join(repoRoot, "packages", "hivehack", "dist")
const appDist = path.join(repoRoot, "packages", "app", "dist")
const outDir = path.join(pkgRoot, "resources", "bin")
// The sidecar (packages/hivehack/src/server/server.ts → resolveWebDist)
// looks for `web/` IMMEDIATELY NEXT to its own executable. So we mirror
// the dist-exe/ layout and place web assets inside resources/bin/web,
// not at resources/web.
const outWeb = path.join(outDir, "web")

// ---- target resolution -----------------------------------------------------
function arg(name) {
  const m = process.argv.find((a) => a.startsWith(`--${name}=`))
  return m ? m.slice(name.length + 3) : undefined
}
const targetPlatform = arg("platform") ?? process.env.TARGET_PLATFORM ?? process.platform
const targetArch = arg("arch") ?? process.env.TARGET_ARCH ?? process.arch
const isWindowsTarget = targetPlatform === "win32" || targetPlatform === "windows"
const platformKey = isWindowsTarget ? "win32" : targetPlatform === "darwin" ? "darwin" : "linux"
const ext = isWindowsTarget ? ".exe" : ""

console.log(`[desktop] target platform=${platformKey} arch=${targetArch}`)

function findSidecar() {
  const candidates = [
    path.join(distExe, `hivehack-${platformKey}-${targetArch}${ext}`),
    // build-web.ts emits dist/hivehack-<bun-target>/bin/hivehack[.exe]; the
    // bun target name uses "windows" instead of "win32".
    path.join(hivehackDist, `hivehack-${isWindowsTarget ? "windows" : platformKey}-${targetArch}`, "bin", `hivehack${ext}`),
    path.join(distExe, `hivehack${ext}`),
  ]
  for (const p of candidates) if (fs.existsSync(p)) return p
  console.error(
    `[desktop] ERROR: sidecar binary for ${platformKey}-${targetArch} not found.\n` +
      `         Tried:\n           ${candidates.join("\n           ")}\n` +
      `         Build it first via:\n` +
      `           bun packages/hivehack/script/build-web.ts --target=bun-${isWindowsTarget ? "windows" : platformKey}-${targetArch}`,
  )
  process.exit(1)
}

function copyFile(src, dst, mode) {
  fs.mkdirSync(path.dirname(dst), { recursive: true })
  fs.copyFileSync(src, dst)
  if (mode !== undefined) fs.chmodSync(dst, mode)
  console.log(`[desktop] copied ${path.relative(repoRoot, src)} -> ${path.relative(pkgRoot, dst)}`)
}

function copyDir(src, dst) {
  if (!fs.existsSync(src)) return false
  fs.rmSync(dst, { recursive: true, force: true })
  fs.mkdirSync(dst, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, entry.name)
    const d = path.join(dst, entry.name)
    if (entry.isDirectory()) copyDir(s, d)
    else if (entry.isFile()) fs.copyFileSync(s, d)
  }
  return true
}

function chmodRecursive(dir, mode) {
  if (!fs.existsSync(dir)) return
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) chmodRecursive(p, mode)
    else if (entry.isFile()) fs.chmodSync(p, mode)
  }
}

function copyNodeModule(name, destDir) {
  try {
    const src = path.dirname(require.resolve(`${name}/package.json`))
    const dest = path.join(destDir, name)
    copyDir(src, dest)
    console.log(`[desktop] copied node_modules/${name} -> ${path.relative(pkgRoot, dest)}`)
    return true
  } catch (e) {
    console.warn(`[desktop] WARN: could not copy node_modules/${name}: ${e.message}`)
    return false
  }
}

function getChromiumRevision() {
  try {
    const browsersJsonPath = require.resolve("playwright-core/browsers.json")
    const browsers = JSON.parse(fs.readFileSync(browsersJsonPath, "utf-8"))
    const chromium = browsers.browsers.find((b) => b.name === "chromium")
    return chromium?.revision || null
  } catch {
    return null
  }
}

function copyLocalBrowser(platform, arch, destBase) {
  const dirSuffix = {
    "linux-x64": "linux64",
    "win32-x64": "win64",
    "darwin-x64": "mac-x64",
    "darwin-arm64": "mac-arm64",
  }[`${platform}-${arch}`]
  if (!dirSuffix) return false

  const src = path.join(repoRoot, `chrome-${dirSuffix}`)
  if (!fs.existsSync(src)) return false

  const revision = getChromiumRevision() || "1208"
  const dest = path.join(
    destBase,
    "playwright-core",
    ".local-browsers",
    `chromium-${revision}`,
    `chrome-${dirSuffix}`,
  )
  copyDir(src, dest)
  console.log(`[desktop] copied local browser chrome-${dirSuffix} -> ${path.relative(pkgRoot, dest)}`)

  // Playwright 1.58+ on Linux looks for the headless-shell build under a
  // separate directory. Mirror the full Chromium install there so it can
  // be found without an online download.
  if (platform === "linux") {
    const headlessDest = path.join(
      destBase,
      "playwright-core",
      ".local-browsers",
      `chromium_headless_shell-${revision}`,
      `chrome-headless-shell-${dirSuffix}`,
    )
    copyDir(src, headlessDest)
    const oldExe = path.join(headlessDest, "chrome")
    const newExe = path.join(headlessDest, "chrome-headless-shell")
    if (fs.existsSync(oldExe)) {
      fs.renameSync(oldExe, newExe)
      console.log(`[desktop] mirrored headless shell ${path.relative(pkgRoot, headlessDest)}`)
    }
    // Windows does not preserve Linux executable bits during copy. Force 755
    // on every file inside the browser bundle so chrome, chrome-headless-shell
    // and chrome_crashpad_handler can all be launched on Linux.
    chmodRecursive(headlessDest, 0o755)
    chmodRecursive(dest, 0o755)
  }

  return true
}

// ---- clean stale host-platform binaries -----------------------------------
// Leftovers from a previous `build-desktop.bat dist` run would otherwise
// ship inside the Linux installer. Wipe everything except web/.
if (fs.existsSync(outDir)) {
  for (const entry of fs.readdirSync(outDir)) {
    if (entry === "web") continue
    fs.rmSync(path.join(outDir, entry), { recursive: true, force: true })
  }
}

const binSrc = findSidecar()
const mode = isWindowsTarget ? undefined : 0o755
copyFile(binSrc, path.join(outDir, `hivehack-${platformKey}-${targetArch}${ext}`), mode)
copyFile(binSrc, path.join(outDir, `hivehack${ext}`), mode)

// ---- copy hackbrowser-worker ----------------------------------------------
const workerSrcCandidates = [
  path.join(path.dirname(binSrc), "hackbrowser-worker.js"),
  path.join(repoRoot, "packages", "hivehack", "dist", "hackbrowser-worker", "hackbrowser-worker.js"),
]
const workerSrc = workerSrcCandidates.find((p) => fs.existsSync(p))
if (workerSrc) {
  copyFile(workerSrc, path.join(outDir, "hackbrowser-worker.js"))
} else {
  console.error(
    `[desktop] ERROR: hackbrowser-worker.js not found. Hackbrowser tasks will fail in the packaged app.\n` +
      `          Please run bun packages/hivehack/script/build-web.ts to build it first.`
  )
  process.exit(1)
}

// ---- copy hackbrowser runtime dependencies --------------------------------
// The worker bundle keeps playwright external (it cannot be inlined into
// a JS bundle). Copy the resolved npm packages next to the worker so
// Node.js module resolution finds them inside the packaged app.
const binNodeModules = path.join(outDir, "node_modules")

copyNodeModule("playwright", binNodeModules)
copyNodeModule("playwright-core", binNodeModules)
copyNodeModule("chromium-bidi", binNodeModules)

// Copy a pre-downloaded browser bundle if present (e.g. chrome-linux64 in
// the repo root). This avoids a slow online install during packaging.
const hasLocalBrowser = copyLocalBrowser(platformKey, targetArch, binNodeModules)

// Fall back to online install only when no local bundle was found and we are
// building for the host platform (npx cannot cross-install browsers).
if (!hasLocalBrowser && platformKey === process.platform) {
  try {
    const { execFileSync } = require("node:child_process")
    const env = { ...process.env, PLAYWRIGHT_BROWSERS_PATH: "0" }
    const cmd = process.platform === "win32" ? "npx.cmd" : "npx"
    execFileSync(cmd, ["playwright", "install", "chromium"], { env, stdio: "inherit" })
    console.log("[desktop] Chromium installed into playwright-core/.local-browsers")
  } catch (e) {
    console.warn(`[desktop] WARN: Chromium install failed: ${e.message}`)
  }
}

// Ensure Node.js treats hackbrowser-worker.js as ESM (required on Node 18
// where .js defaults to CommonJS unless a nearby package.json declares
// "type": "module").
fs.writeFileSync(
  path.join(outDir, "package.json"),
  JSON.stringify({ type: "module" }, null, 2) + "\n",
)
console.log(`[desktop] wrote ${path.relative(pkgRoot, path.join(outDir, "package.json"))}`)

// Drop a helper script into Linux packages so operators can repair browser
// executable permissions after unpacking on a Linux host. Windows-hosted
// builds (zip/7z) do not preserve Unix mode bits, so chrome-headless-shell
// ends up 644 and fails with EACCES. Running this script once fixes it.
if (platformKey === "linux") {
  const fixScript = `#!/bin/sh
# Auto-generated by copy-resources.mjs
# Fixes executable permissions for the bundled Chromium browsers.
set -e
cd "$(dirname "$0")"
find resources/bin/node_modules/playwright-core/.local-browsers -type f -exec chmod 755 {} +
echo "Browser permissions fixed."
`
  fs.writeFileSync(path.join(outDir, "fix-permissions.sh"), fixScript)
  console.log(`[desktop] wrote ${path.relative(pkgRoot, path.join(outDir, "fix-permissions.sh"))}`)
}

const webSrc = fs.existsSync(appDist) ? appDist : path.join(distExe, "web")
if (copyDir(webSrc, outWeb)) {
  console.log(`[desktop] copied web UI -> ${path.relative(pkgRoot, outWeb)}`)
} else {
  console.warn(
    `[desktop] WARN: ${webSrc} not found — sidecar will fall back to its own ` +
      `packaged web assets. For a leaner installer build the web UI first.`,
  )
}
