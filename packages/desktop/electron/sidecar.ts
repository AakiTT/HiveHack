import { spawn, spawnSync, type ChildProcess } from "node:child_process"
import path from "node:path"
import net from "node:net"
import os from "node:os"
import { app } from "electron"
import { Logger } from "./logger"
import { Paths } from "./paths"

// On macOS (and Linux) GUI launches inherit a minimal PATH that misses
// Homebrew / nvm / asdf binaries. MCP servers spawned by the sidecar then
// fail with "Executable not found in $PATH: npx". Resolve the user's real
// PATH once by invoking their login shell, and prepend common bin dirs.
let cachedPath: string | undefined
function resolveUserPath(): string {
  if (cachedPath !== undefined) return cachedPath
  const fallback = process.env.PATH ?? ""
  if (process.platform === "win32") {
    cachedPath = fallback
    return cachedPath
  }
  const extras = [
    "/opt/homebrew/bin",
    "/opt/homebrew/sbin",
    "/usr/local/bin",
    "/usr/local/sbin",
    path.join(os.homedir(), ".nvm/versions/node"),
    path.join(os.homedir(), ".bun/bin"),
    path.join(os.homedir(), ".local/bin"),
    "/usr/bin",
    "/bin",
  ]
  let shellPath = ""
  const shell = process.env.SHELL || "/bin/zsh"
  try {
    const r = spawnSync(shell, ["-ilc", "command -p printf %s \"$PATH\""], {
      encoding: "utf8",
      timeout: 3000,
    })
    if (r.status === 0) shellPath = (r.stdout || "").trim()
  } catch {}
  const merged = [shellPath, fallback, ...extras]
    .filter(Boolean)
    .join(":")
    .split(":")
    .filter((p, i, a) => p && a.indexOf(p) === i)
    .join(":")
  cachedPath = merged
  return cachedPath
}

// Manage the lifecycle of the HiveHack Bun server as an Electron sidecar.
// Responsibilities:
//   1. Pick a free localhost port (or honour HIVEHACK_PORT override).
//   2. Spawn the binary and parse stdout for the "listening on http://..."
//      line, since Server.listen() in packages/hivehack falls back to a
//      random port when the requested one is taken.
//   3. Forward stdio into electron-log.
//   4. Restart on unexpected exit (capped, exponential backoff).
//   5. Tear down cleanly on app quit.

export type SidecarStatus = "idle" | "starting" | "ready" | "crashed" | "stopped"

export interface SidecarStartOptions {
  /** When set, forces a specific port; otherwise an ephemeral port is picked. */
  port?: number
  /** Extra env merged into the child process. */
  env?: Record<string, string>
}

export class Sidecar {
  private child: ChildProcess | null = null
  private url: URL | null = null
  private status: SidecarStatus = "idle"
  private restartAttempts = 0
  private readonly maxRestarts = 5
  private stopping = false
  private readyResolvers: Array<(url: URL) => void> = []
  private readyRejectors: Array<(err: Error) => void> = []

  constructor(private readonly opts: SidecarStartOptions = {}) {}

  getUrl(): URL | null {
    return this.url
  }

  getStatus(): SidecarStatus {
    return this.status
  }

  /** Resolves once the sidecar reports its listening URL via stdout. */
  whenReady(timeoutMs = 30_000): Promise<URL> {
    if (this.status === "ready" && this.url) return Promise.resolve(this.url)
    return new Promise<URL>((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`Sidecar did not become ready within ${timeoutMs}ms`))
      }, timeoutMs)
      this.readyResolvers.push((u) => {
        clearTimeout(timer)
        resolve(u)
      })
      this.readyRejectors.push((e) => {
        clearTimeout(timer)
        reject(e)
      })
    })
  }

  async start(): Promise<URL> {
    if (this.status === "ready" && this.url) return this.url
    this.status = "starting"
    this.stopping = false

    const port = this.opts.port ?? (await pickFreePort())
    const bin = Paths.sidecarBinary()
    if (!bin) {
      const msg =
        "HiveHack sidecar binary not found. Run `build-exe.bat` (or the equivalent " +
        "Bun compile) and ensure the output is at dist-exe/hivehack(.exe)."
      this.fail(new Error(msg))
      throw new Error(msg)
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      PATH: resolveUserPath(),
      HIVEHACK_HOST: "127.0.0.1",
      HIVEHACK_PORT: String(port),
      // The sidecar logs to stdout; force colour off for cleaner forwarding.
      NO_COLOR: "1",
      FORCE_COLOR: "0",
      // Expose the Electron resources dir so the sidecar can find bundled
      // assets (e.g. built-in skills at resources/skill/) that are not
      // reachable via import.meta.dir in a compiled Bun binary (bunfs://).
      HIVEHACK_RESOURCES_PATH: process.resourcesPath,
      ...this.opts.env,
    }

    Logger.info(`[sidecar] spawning ${bin} on 127.0.0.1:${port}`)
    const child = spawn(bin, [], {
      cwd: path.dirname(bin),
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    })
    this.child = child

    const onData = (chunk: Buffer, stream: "stdout" | "stderr") => {
      const text = chunk.toString("utf8")
      for (const line of text.split(/\r?\n/)) {
        if (!line) continue
        Logger.debug(`[sidecar/${stream}] ${line}`)
        // The hivehack entrypoint prints exactly:
        //   `HiveHack web server listening on http://<host>:<port>`
        // (see packages/hivehack/src/index.ts). We accept either casing /
        // wording in case of refactors.
        const m = line.match(/listening on\s+(https?:\/\/[^\s]+)/i)
        if (m && !this.url) {
          try {
            this.url = new URL(m[1]!)
            this.status = "ready"
            this.restartAttempts = 0
            Logger.info(`[sidecar] ready at ${this.url.toString()}`)
            for (const r of this.readyResolvers) r(this.url)
            this.readyResolvers = []
            this.readyRejectors = []
          } catch (e) {
            Logger.warn(`[sidecar] could not parse url ${m[1]}: ${(e as Error).message}`)
          }
        }
      }
    }

    child.stdout?.on("data", (b) => onData(b, "stdout"))
    child.stderr?.on("data", (b) => onData(b, "stderr"))

    child.on("error", (err) => {
      Logger.error(`[sidecar] spawn error: ${err.message}`)
      this.fail(err)
    })

    child.on("exit", (code, signal) => {
      Logger.warn(`[sidecar] exited code=${code} signal=${signal}`)
      this.child = null
      if (this.stopping) {
        this.status = "stopped"
        return
      }
      this.status = "crashed"
      this.fail(new Error(`Sidecar exited unexpectedly (code=${code}, signal=${signal})`))

      if (this.restartAttempts < this.maxRestarts) {
        const delay = Math.min(15_000, 500 * Math.pow(2, this.restartAttempts))
        this.restartAttempts++
        Logger.info(`[sidecar] restarting in ${delay}ms (attempt ${this.restartAttempts})`)
        setTimeout(() => {
          this.url = null
          this.start().catch((e) => Logger.error(`[sidecar] restart failed: ${(e as Error).message}`))
        }, delay)
      } else {
        Logger.error(`[sidecar] giving up after ${this.maxRestarts} restarts`)
      }
    })

    return this.whenReady()
  }

  async stop(graceMs = 5_000): Promise<void> {
    this.stopping = true
    const child = this.child
    if (!child) return
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        Logger.warn("[sidecar] grace period elapsed, sending SIGKILL")
        try {
          child.kill("SIGKILL")
        } catch {
          /* ignore */
        }
        resolve()
      }, graceMs)
      child.once("exit", () => {
        clearTimeout(timer)
        resolve()
      })
      try {
        if (process.platform === "win32") {
          // SIGTERM is not delivered reliably on Windows; use taskkill instead.
          spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], { windowsHide: true })
        } else {
          child.kill("SIGTERM")
        }
      } catch (e) {
        Logger.warn(`[sidecar] kill failed: ${(e as Error).message}`)
      }
    })
  }

  private fail(err: Error) {
    for (const r of this.readyRejectors) r(err)
    this.readyRejectors = []
    this.readyResolvers = []
  }
}

async function pickFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.unref()
    srv.on("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      if (addr && typeof addr === "object") {
        const port = addr.port
        srv.close(() => resolve(port))
      } else {
        srv.close(() => reject(new Error("Could not allocate ephemeral port")))
      }
    })
  })
}

// Auto-clean on app quit so we never leak a Bun process.
app.on("will-quit", async (event) => {
  if (Sidecar.activeInstance && Sidecar.activeInstance.getStatus() !== "stopped") {
    event.preventDefault()
    await Sidecar.activeInstance.stop()
    app.quit()
  }
})

export namespace Sidecar {
  // eslint-disable-next-line prefer-const
  export let activeInstance: Sidecar | null = null
}
