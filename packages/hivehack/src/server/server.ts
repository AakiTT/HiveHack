import path from "node:path"
import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import { Log } from "../util/log"
import { describeRoute, generateSpecs, validator, resolver, openAPIRouteHandler } from "hono-openapi"
import { Hono } from "hono"
import { cors } from "hono/cors"
import { streamSSE } from "hono/streaming"
import { proxy } from "hono/proxy"
import z from "zod"
import { Provider } from "../provider/provider"
import { NamedError } from "@hivehack-io/util/error"
import { LSP } from "../lsp"
import { Format } from "../format"
import { Instance } from "../project/instance"
import { Vcs } from "../project/vcs"
import { Agent } from "../agent/agent"
import { Auth } from "../auth"
import { Flag } from "../flag/flag"
import { Command } from "../command"
import { Global } from "../global"
import { ProjectRoutes } from "./routes/project"
import { SessionRoutes } from "./routes/session"
import { McpRoutes } from "./routes/mcp"
import { SkillRoutes } from "./routes/skill"
import { FileRoutes } from "./routes/file"
import { ConfigRoutes } from "./routes/config"
import { ExperimentalRoutes } from "./routes/experimental"
import { ProviderRoutes } from "./routes/provider"
import { lazy } from "../util/lazy"
import { InstanceBootstrap } from "../project/bootstrap"
import { NotFoundError } from "../storage/db"
import type { ContentfulStatusCode } from "hono/utils/http-status"
import { websocket } from "hono/bun"
import { HTTPException } from "hono/http-exception"
import { errors } from "./error"
import { QuestionRoutes } from "./routes/question"
import { PermissionRoutes } from "./routes/permission"
import { GlobalRoutes } from "./routes/global"
import { ProxyRoutes } from "./routes/proxy"
import { PetRoutes } from "./routes/pet"
import { WeChatRoutes } from "./routes/wechat"
import { JudgeRoutes } from "./routes/judge"
import { MDNS } from "./mdns"
import { WebAuth } from "./web-auth"
import { ProxySettings } from "../proxy/settings"
import { Schedule } from "../schedule/schedule"

// @ts-ignore This global is needed to prevent ai-sdk from logging warnings to stdout https://github.com/vercel/ai/blob/2dc67e0ef538307f21368db32d5a12345d98831b/packages/ai/src/logger/log-warnings.ts#L85
globalThis.AI_SDK_LOG_WARNINGS = false

export namespace Server {
  const log = Log.create({ service: "server" })

  let _url: URL | undefined
  let _corsWhitelist: string[] = []
  let _serveWebUI = true
  let _webDistDir: string | null | undefined
  export let lastActiveDirectory: string | undefined

  // Top-level SPA routes that collide with backend API paths. Browser HTML
  // navigations to these must serve index.html instead of the JSON API.
  const SPA_ROUTES = new Set([
    "/mcp",
    "/settings",
    "/skills",
    "/tasks",
    "/vulnerabilities",
    "/proxy",
    "/providers",
    "/server",
  ])

  const SPA_CSP =
    "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; font-src 'self' data:; media-src 'self' data:; connect-src 'self' data: http: https: ws: wss:"

  async function resolveWebDist() {
    if (_webDistDir !== undefined) return _webDistDir
    const candidates = [
      path.join(path.dirname(process.execPath), "web"),
      path.join(Global.Path.data, "web"),
      path.join(process.cwd(), "packages", "app", "dist"),
      (() => {
        try {
          return new URL("../../../app/dist", import.meta.url).pathname
        } catch {
          return ""
        }
      })(),
    ]
    for (const dir of candidates) {
      if (!dir) continue
      const check = Bun.file(path.join(dir, "index.html"))
      if (await check.exists()) {
        _webDistDir = dir
        return dir
      }
    }
    _webDistDir = null
    return null
  }

  async function serveSpaIndex() {
    const dir = await resolveWebDist()
    if (!dir) return null
    const index = Bun.file(path.join(dir, "index.html"))
    if (!(await index.exists())) return null
    const response = new Response(index, { headers: { "Content-Type": "text/html;charset=UTF-8" } })
    response.headers.set("Content-Security-Policy", SPA_CSP)
    response.headers.set("Cache-Control", "no-cache")
    return response
  }

  export function url(): URL {
    return _url ?? new URL("http://localhost:4096")
  }

  const app = new Hono()
  export const App: () => Hono = lazy(
    () =>
      // TODO: Break server.ts into smaller route files to fix type inference
      app
        .onError((err, c) => {
          log.error("failed", {
            error: err,
          })
          if (err instanceof NamedError) {
            let status: ContentfulStatusCode
            if (err instanceof NotFoundError) status = 404
            else if (err instanceof Provider.ModelNotFoundError) status = 400
            else if (err.name.startsWith("Worktree")) status = 400
            else status = 500
            return c.json(err.toObject(), { status })
          }
          if (err instanceof HTTPException) return err.getResponse()
          const message = err instanceof Error && err.stack ? err.stack : err.toString()
          return c.json(new NamedError.Unknown({ message }).toObject(), {
            status: 500,
          })
        })
        .use(
          cors({
            origin(input) {
              if (!input) return

              if (input.startsWith("http://localhost:")) return input
              if (input.startsWith("http://127.0.0.1:")) return input
              if (
                input === "tauri://localhost" ||
                input === "http://tauri.localhost" ||
                input === "https://tauri.localhost"
              )
                return input

              // *.hivehack.io (https only)
              if (/^https:\/\/([a-z0-9-]+\.)*hivehack\.io$/.test(input)) {
                return input
              }
              if (_corsWhitelist.includes(input)) {
                return input
              }

              return
            },
            credentials: true,
            allowHeaders: ["Authorization", "Content-Type", "x-hivehack-directory"],
          }),
        )
        .use(async (c, next) => {
          if (c.req.method === "OPTIONS") return next()
          if (!(await WebAuth.isEnabled())) return next()
          // Skip auth for Electron desktop app
          const ua = c.req.header("user-agent") ?? ""
          if (ua.includes("Electron/")) return next()
          // Allow the auth status endpoint without credentials so the login
          // page can check whether auth is required before prompting.
          if (c.req.path === "/auth/web" && c.req.method === "GET") return next()
          // Skip auth for web UI static assets so the SPA can load and show login form
          const p = c.req.path
          if (
            p === "/" ||
            p.startsWith("/assets/") ||
            /\.(html|js|css|png|jpg|svg|ico|woff2?|ttf|webmanifest|map)$/i.test(p)
          )
            return next()
          // Allow browser page navigations (GET + Accept: text/html) to pass through
          // so the downstream SPA guard can serve index.html for deep links.
          if (c.req.method === "GET" && (c.req.header("accept") ?? "").includes("text/html"))
            return next()
          // Manual Basic auth check — intentionally omit WWW-Authenticate header
          // so browsers don't show native auth dialog. The web UI uses its own form.
          const header = c.req.header("authorization")
          if (header) {
            const match = /^Basic\s+(.+)$/i.exec(header)
            if (match) {
              try {
                const decoded = new TextDecoder().decode(Uint8Array.from(atob(match[1]), (c) => c.charCodeAt(0)))
                const sep = decoded.indexOf(":")
                if (sep !== -1) {
                  const user = decoded.slice(0, sep)
                  const pass = decoded.slice(sep + 1)
                  if (await WebAuth.verify(user, pass)) return next()
                }
              } catch {}
            }
          }
          return c.json({ error: "Unauthorized" }, 401)
        })
        .use(async (c, next) => {
          const skipLogging = c.req.path === "/log"
          if (!skipLogging) {
            log.info("request", {
              method: c.req.method,
              path: c.req.path,
            })
          }
          const timer = log.time("request", {
            method: c.req.method,
            path: c.req.path,
          })
          await next()
          if (!skipLogging) {
            timer.stop()
          }
        })
        // SPA HTML guard — serve index.html for any browser navigation so that
        // deep links (including dynamic /:dir/session/:id routes) work after
        // refresh. XHR/fetch typically send Accept: application/json and bypass.
        .use(async (c, next) => {
          if (!_serveWebUI) return next()
          if (c.req.method !== "GET") return next()
          const accept = c.req.header("accept") ?? ""
          if (!accept.includes("text/html")) return next()
          const response = await serveSpaIndex()
          if (response) return response
          return next()
        })
        .route("/global", GlobalRoutes())
        .get(
          "/auth/web",
          describeRoute({
            summary: "Get web login status",
            description: "Get the web UI password-login status (does not return the password).",
            operationId: "auth.web.status",
            responses: {
              200: {
                description: "Web auth status",
                content: {
                  "application/json": {
                    schema: resolver(
                      z.object({
                        enabled: z.boolean(),
                        username: z.string(),
                        source: z.enum(["config", "env", "none"]),
                      }),
                    ),
                  },
                },
              },
            },
          }),
          async (c) => c.json(await WebAuth.status()),
        )
        .put(
          "/auth/web",
          describeRoute({
            summary: "Set web login password",
            description: "Enable password-protected access to the web UI. Username defaults to 'hivehack'.",
            operationId: "auth.web.set",
            responses: {
              200: {
                description: "Web auth set",
                content: { "application/json": { schema: resolver(z.boolean()) } },
              },
              ...errors(400),
            },
          }),
          validator(
            "json",
            z.object({
              username: z.string().min(1).max(64).optional(),
              password: z.string().min(1).max(256),
            }),
          ),
          async (c) => {
            await WebAuth.set(c.req.valid("json"))
            return c.json(true)
          },
        )
        .delete(
          "/auth/web",
          describeRoute({
            summary: "Disable web login password",
            description: "Disable password-protected access to the web UI.",
            operationId: "auth.web.clear",
            responses: {
              200: {
                description: "Web auth cleared",
                content: { "application/json": { schema: resolver(z.boolean()) } },
              },
            },
          }),
          async (c) => {
            await WebAuth.clear()
            return c.json(true)
          },
        )
        .delete(
          "/auth/:providerID",
          describeRoute({
            summary: "Remove auth credentials",
            description: "Remove authentication credentials for a provider.",
            operationId: "auth.remove",
            responses: {
              200: {
                description: "Auth credentials removed",
                content: { "application/json": { schema: resolver(z.boolean()) } },
              },
            },
          }),
          async (c) => {
            const providerID = c.req.param("providerID")
            await Auth.remove(providerID)
            return c.json(true)
          },
        )
        .get(
          "/proxy/settings",
          describeRoute({
            summary: "Get proxy ingest settings",
            description: "Get the proxy ingest settings (e.g. request deduplication toggle).",
            operationId: "proxy.settings.get",
            responses: {
              200: {
                description: "Proxy settings",
                content: {
                  "application/json": {
                    schema: resolver(z.object({ dedupeEnabled: z.boolean() })),
                  },
                },
              },
            },
          }),
          async (c) => c.json(await ProxySettings.get()),
        )
        .put(
          "/proxy/settings",
          describeRoute({
            summary: "Update proxy ingest settings",
            description:
              "Update proxy ingest settings. When `dedupeEnabled` is false, duplicate requests (same method + normalized path + body/query hash within a session) will still be sent to the proxy-agent.",
            operationId: "proxy.settings.update",
            responses: {
              200: {
                description: "Proxy settings updated",
                content: { "application/json": { schema: resolver(z.boolean()) } },
              },
              ...errors(400),
            },
          }),
          validator("json", z.object({ dedupeEnabled: z.boolean() })),
          async (c) => {
            const { dedupeEnabled } = c.req.valid("json")
            await ProxySettings.setDedupe(dedupeEnabled)
            return c.json(true)
          },
        )
        .put(
          "/auth/:providerID",
          describeRoute({
            summary: "Set auth credentials",
            description: "Set authentication credentials",
            operationId: "auth.set",
            responses: {
              200: {
                description: "Successfully set authentication credentials",
                content: {
                  "application/json": {
                    schema: resolver(z.boolean()),
                  },
                },
              },
              ...errors(400),
            },
          }),
          validator(
            "param",
            z.object({
              providerID: z.string(),
            }),
          ),
          validator("json", Auth.Info),
          async (c) => {
            const providerID = c.req.valid("param").providerID
            const info = c.req.valid("json")
            await Auth.set(providerID, info)
            return c.json(true)
          },
        )
        .delete(
          "/auth/:providerID",
          describeRoute({
            summary: "Remove auth credentials",
            description: "Remove authentication credentials",
            operationId: "auth.remove",
            responses: {
              200: {
                description: "Successfully removed authentication credentials",
                content: {
                  "application/json": {
                    schema: resolver(z.boolean()),
                  },
                },
              },
              ...errors(400),
            },
          }),
          validator(
            "param",
            z.object({
              providerID: z.string(),
            }),
          ),
          async (c) => {
            const providerID = c.req.valid("param").providerID
            await Auth.remove(providerID)
            return c.json(true)
          },
        )
        .use(async (c, next) => {
          if (c.req.path === "/log") return next()
          const explicit = c.req.query("directory") || c.req.header("x-hivehack-directory")
          // Remember the last directory from web UI requests
          if (explicit) {
            Server.lastActiveDirectory = (() => {
              try {
                return decodeURIComponent(explicit)
              } catch {
                return explicit
              }
            })()
          }
          // For requests without directory (e.g. browser extension ingest),
          // use the last active web UI directory if available
          const raw = explicit || Server.lastActiveDirectory || Global.Path.defaultProject
          const directory = (() => {
            try {
              return decodeURIComponent(raw)
            } catch {
              return raw
            }
          })()
          return Instance.provide({
            directory,
            init: InstanceBootstrap,
            async fn() {
              return next()
            },
          })
        })
        .get(
          "/doc",
          openAPIRouteHandler(app, {
            documentation: {
              info: {
                title: "hivehack",
                version: "0.0.3",
                description: "hivehack api",
              },
              openapi: "3.1.1",
            },
          }),
        )
        .use(validator("query", z.object({ directory: z.string().optional() })))
        .route("/project", ProjectRoutes())
        .route("/config", ConfigRoutes())
        .route("/experimental", ExperimentalRoutes())
        .route("/session", SessionRoutes())
        .route("/permission", PermissionRoutes())
        .route("/question", QuestionRoutes())
        .route("/provider", ProviderRoutes())
        .route("/robot/wechat", WeChatRoutes())
        .route("/api/robot/wechat", WeChatRoutes())
        .route("/api/v1/wechat", WeChatRoutes())
        .route("/", FileRoutes())
        .route("/mcp", McpRoutes())
        .route("/judge", JudgeRoutes())
        .post(
          "/instance/dispose",
          describeRoute({
            summary: "Dispose instance",
            description: "Clean up and dispose the current HiveHack instance, releasing all resources.",
            operationId: "instance.dispose",
            responses: {
              200: {
                description: "Instance disposed",
                content: {
                  "application/json": {
                    schema: resolver(z.boolean()),
                  },
                },
              },
            },
          }),
          async (c) => {
            await Instance.dispose()
            return c.json(true)
          },
        )
        .get(
          "/path",
          describeRoute({
            summary: "Get paths",
            description:
              "Retrieve the current working directory and related path information for the HiveHack instance.",
            operationId: "path.get",
            responses: {
              200: {
                description: "Path",
                content: {
                  "application/json": {
                    schema: resolver(
                      z
                        .object({
                          home: z.string(),
                          state: z.string(),
                          config: z.string(),
                          worktree: z.string(),
                          directory: z.string(),
                          exe: z.string(),
                          projects: z.string(),
                          defaultProject: z.string(),
                        })
                        .meta({
                          ref: "Path",
                        }),
                    ),
                  },
                },
              },
            },
          }),
          async (c) => {
            return c.json({
              home: Global.Path.home,
              state: Global.Path.state,
              config: Global.Path.config,
              worktree: Instance.worktree,
              directory: Instance.directory,
              exe: Global.Path.exe,
              projects: Global.Path.projects,
              defaultProject: Global.Path.defaultProject,
            })
          },
        )
        .get(
          "/vcs",
          describeRoute({
            summary: "Get VCS info",
            description:
              "Retrieve version control system (VCS) information for the current project, such as git branch.",
            operationId: "vcs.get",
            responses: {
              200: {
                description: "VCS info",
                content: {
                  "application/json": {
                    schema: resolver(Vcs.Info),
                  },
                },
              },
            },
          }),
          async (c) => {
            const branch = await Vcs.branch()
            return c.json({
              branch,
            })
          },
        )
        .get(
          "/command",
          describeRoute({
            summary: "List commands",
            description: "Get a list of all available commands in the HiveHack system.",
            operationId: "command.list",
            responses: {
              200: {
                description: "List of commands",
                content: {
                  "application/json": {
                    schema: resolver(Command.Info.array()),
                  },
                },
              },
            },
          }),
          async (c) => {
            const commands = await Command.list()
            return c.json(commands)
          },
        )
        .post(
          "/log",
          describeRoute({
            summary: "Write log",
            description: "Write a log entry to the server logs with specified level and metadata.",
            operationId: "app.log",
            responses: {
              200: {
                description: "Log entry written successfully",
                content: {
                  "application/json": {
                    schema: resolver(z.boolean()),
                  },
                },
              },
              ...errors(400),
            },
          }),
          validator(
            "json",
            z.object({
              service: z.string().meta({ description: "Service name for the log entry" }),
              level: z.enum(["debug", "info", "error", "warn"]).meta({ description: "Log level" }),
              message: z.string().meta({ description: "Log message" }),
              extra: z
                .record(z.string(), z.any())
                .optional()
                .meta({ description: "Additional metadata for the log entry" }),
            }),
          ),
          async (c) => {
            const { service, level, message, extra } = c.req.valid("json")
            const logger = Log.create({ service })

            switch (level) {
              case "debug":
                logger.debug(message, extra)
                break
              case "info":
                logger.info(message, extra)
                break
              case "error":
                logger.error(message, extra)
                break
              case "warn":
                logger.warn(message, extra)
                break
            }

            return c.json(true)
          },
        )
        .get(
          "/agent",
          describeRoute({
            summary: "List agents",
            description: "Get a list of all available AI agents in the HiveHack system.",
            operationId: "app.agents",
            responses: {
              200: {
                description: "List of agents",
                content: {
                  "application/json": {
                    schema: resolver(Agent.Info.array()),
                  },
                },
              },
            },
          }),
          async (c) => {
            const modes = await Agent.list()
            return c.json(modes)
          },
        )
        .route("/skill", SkillRoutes())
        .route("/proxy", ProxyRoutes())
        .route("/pet", PetRoutes())
        .get(
          "/lsp",
          describeRoute({
            summary: "Get LSP status",
            description: "Get LSP server status",
            operationId: "lsp.status",
            responses: {
              200: {
                description: "LSP server status",
                content: {
                  "application/json": {
                    schema: resolver(LSP.Status.array()),
                  },
                },
              },
            },
          }),
          async (c) => {
            return c.json(await LSP.status())
          },
        )
        .get(
          "/formatter",
          describeRoute({
            summary: "Get formatter status",
            description: "Get formatter status",
            operationId: "formatter.status",
            responses: {
              200: {
                description: "Formatter status",
                content: {
                  "application/json": {
                    schema: resolver(Format.Status.array()),
                  },
                },
              },
            },
          }),
          async (c) => {
            return c.json(await Format.status())
          },
        )
        .get(
          "/event",
          describeRoute({
            summary: "Subscribe to events",
            description: "Get events",
            operationId: "event.subscribe",
            responses: {
              200: {
                description: "Event stream",
                content: {
                  "text/event-stream": {
                    schema: resolver(BusEvent.payloads()),
                  },
                },
              },
            },
          }),
          async (c) => {
            log.info("event connected")
            c.header("Cache-Control", "no-cache, no-transform")
            c.header("X-Accel-Buffering", "no")
            c.header("Connection", "keep-alive")
            return streamSSE(c, async (stream) => {
              // Flush ~32KB padding to push through proxy buffers (Cloudflare tunnel, Nginx, etc.)
              for (let i = 0; i < 8; i++) await stream.write(`: ${" ".repeat(4000)}\n`)
              await stream.writeSSE({
                data: JSON.stringify({
                  type: "server.connected",
                  properties: {},
                }),
              })
              const unsub = Bus.subscribeAll(async (event) => {
                await stream.writeSSE({
                  data: JSON.stringify(event),
                })
                if (event.type === Bus.InstanceDisposed.type) {
                  stream.close()
                }
              })

              // Send heartbeat every 30s to prevent WKWebView timeout (60s default)
              const heartbeat = setInterval(() => {
                stream.writeSSE({
                  data: JSON.stringify({
                    type: "server.heartbeat",
                    properties: {},
                  }),
                })
              }, 30000)

              await new Promise<void>((resolve) => {
                stream.onAbort(() => {
                  clearInterval(heartbeat)
                  unsub()
                  resolve()
                  log.info("event disconnected")
                })
              })
            })
          },
        )
        .all("/*", async (c) => {
          // In serve (API-only) mode, don't serve web UI — let app.hivehack.io handle it
          if (!_serveWebUI)
            return c.json(
              { error: "API-only mode. Use app.hivehack.io or 'hivehack web' for the web interface." },
              404,
            )

          const reqPath = c.req.path
          const distDir = await resolveWebDist()

          // Try local dist/ first (bundled web UI)
          if (distDir) {
            const filePath = reqPath === "/" ? "/index.html" : reqPath
            const file = Bun.file(path.join(distDir, filePath))
            if (await file.exists()) {
              const response = new Response(file)
              response.headers.set("Content-Security-Policy", SPA_CSP)
              const isHTML = filePath.endsWith(".html") || filePath === "/"
              if (isHTML) response.headers.set("Cache-Control", "no-cache")
              return response
            }

            // SPA fallback — serve index.html for client-side routes
            const index = await serveSpaIndex()
            if (index) return index
          }

          // Remote fallback — proxy to app.hivehack.io if deployed
          try {
            const response = await proxy(`https://app.hivehack.io${reqPath}`, {
              ...c.req,
              headers: {
                ...c.req.raw.headers,
                host: "app.hivehack.io",
              },
            })
            response.headers.set("Content-Security-Policy", SPA_CSP)
            return response
          } catch {
            return c.json(
              { error: "Web UI not available. Run 'bun run build' in packages/app/ or deploy app.hivehack.io" },
              503,
            )
          }
        }) as unknown as Hono,
  )

  export async function openapi() {
    // Cast to break excessive type recursion from long route chains
    const result = await generateSpecs(App() as Hono, {
      documentation: {
        info: {
          title: "hivehack",
          version: "1.0.0",
          description: "hivehack api",
        },
        openapi: "3.1.1",
      },
    })
    return result
  }

  export function listen(opts: {
    port: number
    hostname: string
    mdns?: boolean
    mdnsDomain?: string
    cors?: string[]
    webUI?: boolean
  }) {
    _corsWhitelist = opts.cors ?? []
    _serveWebUI = opts.webUI !== false

    Schedule.init()

    const args = {
      hostname: opts.hostname,
      idleTimeout: 0,
      fetch: App().fetch,
      websocket: websocket,
    } as const
    const tryServe = (port: number) => {
      try {
        return Bun.serve({ ...args, port })
      } catch {
        return undefined
      }
    }
    const server = tryServe(opts.port || 4096) ?? tryServe(0)
    if (!server) throw new Error(`Failed to start server`)

    _url = server.url

    const shouldPublishMDNS =
      opts.mdns &&
      server.port &&
      opts.hostname !== "127.0.0.1" &&
      opts.hostname !== "localhost" &&
      opts.hostname !== "::1"
    if (shouldPublishMDNS) {
      MDNS.publish(server.port!, opts.mdnsDomain)
    } else if (opts.mdns) {
      log.warn("mDNS enabled but hostname is loopback; skipping mDNS publish")
    }

    const originalStop = server.stop.bind(server)
    server.stop = async (closeActiveConnections?: boolean) => {
      if (shouldPublishMDNS) MDNS.unpublish()
      return originalStop(closeActiveConnections)
    }

    return server
  }
}
