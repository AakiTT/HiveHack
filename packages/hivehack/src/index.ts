import path from "path"
import { Log } from "./util/log"
import { LoggingSettings } from "./util/logging-settings"
import { Server } from "./server/server"
import { ProxyServer } from "./proxy/server"
import { ProxyCA } from "./proxy/ca"
import { Global } from "./global"

// Web-only entrypoint. The CLI / TUI layer has been removed.
// To start the HiveHack server, run: `bun run dev` (or `bun packages/hivehack/src/index.ts`).
// Project (Instance) and database (Database.Client) are initialised lazily per-request.

process.on("uncaughtException", (err) => {
  Log.Default.error("uncaughtException", { error: err instanceof Error ? err.stack ?? err.message : String(err) })
})

process.on("unhandledRejection", (reason) => {
  Log.Default.error("unhandledRejection", {
    reason: reason instanceof Error ? reason.stack ?? reason.message : String(reason),
  })
})

async function main() {
  const log = Log.create({ service: "boot" })

  // `bun dev generate` — print OpenAPI spec to stdout for SDK generation.
  if (process.argv[2] === "generate") {
    const spec = await Server.openapi()
    process.stdout.write(JSON.stringify(spec, null, 2))
    process.exit(0)
  }

  let host = "0.0.0.0"
  let port = 5555

  let hasPersistedConfig = false
  const webListenFile = Bun.file(path.join(Global.Path.data, "web-listen.json"))
  if (await webListenFile.exists()) {
    const cfg = await webListenFile.json().catch(() => ({}) as Record<string, unknown>) as Record<string, unknown>
    if (typeof cfg.host === "string") {
      host = cfg.host
      hasPersistedConfig = true
    }
    if (typeof cfg.port === "number") {
      port = cfg.port
      hasPersistedConfig = true
    }
  }

  if (!hasPersistedConfig) {
    if (process.env["HIVEHACK_HOST"]) {
      host = process.env["HIVEHACK_HOST"]
    }
    if (process.env["HIVEHACK_PORT"]) {
      port = Number(process.env["HIVEHACK_PORT"])
    }
  }

  // Redirect all structured logs to a rotating file instead of stderr so the
  // terminal stays clean. The single "listening on" stdout line below is kept
  // so the desktop sidecar (and any external launcher) can still detect that
  // the server is up. Set HIVEHACK_VERBOSE=1 to restore stderr streaming.
  // When the "不开启日志记录" setting is on, suppress all log output entirely
  // so no log files are written to Global.Path.log.
  const loggingDisabled = await LoggingSettings.isDisabled()
  if (loggingDisabled) {
    Log.setDisabled(true)
  } else if (process.env["HIVEHACK_VERBOSE"] !== "1") {
    await Log.init({ print: false })
  }

  const server = Server.listen({
    hostname: host,
    port,
    webUI: true,
  })

  const url = `http://${server.hostname}:${server.port}`
  log.info("web server listening", { url })
  // IMPORTANT: emit a plain-text "listening on <url>" line on stdout *before*
  // the decorative banner. The Electron sidecar wrapper (packages/desktop/
  // electron/sidecar.ts) parses this exact phrase to know the server is ready
  // — without it the desktop times out after 30s. Keep it stable!
  // eslint-disable-next-line no-console
  console.log(`HiveHack web server listening on ${url}`)
  printBanner(url)

  // Optional MITM proxy. Enable via env: HIVEHACK_PROXY_PORT=8080
  // Optional scope filter via HIVEHACK_PROXY_SCOPE="*.target.com,api.example.org"
  // Optional pinned session via HIVEHACK_PROXY_SESSION_ID=ses_...
  const proxyPortRaw = process.env["HIVEHACK_PROXY_PORT"]
  if (proxyPortRaw) {
    const proxyPort = Number(proxyPortRaw)
    if (Number.isFinite(proxyPort) && proxyPort > 0) {
      const proxyHost = process.env["HIVEHACK_PROXY_HOST"] ?? "127.0.0.1"
      const scopeRaw = process.env["HIVEHACK_PROXY_SCOPE"] ?? ""
      const scope = scopeRaw
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean)
      try {
        await ProxyCA.init()
        const s = await ProxyServer.startSingleton({
          host: proxyHost,
          port: proxyPort,
          scope: scope.length ? scope : undefined,
          sessionID: process.env["HIVEHACK_PROXY_SESSION_ID"],
        })
        log.info("MITM proxy listening", { host: s.host, port: s.port, ca: ProxyCA.certPath() })
        // eslint-disable-next-line no-console
        console.log(
          `HiveHack MITM proxy listening on ${s.host}:${s.port}\n` +
            `  CA cert: ${ProxyCA.certPath()}\n` +
            `  CA download: http://${server.hostname}:${server.port}/proxy/ca`,
        )
      } catch (err) {
        log.error("failed to start MITM proxy", { error: err instanceof Error ? err.stack : String(err) })
      }
    }
  }

  // Keep the process alive.
  await new Promise(() => {})
}

function printBanner(url: string) {
  // ANSI Shadow font, drawn in a cyan→magenta per-row gradient. The whole
  // block is horizontally centered to whatever terminal width is reported.
  const E = "\x1b["
  const reset = E + "0m"
  const bold = E + "1m"
  const dim = E + "2m"
  const cols = Math.max(60, process.stdout.columns ?? 80)

  const art = [
    "██╗  ██╗██╗██╗   ██╗███████╗██╗  ██╗ █████╗  ██████╗██╗  ██╗",
    "██║  ██║██║██║   ██║██╔════╝██║  ██║██╔══██╗██╔════╝██║ ██╔╝",
    "███████║██║██║   ██║█████╗  ███████║███████║██║     █████╔╝ ",
    "██╔══██║██║╚██╗ ██╔╝██╔══╝  ██╔══██║██╔══██║██║     ██╔═██╗ ",
    "██║  ██║██║ ╚████╔╝ ███████╗██║  ██║██║  ██║╚██████╗██║  ██╗",
    "╚═╝  ╚═╝╚═╝  ╚═══╝  ╚══════╝╚═╝  ╚═╝╚═╝  ╚═╝ ╚═════╝╚═╝  ╚═╝",
  ]
  // gradient: bright cyan -> cyan -> blue -> magenta -> bright magenta
  const gradient = [
    E + "38;5;51m", // bright cyan
    E + "38;5;45m",
    E + "38;5;39m",
    E + "38;5;141m",
    E + "38;5;177m",
    E + "38;5;213m", // bright magenta
  ]

  const visibleLen = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").length
  const center = (s: string) => {
    const pad = Math.max(0, Math.floor((cols - visibleLen(s)) / 2))
    return " ".repeat(pad) + s
  }

  const out: string[] = [""]
  art.forEach((line, i) => out.push(center(gradient[i] + line + reset)))
  out.push("")
  const sepW = Math.min(60, cols - 4)
  out.push(center(dim + "─".repeat(sepW) + reset))
  out.push(center(`${bold}▸${reset}  ${E}96m${url}${reset}`))
  out.push(center(`${dim}logs   ${Global.Path.log}${reset}`))
  out.push(center(`${dim}verbose   set HIVEHACK_VERBOSE=1 to stream stderr${reset}`))
  out.push(center(dim + "─".repeat(sepW) + reset))
  out.push("")
  // eslint-disable-next-line no-console
  console.log(out.join("\n"))
}

main().catch((err) => {
  // eslint-disable-next-line no-console
  console.error(err)
  process.exit(1)
})
