#!/usr/bin/env node
// Cross-platform launcher for the Electron main process.
//
// Why this exists: setting `ELECTRON_RUN_AS_NODE=` via cross-env / shell
// only assigns an EMPTY STRING to the env var, which Electron's C++ side
// still treats as "present" → it boots in plain Node mode and
// `require('electron')` returns a path string instead of the API.
// We must `delete` the property on `process.env` before spawning so the
// child genuinely inherits an environment without that key at all.
import { spawn } from "node:child_process"
import path from "node:path"
import url from "node:url"
import { createRequire } from "node:module"

const __dirname = path.dirname(url.fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

// `electron` resolves to the npm shim that exports the absolute binary path.
const electronBin = require("electron")
if (typeof electronBin !== "string") {
  console.error("[run-electron] expected electron pkg to resolve to a binary path")
  process.exit(1)
}

const env = { ...process.env }
delete env.ELECTRON_RUN_AS_NODE

// Default: launch the bundled main entry. Allow override for `electron .` etc.
const entry = process.argv[2] ?? path.join(__dirname, "..", "dist", "main", "main.cjs")
const extra = process.argv.slice(3)

const child = spawn(electronBin, [entry, ...extra], {
  stdio: "inherit",
  env,
  windowsHide: false,
})

child.on("exit", (code, signal) => {
  if (signal) {
    console.error(`[run-electron] electron killed by signal ${signal}`)
    process.exit(1)
  }
  process.exit(code ?? 0)
})

child.on("error", (err) => {
  console.error(`[run-electron] failed to spawn electron: ${err.message}`)
  process.exit(1)
})

// Forward parent signals so Ctrl+C in the terminal closes the app cleanly.
const forward = ["SIGINT", "SIGTERM"]
for (const sig of forward) {
  process.on(sig, () => {
    if (!child.killed) child.kill(sig)
  })
}
