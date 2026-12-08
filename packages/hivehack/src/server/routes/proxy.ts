import { Hono } from "hono"
import { describeRoute, validator } from "hono-openapi"
import { resolver } from "hono-openapi"
import z from "zod"
import { ProxyCA } from "../../proxy/ca"
import { Ingest, buildRawFromRow, pickAuthHeaders } from "../../proxy/ingest"
import { ProxyReplay } from "../../proxy/replay"
import { ProxyServer } from "../../proxy/server"
import { ProxyStore, ProxyReplayStore } from "../../proxy/store"
import { lazy } from "../../util/lazy"
import { Log } from "../../util/log"
import { errors } from "../error"
import { HTTPException } from "hono/http-exception"
import { Project } from "../../project/project"
import { Instance } from "../../project/instance"
import { InstanceBootstrap } from "../../project/bootstrap"
import { Session } from "../../session"
import * as HarImport from "../../har/import"

const log = Log.create({ service: "proxy.routes" })

const ModeSchema = z.enum(["realtime", "offline"])

const FiltersSchema = z.object({
  excludeExtensions: z.array(z.string()).optional(),
  excludeContentTypes: z.array(z.string()).optional(),
  includePathPrefix: z.string().optional(),
})

const StatusSchema = z.object({
  running: z.boolean(),
  host: z.string().optional(),
  port: z.number().optional(),
  scope: z.array(z.string()).optional(),
  sessionID: z.string().optional(),
  startedAt: z.number().optional(),
  filters: FiltersSchema.optional(),
  mode: ModeSchema.optional(),
  dedup: z.boolean().optional(),
  dedupSkipped: z.number().optional(),
})

const StartSchema = z.object({
  port: z.number().int().min(1).max(65535),
  host: z.string().optional(),
  scope: z.array(z.string()).optional(),
  sessionID: z.string().optional(),
  filters: FiltersSchema.optional(),
  mode: ModeSchema.optional(),
  dedup: z.boolean().optional(),
})

const ModeBodySchema = z.object({ mode: ModeSchema })
const DedupBodySchema = z.object({ dedup: z.boolean() })

const HarImportSchema = z.object({
  har: z.string().optional().describe("HAR JSON text (browser/Burp/Caido export)"),
  path: z.string().optional().describe("Server-local path to a .har file, used when har is absent"),
  sessionID: z.string().optional().describe("Target session; a fresh project + session is created when omitted"),
  host: z.string().optional(),
  include: z.string().optional(),
  assets: z.boolean().optional(),
  role: z.string().optional(),
  limit: z.number().int().positive().max(5000).optional(),
  preview: z.number().int().min(0).max(50).optional(),
  dryRun: z.boolean().optional(),
})

const HarImportEntrySchema = z.object({
  method: z.string(),
  url: z.string(),
  host: z.string(),
  status: z.number(),
  contentType: z.string(),
  size: z.number(),
})

const HarImportResultSchema = z.object({
  total: z.number(),
  filtered: z.number(),
  imported: z.number(),
  duplicates: z.number(),
  invalid: z.number(),
  hosts: z.record(z.string(), z.number()),
  preview: z.array(HarImportEntrySchema),
  sessionID: z.string(),
  requestIDs: z.array(z.string()),
  proxyIDs: z.array(z.string()),
  errors: z.array(z.string()),
  dryRun: z.boolean(),
})

const IngestBatchSchema = z.object({
  ids: z.array(z.string()).min(1).max(500),
  sessionID: z.string().optional(),
  agent: z.string().optional(),
  instruction: z.string().optional(),
})

const IngestBatchResultSchema = z.object({
  requested: z.number(),
  ingested: z.number(),
  skipped: z.number(),
  failed: z.number(),
  sessionID: z.string().nullable(),
  errors: z.array(z.object({ id: z.string(), error: z.string() })),
})

const ReplaySchema = z.object({
  scheme: z.enum(["http", "https"]),
  method: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  path: z.string(),
  query: z.string().nullable().optional(),
  headers: z.record(z.string(), z.string()),
  body: z.string().nullable().optional(),
  timeoutMs: z.number().int().min(1).max(120_000).optional(),
  persist: z.boolean().optional(),
  analyze: z.boolean().optional(),
  sessionID: z.string().optional(),
  instruction: z.string().optional(),
})

const ReplayResultSchema = z.object({
  status: z.number(),
  statusText: z.string(),
  headers: z.record(z.string(), z.string()),
  body: z.string(),
  duration_ms: z.number(),
  request_body_size: z.number(),
  response_body_size: z.number(),
  truncated: z.boolean(),
  error: z.string().nullable(),
  sessionID: z.string().nullable().optional(),
})

// ── Replay tabs (Repeater) ───────────────────────────────────────────────
const ReplayTabSchema = z.object({
  id: z.string(),
  seq: z.number(),
  name: z.string().nullable(),
  scheme: z.string(),
  method: z.string(),
  host: z.string(),
  port: z.number(),
  path: z.string(),
  query: z.string().nullable(),
  raw_request: z.string(),
  status: z.number().nullable(),
  duration_ms: z.number().nullable(),
  response_headers: z.record(z.string(), z.string()).nullable(),
  response_body: z.string().nullable(),
  response_body_size: z.number().nullable(),
  response_truncated: z.boolean().nullable(),
  sensitive: z.array(z.string()).nullable(),
  error: z.string().nullable(),
  time_created: z.number(),
  time_updated: z.number(),
})

const ReplayTabCreateSchema = z.object({
  name: z.string().nullable().optional(),
  scheme: z.enum(["http", "https"]),
  method: z.string().min(1),
  host: z.string().min(1),
  port: z.number().int().min(1).max(65535),
  path: z.string(),
  query: z.string().nullable().optional(),
  raw_request: z.string(),
})

const ReplayTabUpdateSchema = z.object({
  name: z.string().nullable().optional(),
  scheme: z.enum(["http", "https"]).optional(),
  method: z.string().min(1).optional(),
  host: z.string().min(1).optional(),
  port: z.number().int().min(1).max(65535).optional(),
  path: z.string().optional(),
  query: z.string().nullable().optional(),
  raw_request: z.string().optional(),
})

const ReplayTabSendSchema = z.object({
  timeoutMs: z.number().int().min(1).max(120_000).optional(),
  analyze: z.boolean().optional(),
  sessionID: z.string().optional(),
  instruction: z.string().optional(),
})

const TrafficSummarySchema = z.object({
  id: z.string(),
  session_id: z.string().nullable(),
  scheme: z.string(),
  method: z.string(),
  host: z.string(),
  port: z.number(),
  path: z.string(),
  query: z.string().nullable(),
  status: z.number().nullable(),
  duration_ms: z.number(),
  in_scope: z.boolean(),
  ingested: z.boolean(),
  request_body_size: z.number(),
  request_truncated: z.boolean(),
  response_body_size: z.number(),
  response_truncated: z.boolean(),
  content_type: z.string().nullable(),
  sensitive: z.array(z.string()).nullable(),
  error: z.string().nullable(),
  time_created: z.number(),
  time_updated: z.number(),
})

const StatsSchema = z.object({
  total: z.number(),
  ingested: z.number(),
  hosts: z.number(),
  last: z.number().nullable(),
})

export const ProxyRoutes = lazy(() =>
  new Hono()
    // ── CA download ─────────────────────────────────────────────────────────
    .get(
      "/ca",
      describeRoute({
        summary: "Download proxy root CA",
        description:
          "Returns the local MITM proxy's self-signed root CA certificate (PEM). Install/trust this certificate in the OS or browser store to allow HTTPS interception by the proxy.",
        operationId: "proxy.ca",
        responses: {
          200: {
            description: "CA certificate (PEM)",
            content: { "application/x-pem-file": { schema: { type: "string" } } },
          },
          ...errors(404),
        },
      }),
      async (c) => {
        const pem = await ProxyCA.certPem()
        return c.body(pem, 200, {
          "content-type": "application/x-pem-file",
          "content-disposition": 'attachment; filename="hivehack-proxy-ca.pem"',
        })
      },
    )
    .get(
      "/ca.crt",
      describeRoute({
        summary: "Download proxy root CA (.crt alias)",
        description:
          "Same content as /proxy/ca, exposed with a .crt extension for OS importers that filter by suffix.",
        operationId: "proxy.ca.crt",
        responses: { 200: { description: "CA certificate (PEM)" } },
      }),
      async (c) => {
        const pem = await ProxyCA.certPem()
        return c.body(pem, 200, {
          "content-type": "application/x-x509-ca-cert",
          "content-disposition": 'attachment; filename="hivehack-proxy-ca.crt"',
        })
      },
    )
    // ── Lifecycle ───────────────────────────────────────────────────────────
    .get(
      "/status",
      describeRoute({
        summary: "Proxy status",
        description: "Reports whether the local MITM proxy is running and on which host:port.",
        operationId: "proxy.status",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(StatusSchema) } } },
        },
      }),
      (c) => c.json(ProxyServer.status()),
    )
    .post(
      "/start",
      describeRoute({
        summary: "Start the proxy",
        description:
          "Starts the local MITM proxy on the requested port. Returns 409 if already running; call /proxy/stop first.",
        operationId: "proxy.start",
        responses: {
          200: { description: "Started", content: { "application/json": { schema: resolver(StatusSchema) } } },
          ...errors(400, 409),
        },
      }),
      validator("json", StartSchema),
      async (c) => {
        const body = c.req.valid("json")
        if (ProxyServer.status().running) {
          throw new HTTPException(409, { message: "proxy already running" })
        }
        // For realtime mode without an explicit sessionID, create a new project
        // so each proxy session gets its own isolated workspace.
        let sessionID = body.sessionID
        if (!sessionID && body.mode !== "offline") {
          const now = new Date()
          const ts = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, "0")}${String(now.getDate()).padStart(2, "0")}-${String(now.getHours()).padStart(2, "0")}${String(now.getMinutes()).padStart(2, "0")}`
          const scopeLabel = body.scope?.length ? body.scope.slice(0, 2).join(", ") : "全局"
          const project = await Project.create({ name: `实时分析 · ${scopeLabel} · ${ts}` })
          // Switch the Instance context to the new project for this request
          const status = await Instance.provide({
            directory: project.directory,
            init: InstanceBootstrap,
            fn: async () => {
              return ProxyServer.startSingleton({
                host: body.host,
                port: body.port,
                scope: body.scope?.length ? body.scope : undefined,
                sessionID: undefined,
                filters: body.filters,
                mode: body.mode,
                dedup: body.dedup,
              })
            },
          })
          return c.json(status)
        }
        const status = await ProxyServer.startSingleton({
          host: body.host,
          port: body.port,
          scope: body.scope?.length ? body.scope : undefined,
          sessionID,
          filters: body.filters,
          mode: body.mode,
          dedup: body.dedup,
        })
        return c.json(status)
      },
    )
    .post(
      "/stop",
      describeRoute({
        summary: "Stop the proxy",
        description: "Stops the local MITM proxy if running. No-op when stopped.",
        operationId: "proxy.stop",
        responses: {
          200: { description: "Stopped", content: { "application/json": { schema: resolver(StatusSchema) } } },
        },
      }),
      async (c) => {
        await ProxyServer.stopSingleton()
        return c.json(ProxyServer.status())
      },
    )
    .post(
      "/dedup",
      describeRoute({
        summary: "Toggle capture-time dedup",
        description:
          "Enable/disable in-memory endpoint dedup of identical (scheme, method, host:port, path) tuples observed during the current run. When enabled, duplicates are still proxied to the client but skipped from persistence + ingest. Toggling resets the seen set + counter.",
        operationId: "proxy.dedup",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(StatusSchema) } } },
          ...errors(409),
        },
      }),
      validator("json", DedupBodySchema),
      (c) => {
        const body = c.req.valid("json")
        if (!ProxyServer.status().running) {
          throw new HTTPException(409, { message: "proxy not running" })
        }
        return c.json(ProxyServer.setDedup(body.dedup))
      },
    )
    .post(
      "/mode",
      describeRoute({
        summary: "Switch capture mode at runtime",
        description:
          "Switches between `realtime` (immediately feed each captured request to proxy-agent) and `offline` (record-only; user batch-replays selected rows later via /proxy/traffic/ingest). Requires the proxy to be running.",
        operationId: "proxy.mode",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(StatusSchema) } } },
          ...errors(400, 409),
        },
      }),
      validator("json", ModeBodySchema),
      (c) => {
        const body = c.req.valid("json")
        if (!ProxyServer.status().running) {
          throw new HTTPException(409, { message: "proxy not running" })
        }
        return c.json(ProxyServer.setMode(body.mode))
      },
    )
    // ── Traffic ─────────────────────────────────────────────────────────────
    .get(
      "/stats",
      describeRoute({
        summary: "Traffic stats",
        operationId: "proxy.stats",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(StatsSchema) } } },
        },
      }),
      (c) => c.json(ProxyStore.stats()),
    )
    .get(
      "/traffic",
      describeRoute({
        summary: "List traffic",
        description:
          "Lists captured HTTP transactions (newest first). Pass `sinceID` to fetch only rows newer than the given id (ascending) for incremental polling.",
        operationId: "proxy.traffic.list",
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: resolver(TrafficSummarySchema.array()) } },
          },
        },
      }),
      validator(
        "query",
        z.object({
          limit: z.coerce.number().int().min(1).max(1000).optional(),
          sinceID: z.string().optional(),
          beforeID: z.string().optional(),
          host: z.string().optional(),
          path: z.string().optional(),
          method: z.string().optional(),
          status: z.string().optional(),
          scopeOnly: z.coerce.boolean().optional(),
          hideStatic: z.coerce.boolean().optional(),
          sessionID: z.string().optional(),
        }),
      ),
      (c) => {
        const q = c.req.valid("query")
        return c.json(
          ProxyStore.list({
            ...q,
            method: q.method ? q.method.split(",").filter(Boolean) : undefined,
            status: q.status ? q.status.split(",").filter(Boolean) : undefined,
          }),
        )
      },
    )
    .get(
      "/traffic/:id",
      describeRoute({
        summary: "Get traffic detail",
        description: "Returns the full row including headers and (capped) bodies.",
        operationId: "proxy.traffic.get",
        responses: { 200: { description: "OK" }, ...errors(404) },
      }),
      validator("param", z.object({ id: z.string() })),
      (c) => {
        const id = c.req.valid("param").id
        const row = ProxyStore.get(id)
        if (!row) throw new HTTPException(404, { message: "not found" })
        return c.json(row)
      },
    )
    .post(
      "/traffic/ingest",
      describeRoute({
        summary: "Batch-replay captured rows into the agent",
        description:
          "Used by the offline mode workflow: the user selects N captured rows in the UI, then this endpoint replays each one through the standard ingest pipeline (deduped per session). Returns counts.",
        operationId: "proxy.traffic.ingest",
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: resolver(IngestBatchResultSchema) } },
          },
          ...errors(400),
        },
      }),
      validator("json", IngestBatchSchema),
      async (c) => {
        const body = c.req.valid("json")
        // Create a fresh project + session for each batch analysis so results
        // are isolated and don't pollute existing projects.
        // When the batch exceeds MAX_REQUESTS_PER_SESSION, automatically create
        // new sessions within the same project to avoid context overflow.
        const MAX_REQUESTS_PER_SESSION = 10

        let directory: string
        let resolvedSession: string | null = null
        const shouldDispose = !body.sessionID
        if (body.sessionID) {
          const session = await Session.get(body.sessionID)
          directory = session.directory
          resolvedSession = session.id
        } else {
          const hosts = new Set<string>()
          for (const id of body.ids) {
            const row = ProxyStore.get(id)
            if (row) hosts.add(row.host)
          }
          const projectName = hosts.size === 1
            ? `批量分析 · ${[...hosts][0]}`
            : `批量分析 · ${[...hosts].slice(0, 3).join(", ")}${hosts.size > 3 ? "…" : ""}`
          const project = await Project.create({ name: projectName })
          directory = project.directory
        }

        // Run the ingest within the target project's Instance context
        const result = await Instance.provide({
          directory,
          init: InstanceBootstrap,
          fn: async () => {
            let sessionRequestCount = 0
            let ingested = 0
            let skipped = 0
            let failed = 0
            const errors: { id: string; error: string }[] = []
            const ingestedIDs: string[] = []
            for (const id of body.ids) {
              const row = ProxyStore.get(id)
              if (!row) {
                failed++
                errors.push({ id, error: "not found" })
                continue
              }
              // When the current session reaches the batch limit, force a new session
              if (resolvedSession && sessionRequestCount >= MAX_REQUESTS_PER_SESSION) {
                resolvedSession = null
                sessionRequestCount = 0
              }
              try {
                const raw = buildRawFromRow({
                  scheme: row.scheme,
                  method: row.method,
                  host: row.host,
                  port: row.port,
                  path: row.path,
                  query: row.query,
                  request_headers: row.request_headers,
                  request_body: row.request_body,
                })
                const ingestResult = await Ingest.submit({
                  sessionID: resolvedSession ?? undefined,
                  rawRequest: raw,
                  response:
                    row.response_headers && row.response_body !== null
                      ? {
                          status: row.status ?? 0,
                          headers: row.response_headers,
                          body: row.response_body,
                        }
                      : undefined,
                  host: row.host,
                  authHeaders: pickAuthHeaders(row.request_headers),
                  agent: body.agent,
                  instruction: body.instruction,
                })
                if (!resolvedSession) resolvedSession = ingestResult.sessionID
                sessionRequestCount++
                if (ingestResult.skipped) skipped++
                else {
                  ingested++
                  ingestedIDs.push(id)
                }
              } catch (e) {
                failed++
                errors.push({ id, error: String(e) })
                log.error("batch ingest row failed", { id, error: String(e) })
              }
            }
            if (ingestedIDs.length) ProxyStore.markIngested(ingestedIDs, resolvedSession)
            const result = {
              requested: body.ids.length,
              ingested,
              skipped,
              failed,
              sessionID: resolvedSession,
              errors,
            }
            if (shouldDispose) await Instance.dispose()
            return result
          },
        })
        return c.json(result)
      },
    )
    .post(
      "/traffic/replay",
      describeRoute({
        summary: "Replay a (possibly edited) request",
        description:
          "Repeater-style manual replay: sends the supplied request to the upstream verbatim and returns the captured response. Set `persist: true` to also store the replayed transaction as a new traffic row. Set `analyze: true` to additionally feed the edited request + live response into proxy-agent (optionally targeting an existing `sessionID`); the resolved session id is returned.",
        operationId: "proxy.traffic.replay",
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: resolver(ReplayResultSchema) } },
          },
          ...errors(400),
        },
      }),
      validator("json", ReplaySchema),
      async (c) => {
        const body = c.req.valid("json")
        const result = await ProxyReplay.send(body)

        // Optionally forward the (edited) request + live response into a session
        // for proxy-agent analysis. Only meaningful on a successful send.
        if (body.analyze && !result.error) {
          let directory: string
          let resolvedSession: string | null = null
          const shouldDispose = !body.sessionID
          if (body.sessionID) {
            const session = await Session.get(body.sessionID)
            directory = session.directory
            resolvedSession = session.id
          } else {
            const project = await Project.create({ name: `重放分析 · ${body.host}` })
            directory = project.directory
          }
          const sessionID = await Instance.provide({
            directory,
            init: InstanceBootstrap,
            fn: async () => {
              const raw = buildRawFromRow({
                scheme: body.scheme,
                method: body.method,
                host: body.host,
                port: body.port,
                path: body.path,
                query: body.query ?? null,
                request_headers: body.headers,
                request_body: body.body ?? null,
              })
              const ingestResult = await Ingest.submit({
                sessionID: resolvedSession ?? undefined,
                rawRequest: raw,
                response: {
                  status: result.status,
                  headers: result.headers,
                  body: result.body,
                },
                host: body.host,
                authHeaders: pickAuthHeaders(body.headers),
                instruction: body.instruction,
              })
              if (shouldDispose) await Instance.dispose()
              return ingestResult.sessionID
            },
          })
          result.sessionID = sessionID
        }

        return c.json(result)
      },
    )
    .delete(
      "/traffic",
      describeRoute({
        summary: "Clear all traffic",
        description: "Deletes every row in the proxy_traffic table. Returns the number of rows deleted.",
        operationId: "proxy.traffic.clear",
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: resolver(z.object({ deleted: z.number() })) } },
          },
        },
      }),
      (c) => {
        const deleted = ProxyStore.clear()
        // Clearing the table is the user's signal for a fresh slate; drop the
        // dedup memory too so the same hosts can be captured again immediately.
        ProxyServer.resetDedup()
        return c.json({ deleted })
      },
    )
    // ── Replay tabs (Repeater) ───────────────────────────────────────────────
    .get(
      "/replay",
      describeRoute({
        summary: "List replay tabs",
        description: "Lists all persisted Repeater-style replay tabs (oldest first), each with its latest response.",
        operationId: "proxy.replay.list",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(ReplayTabSchema.array()) } } },
        },
      }),
      (c) => c.json(ProxyReplayStore.list()),
    )
    .post(
      "/replay",
      describeRoute({
        summary: "Create a replay tab",
        description: "Creates a new persisted replay tab seeded with a raw request and its connection context.",
        operationId: "proxy.replay.create",
        responses: {
          200: { description: "Created", content: { "application/json": { schema: resolver(ReplayTabSchema) } } },
          ...errors(400),
        },
      }),
      validator("json", ReplayTabCreateSchema),
      (c) => c.json(ProxyReplayStore.create(c.req.valid("json"))),
    )
    .patch(
      "/replay/:id",
      describeRoute({
        summary: "Update a replay tab request",
        description: "Persists edits to a replay tab's raw request, connection context, or display name.",
        operationId: "proxy.replay.update",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(ReplayTabSchema) } } },
          ...errors(404),
        },
      }),
      validator("param", z.object({ id: z.string() })),
      validator("json", ReplayTabUpdateSchema),
      (c) => {
        const row = ProxyReplayStore.updateRequest(c.req.valid("param").id, c.req.valid("json"))
        if (!row) throw new HTTPException(404, { message: "not found" })
        return c.json(row)
      },
    )
    .delete(
      "/replay/:id",
      describeRoute({
        summary: "Delete a replay tab",
        operationId: "proxy.replay.delete",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(z.object({ deleted: z.boolean() })) } } },
        },
      }),
      validator("param", z.object({ id: z.string() })),
      (c) => c.json({ deleted: ProxyReplayStore.remove(c.req.valid("param").id) }),
    )
    .post(
      "/replay/:id/send",
      describeRoute({
        summary: "Send a replay tab",
        description:
          "Parses the tab's stored raw request, sends it upstream verbatim, persists the response on the tab, and returns the updated tab. Set `analyze: true` to additionally feed the request + live response into proxy-agent (optionally targeting an existing `sessionID`).",
        operationId: "proxy.replay.send",
        responses: {
          200: { description: "OK", content: { "application/json": { schema: resolver(ReplayTabSchema) } } },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ id: z.string() })),
      validator("json", ReplayTabSendSchema),
      async (c) => {
        const id = c.req.valid("param").id
        const body = c.req.valid("json")
        const tab = ProxyReplayStore.get(id)
        if (!tab) throw new HTTPException(404, { message: "not found" })

        const parsed = parseRawRequest(tab.raw_request, {
          scheme: tab.scheme as "http" | "https",
          host: tab.host,
          port: tab.port,
          query: tab.query,
        })
        if (!parsed) throw new HTTPException(400, { message: "无法解析请求行" })

        const result = await ProxyReplay.send({ ...parsed, timeoutMs: body.timeoutMs })

        // Persist the latest response + sync the base context derived from the
        // (possibly edited) request line so subsequent sends stay consistent.
        ProxyReplayStore.updateRequest(id, {
          scheme: parsed.scheme,
          method: parsed.method,
          host: parsed.host,
          port: parsed.port,
          path: parsed.path,
          query: parsed.query,
        })
        ProxyReplayStore.updateResponse(id, {
          status: result.error ? null : result.status,
          duration_ms: result.duration_ms,
          response_headers: result.error ? null : result.headers,
          response_body: result.error ? null : result.body,
          error: result.error,
        })

        if (body.analyze && !result.error) {
          let directory: string
          let resolvedSession: string | null = null
          const shouldDispose = !body.sessionID
          if (body.sessionID) {
            const session = await Session.get(body.sessionID)
            directory = session.directory
            resolvedSession = session.id
          } else {
            const project = await Project.create({ name: `重放分析 · ${parsed.host}` })
            directory = project.directory
          }
          await Instance.provide({
            directory,
            init: InstanceBootstrap,
            fn: async () => {
              const raw = buildRawFromRow({
                scheme: parsed.scheme,
                method: parsed.method,
                host: parsed.host,
                port: parsed.port,
                path: parsed.path,
                query: parsed.query ?? null,
                request_headers: parsed.headers,
                request_body: parsed.body ?? null,
              })
              const ingestResult = await Ingest.submit({
                sessionID: resolvedSession ?? undefined,
                rawRequest: raw,
                response: { status: result.status, headers: result.headers, body: result.body },
                host: parsed.host,
                authHeaders: pickAuthHeaders(parsed.headers),
                instruction: body.instruction,
              })
              if (shouldDispose) await Instance.dispose()
              return ingestResult.sessionID
            },
          })
        }

        return c.json(ProxyReplayStore.get(id)!)
      },
    )
    .post(
      "/har/import",
      describeRoute({
        summary: "Import a HAR file into captured traffic",
        description:
          "Parses a HAR (browser DevTools / Burp / Caido export) into HiveHack request rows and proxy traffic rows. With dryRun it only previews: no database writes, no network. Imported rows stay `ingested: false` so they can later be batch-replayed into an agent from the PROXY page.",
        operationId: "proxy.har.import",
        responses: {
          200: {
            description: "OK",
            content: { "application/json": { schema: resolver(HarImportResultSchema) } },
          },
          ...errors(400),
        },
      }),
      validator("json", HarImportSchema),
      async (c) => {
        const body = c.req.valid("json")
        const text = body.har ?? (body.path ? await Bun.file(body.path).text() : undefined)
        if (!text) throw new HTTPException(400, { message: "har or path is required" })
        let txs: ReturnType<typeof HarImport.load>
        try {
          txs = HarImport.load(text)
        } catch (error) {
          throw new HTTPException(400, { message: `invalid HAR: ${String(error)}` })
        }
        const options = {
          host: body.host,
          include: body.include,
          assets: body.assets,
          role: body.role,
          limit: body.limit,
          preview: body.preview,
        }
        if (body.dryRun) {
          return c.json(await HarImport.run(txs, { ...options, sessionID: body.sessionID ?? "", dryRun: true }))
        }
        const name = body.host ? `HAR 导入 · ${body.host}` : "HAR 导入"
        const directory = body.sessionID
          ? (await Session.get(body.sessionID)).directory
          : (await Project.create({ name })).directory
        const result = await Instance.provide({
          directory,
          init: InstanceBootstrap,
          fn: async () => {
            const sessionID = body.sessionID ?? (await Session.create({})).id
            const out = await HarImport.run(txs, { ...options, sessionID })
            if (!body.sessionID) await Instance.dispose()
            return out
          },
        })
        return c.json(result)
      },
    ),
)

// Parse a raw HTTP/1.1 request back into a structured replay payload. `base`
// carries the scheme/host/port/query context the raw text alone can't always
// express; an absolute-form target or a Host header overrides it.
function parseRawRequest(
  raw: string,
  base: { scheme: "http" | "https"; host: string; port: number; query: string | null },
): ProxyReplay.Input | null {
  const normalized = raw.replace(/\r\n/g, "\n")
  const sepIdx = normalized.indexOf("\n\n")
  const head = sepIdx === -1 ? normalized : normalized.slice(0, sepIdx)
  const bodyText = sepIdx === -1 ? "" : normalized.slice(sepIdx + 2)
  const lines = head.split("\n")
  const requestLine = lines.shift()
  if (!requestLine) return null
  const parts = requestLine.trim().split(/\s+/)
  if (parts.length < 2) return null
  const method = parts[0].toUpperCase()
  const target = parts[1]

  const headers: Record<string, string> = {}
  for (const line of lines) {
    if (!line.trim()) continue
    const idx = line.indexOf(":")
    if (idx === -1) continue
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (key) headers[key] = val
  }

  let scheme = base.scheme
  let host = base.host
  let port = base.port
  let path = target
  let query: string | null = base.query

  if (/^https?:\/\//i.test(target)) {
    try {
      const u = new URL(target)
      scheme = u.protocol.replace(":", "") === "https" ? "https" : "http"
      host = u.hostname
      port = u.port ? Number(u.port) : scheme === "https" ? 443 : 80
      path = u.pathname || "/"
      query = u.search ? u.search.slice(1) : null
    } catch {
      return null
    }
  } else {
    const qIdx = target.indexOf("?")
    path = qIdx === -1 ? target : target.slice(0, qIdx)
    query = qIdx === -1 ? null : target.slice(qIdx + 1)
    const hostHeader = Object.entries(headers).find(([k]) => k.toLowerCase() === "host")?.[1]
    if (hostHeader) {
      const [h, p] = hostHeader.split(":")
      host = h
      port = p ? Number(p) : scheme === "https" ? 443 : 80
    }
  }
  if (!path) path = "/"

  return { scheme, method, host, port, path, query, headers, body: bodyText.length ? bodyText : null }
}
