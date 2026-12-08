import { Hono } from "hono"
import { stream } from "hono/streaming"
import { describeRoute, validator, resolver } from "hono-openapi"
import { generateText } from "ai"
import z from "zod"
import { Session } from "../../session"
import { MessageV2 } from "../../session/message-v2"
import { SessionPrompt } from "../../session/prompt"
import { PromptQueue } from "../../session/prompt-queue"
import { SessionCompaction } from "../../session/compaction"
import { SessionRevert } from "../../session/revert"
import { SessionStatus } from "@/session/status"
import { SessionSummary } from "@/session/summary"
import { HackbrowserStatus } from "@/session/hackbrowser-status"
import { Todo } from "../../session/todo"
import { Vulnerability } from "../../session/vulnerability"
import { Blackboard } from "../../session/blackboard"
import { Request } from "../../session/request"
import { WebCredential } from "../../session/web/web-credential"
import { WebRole } from "../../session/web/web-role"
import { WebObject } from "../../session/web/web-object"
import { WebFunction } from "../../session/web/web-function"
import { WebRetest } from "../../session/web/web-retest"
import { WebSensitive } from "../../session/web/web-sensitive"
import { WebSubdomain } from "../../session/web/web-subdomain"
import { Agent } from "../../agent/agent"
import { Provider } from "../../provider/provider"
import { Snapshot } from "@/snapshot"
import { Log } from "../../util/log"
import { PermissionNext } from "@/permission/next"
import { ProxySettings } from "../../proxy/settings"
import { errors } from "../error"
import { lazy } from "../../util/lazy"
import { Bus } from "@/bus"
import { NamedError } from "@hivehack-io/util/error"

const log = Log.create({ service: "server" })

const MAX_REQUEST_SIZE = 16 * 1024 // 16 KB
const MAX_REQUEST_HEADERS = 20 // First N headers
const MAX_REQUEST_BODY = 8 * 1024 // 8 KB

function truncateRawRequest(rawRequest: string): string {
  const originalSize = Buffer.byteLength(rawRequest, "utf-8")

  const lines = rawRequest.split("\n")
  if (lines.length === 0) return rawRequest

  // 1. Keep request line (GET /path HTTP/1.1)
  const requestLine = lines[0]
  const result: string[] = [requestLine]

  // 2. Find blank line separating headers and body
  let blankLineIndex = -1
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() === "") {
      blankLineIndex = i
      break
    }
  }

  // 3. Add headers (up to MAX_REQUEST_HEADERS)
  const headerLines = blankLineIndex === -1 ? lines.slice(1) : lines.slice(1, blankLineIndex)
  const truncatedHeaders = headerLines.slice(0, MAX_REQUEST_HEADERS)
  result.push(...truncatedHeaders)

  const removedHeaderCount = headerLines.length - truncatedHeaders.length
  if (removedHeaderCount > 0) {
    result.push(`[... ${removedHeaderCount} more headers truncated ...]`)
  }

  // 4. Add blank line if there was one
  if (blankLineIndex !== -1) {
    result.push("")

    // 5. Add body (up to MAX_REQUEST_BODY)
    const bodyLines = lines.slice(blankLineIndex + 1)
    const bodyText = bodyLines.join("\n")
    const bodySize = Buffer.byteLength(bodyText, "utf-8")

    if (bodySize > MAX_REQUEST_BODY) {
      const truncatedBody = bodyText.slice(0, MAX_REQUEST_BODY)
      result.push(truncatedBody)
      result.push(
        `\n[... body truncated: showing first ${formatSize(MAX_REQUEST_BODY)} of ${formatSize(bodySize)} ...]`,
      )
    } else {
      result.push(bodyText)
    }
  }

  const finalResult = result.join("\n")
  const finalSize = Buffer.byteLength(finalResult, "utf-8")

  // Log only if truncation occurred
  if (removedHeaderCount > 0 || originalSize !== finalSize) {
    log.debug("truncated raw request", {
      originalSize,
      finalSize,
      removedHeaders: removedHeaderCount,
    })
  }

  return finalResult
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

function buildPromptWithCredentialContext(
  rawRequest: string,
  credentialID?: string,
  processedResponse?: string,
): string {
  const lines: string[] = []

  lines.push("## Credential Context")

  if (!credentialID) {
    lines.push("UNAUTHENTICATED (no credential provided by browser extension)")
  } else {
    const cred = WebCredential.getById(credentialID)
    if (!cred) {
      lines.push(`- credential_id: ${credentialID} (NOT FOUND in database)`)
    } else {
      lines.push(`- credential_id: ${cred.id}`)
      lines.push(`- label: ${cred.label}`)
      if (cred.container_id) {
        lines.push(`- container_id: ${cred.container_id}`)
      }
      if (Object.keys(cred.headers).length > 0) {
        lines.push("- headers:")
        for (const [key, value] of Object.entries(cred.headers)) {
          // Truncate long values for display
          const displayValue = value.length > 80 ? value.slice(0, 80) + "..." : value
          lines.push(`  - ${key}: ${displayValue}`)
        }
      }
      if (cred.role_id) {
        lines.push(`- role_id: ${cred.role_id}`)
      }
    }
  }

  lines.push("")
  lines.push("## Raw HTTP Request")
  lines.push("```")
  lines.push(rawRequest)
  lines.push("```")

  // Add response if available
  if (processedResponse) {
    lines.push("")
    lines.push("## Response")
    lines.push("```")
    lines.push(processedResponse)
    lines.push("```")
  }

  return lines.join("\n")
}

// Per-session ingest scheduler. Replaces the old strict-serial queue
// (prev.then(task)). Motivation: when hackbrowser captures 50 requests,
// each ingest kicks off a full proxy-agent orchestrator turn which may
// spawn proxy-analyzer + N proxy-tester-* subagent calls. A strict chain
// meant every subsequent request waited for the complete LLM ping-pong
// of its predecessor, so the operator would sit and stare at
// "VULNERABILITIES (0)" for minutes even though 20 requests were already
// captured and queued. We now run up to INGEST_CONCURRENCY prompts in
// parallel per session so the first batch of findings lands within a
// few seconds rather than after the full serial pipeline drains.
//
// Tradeoffs:
// - Higher peak LLM concurrency. Model providers rate-limit, but the
//   orchestrator itself gates its subagent launches so the amplification
//   from N to (N × subagents) is capped per orchestrator turn.
// - Order of ingested requests is no longer guaranteed. proxy-agent
//   treats each request independently (prompt § "analyze this endpoint"),
//   so out-of-order processing is acceptable.
//
// The queue is kept so the UI can expose "pending vs in-flight" counts
// (see ingestStats() below) for the vulnerability panel's visibility
// affordance.
const INGEST_CONCURRENCY = Number(process.env["HIVEHACK_INGEST_CONCURRENCY"] ?? "3")

interface IngestTask {
  id: string
  label: string
  task: () => Promise<unknown>
  queuedAt: number
}

interface IngestSlot {
  /** Requests waiting for a free slot. */
  pending: IngestTask[]
  /** Currently-running task count. Bounded by INGEST_CONCURRENCY. */
  inflight: number
}
const ingestState = new Map<string, IngestSlot>()

function ingestStep(sessionID: string) {
  const slot = ingestState.get(sessionID)
  if (!slot) return
  while (slot.inflight < INGEST_CONCURRENCY && slot.pending.length > 0) {
    const item = slot.pending.shift()
    if (!item) break
    slot.inflight++
    Promise.resolve()
      .then(item.task)
      .catch((err) => log.error("ingest prompt failed", { sessionID, error: err }))
      .finally(() => {
        slot.inflight--
        // Chain to the next pending task. If nothing is queued and
        // nothing is running, drop the slot to free memory.
        if (slot.pending.length === 0 && slot.inflight === 0) {
          ingestState.delete(sessionID)
          return
        }
        ingestStep(sessionID)
      })
  }
}

function ingestEnqueue(sessionID: string, meta: Omit<IngestTask, "task">, task: () => Promise<unknown>) {
  const slot = ingestState.get(sessionID) ?? { pending: [], inflight: 0 }
  slot.pending.push({ ...meta, task })
  ingestState.set(sessionID, slot)
  ingestStep(sessionID)
}

/** Snapshot of the ingest scheduler for UI visibility. */
function ingestStats(): Record<string, { pending: number; inflight: number }> {
  const out: Record<string, { pending: number; inflight: number }> = {}
  for (const [sid, s] of ingestState.entries()) {
    out[sid] = { pending: s.pending.length, inflight: s.inflight }
  }
  return out
}

export const SessionRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List sessions",
        description: "Get a list of all HiveHack sessions, sorted by most recently updated.",
        operationId: "session.list",
        responses: {
          200: {
            description: "List of sessions",
            content: {
              "application/json": {
                schema: resolver(Session.Info.array()),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z.object({
          directory: z.string().optional().meta({ description: "Filter sessions by project directory" }),
          roots: z.coerce.boolean().optional().meta({ description: "Only return root sessions (no parentID)" }),
          start: z.coerce
            .number()
            .optional()
            .meta({ description: "Filter sessions updated on or after this timestamp (milliseconds since epoch)" }),
          search: z.string().optional().meta({ description: "Filter sessions by title (case-insensitive)" }),
          limit: z.coerce.number().optional().meta({ description: "Maximum number of sessions to return" }),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const sessions: Session.Info[] = []
        for await (const session of Session.list({
          directory: query.directory,
          roots: query.roots,
          start: query.start,
          search: query.search,
          limit: query.limit,
        })) {
          sessions.push(session)
        }
        return c.json(sessions)
      },
    )
    .get(
      "/metrics",
      describeRoute({
        summary: "Session metrics",
        description:
          "Aggregated per-session statistics (tokens, cost, agents, first prompt, vulnerability count) computed in SQL. Much cheaper than pulling full transcripts via session.messages for every task.",
        operationId: "session.metrics",
        responses: {
          200: {
            description: "List of session metrics",
            content: {
              "application/json": {
                schema: resolver(Session.Metrics.array()),
              },
            },
          },
        },
      }),
      validator(
        "query",
        z.object({
          directory: z.string().optional().meta({ description: "Filter sessions by project directory" }),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(Session.metrics({ directory: query.directory }))
      },
    )
    .get(
      "/vulnerability/overview",
      describeRoute({
        summary: "All vulnerabilities overview",
        description:
          "Every vulnerability across all projects joined with its owning session (directory + title). Lets the home dashboard aggregate severity counts and recent findings in a single request instead of one session.vulnerability call per task.",
        operationId: "session.vulnerabilityOverview",
        responses: {
          200: {
            description: "Vulnerability overview",
            content: {
              "application/json": {
                schema: resolver(Vulnerability.Overview.array()),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(Vulnerability.overview())
      },
    )
    .get(
      "/status",
      describeRoute({
        summary: "Get session status",
        description: "Retrieve the current status of all sessions, including active, idle, and completed states.",
        operationId: "session.status",
        responses: {
          200: {
            description: "Get session status",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), SessionStatus.Info)),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) => {
        const result = SessionStatus.list()
        return c.json(result)
      },
    )
    .get(
      "/hackbrowser/status",
      describeRoute({
        summary: "Get hackbrowser status",
        description:
          "Retrieve the current hackbrowser run state for all sessions (phase, page/endpoint counters, errors). Sessions with no hackbrowser run are omitted.",
        operationId: "session.hackbrowserStatus",
        responses: {
          200: {
            description: "Hackbrowser status map keyed by sessionID",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), HackbrowserStatus.Info)),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) => {
        const result = HackbrowserStatus.list()
        return c.json(result)
      },
    )
    .get(
      "/ingest/stats",
      describeRoute({
        summary: "Get ingest queue stats",
        description:
          "Snapshot of the per-session ingest scheduler. `pending` = captured requests waiting for a free LLM slot, `inflight` = requests currently being analyzed by proxy-agent + subagents. Empty map means no sessions are processing. Used by the UI to surface '正在分析 N / 等待 M' visibility on the vulnerability panel so operators don't stare at '0 漏洞' while the pipeline is actually busy.",
        operationId: "session.ingestStats",
        responses: {
          200: {
            description: "Ingest queue stats keyed by sessionID",
            content: {
              "application/json": {
                schema: resolver(
                  z.record(
                    z.string(),
                    z.object({
                      pending: z.number().int().min(0),
                      inflight: z.number().int().min(0),
                    }),
                  ),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      async (c) => c.json(ingestStats()),
    )
    .get(
      "/:sessionID/ingest/queue",
      describeRoute({
        summary: "Get session ingest queue",
        description: "List pending and in-flight ingest tasks for a session.",
        operationId: "session.ingestQueue",
        responses: {
          200: {
            description: "Ingest queue snapshot",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    items: z.array(
                      z.object({ id: z.string(), label: z.string(), queuedAt: z.number() }),
                    ),
                    inflight: z.number().int().min(0),
                  }),
                ),
              },
            },
          },
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const slot = ingestState.get(c.req.valid("param").sessionID)
        const items = (slot?.pending ?? []).map(({ id, label, queuedAt }) => ({ id, label, queuedAt }))
        return c.json({ items, inflight: slot?.inflight ?? 0 })
      },
    )
    .delete(
      "/:sessionID/ingest/queue/:taskID",
      describeRoute({
        summary: "Remove ingest queue task",
        description: "Remove a specific pending task from the session ingest queue.",
        operationId: "session.ingestQueueDelete",
        responses: { 200: { description: "Removed", content: { "application/json": { schema: resolver(z.boolean()) } } } },
      }),
      validator("param", z.object({ sessionID: z.string(), taskID: z.string() })),
      async (c) => {
        const { sessionID, taskID } = c.req.valid("param")
        const slot = ingestState.get(sessionID)
        if (!slot) return c.json(false)
        const idx = slot.pending.findIndex((t) => t.id === taskID)
        if (idx === -1) return c.json(false)
        slot.pending.splice(idx, 1)
        return c.json(true)
      },
    )
    .post(
      "/:sessionID/ingest/queue/:taskID/prioritize",
      describeRoute({
        summary: "Prioritize ingest queue task",
        description: "Move a pending task to the front of the session ingest queue.",
        operationId: "session.ingestQueuePrioritize",
        responses: { 200: { description: "Prioritized", content: { "application/json": { schema: resolver(z.boolean()) } } } },
      }),
      validator("param", z.object({ sessionID: z.string(), taskID: z.string() })),
      async (c) => {
        const { sessionID, taskID } = c.req.valid("param")
        const slot = ingestState.get(sessionID)
        if (!slot) return c.json(false)
        const idx = slot.pending.findIndex((t) => t.id === taskID)
        if (idx <= 0) return c.json(false)
        const [item] = slot.pending.splice(idx, 1)
        slot.pending.unshift(item)
        return c.json(true)
      },
    )
    .get(
      "/:sessionID/prompt/queue",
      describeRoute({
        summary: "Get session prompt queue",
        description: "List pending user prompts queued for the session and any currently processing prompt.",
        operationId: "session.promptQueue",
        responses: {
          200: {
            description: "Prompt queue snapshot",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    items: z.array(z.object({ id: z.string(), label: z.string(), mode: z.string(), queuedAt: z.number() })),
                    inflight: z.number().int().min(0),
                  }),
                ),
              },
            },
          },
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => c.json(PromptQueue.list(c.req.valid("param").sessionID)),
    )
    .post(
      "/:sessionID/prompt/queue",
      describeRoute({
        summary: "Enqueue prompt",
        description: "Queue a user prompt to be sent once the session is idle.",
        operationId: "session.promptQueueCreate",
        responses: { 204: { description: "Enqueued" } },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      validator("json", PromptQueue.Item),
      async (c) => {
        const { sessionID } = c.req.valid("param")
        PromptQueue.enqueue({ sessionID, ...c.req.valid("json") })
        return c.body(null, 204)
      },
    )
    .delete(
      "/:sessionID/prompt/queue/:itemID",
      describeRoute({
        summary: "Remove prompt queue item",
        description: "Remove a pending prompt from the session queue.",
        operationId: "session.promptQueueDelete",
        responses: { 200: { description: "Removed", content: { "application/json": { schema: resolver(z.boolean()) } } } },
      }),
      validator("param", z.object({ sessionID: z.string(), itemID: z.string() })),
      async (c) => {
        const { sessionID, itemID } = c.req.valid("param")
        return c.json(PromptQueue.remove(sessionID, itemID))
      },
    )
    .post(
      "/:sessionID/prompt/queue/:itemID/prioritize",
      describeRoute({
        summary: "Prioritize prompt queue item",
        description: "Move a pending prompt to the front of the session queue.",
        operationId: "session.promptQueuePrioritize",
        responses: { 200: { description: "Prioritized", content: { "application/json": { schema: resolver(z.boolean()) } } } },
      }),
      validator("param", z.object({ sessionID: z.string(), itemID: z.string() })),
      async (c) => {
        const { sessionID, itemID } = c.req.valid("param")
        return c.json(PromptQueue.prioritize(sessionID, itemID))
      },
    )
    .post(
      "/:sessionID/hackbrowser/launch",
      describeRoute({
        summary: "Launch a hackbrowser crawl",
        description:
          "Start a hackbrowser crawl for a session. Returns immediately with a KickOffResult; captures stream into the session asynchronously.",
        operationId: "session.hackbrowserLaunch",
        responses: {
          200: {
            description: "Crawl successfully kicked off; returns sessionID + started flag + status message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    sessionID: z.string(),
                    started: z.boolean(),
                    message: z.string(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      validator(
        "json",
        z.object({
          target: z.string().url(),
          credentials: z.array(z.string()).optional(),
          scope: z.array(z.string()).optional(),
          exclude: z.array(z.string()).optional(),
          steps: z.number().int().min(1).max(200).optional(),
          headless: z.boolean().optional(),
        }),
      ),
      async (c) => {
        const { launchHackbrowser } = await import("@/tool/hackbrowser-launcher")
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const result = await launchHackbrowser({
          sessionID,
          target: body.target,
          credentials: body.credentials,
          scope: body.scope,
          exclude: body.exclude,
          steps: body.steps,
          headless: body.headless,
        })
        return c.json(result)
      },
    )
    .post(
      "/:sessionID/hackbrowser/stop",
      describeRoute({
        summary: "Stop the active hackbrowser run for a session",
        description:
          "Cancels an in-flight hackbrowser crawl (legacy hard stop — closes the browser). Returns false when no hackbrowser run is active for this session. For UI-driven cancellation that preserves the browser window, use /hackbrowser/pause.",
        operationId: "session.hackbrowserStop",
        responses: {
          200: {
            description: "true when a run was cancelled, false when no active run",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      async (c) => {
        const { stopHackbrowser } = await import("@/tool/hackbrowser-launcher")
        const stopped = stopHackbrowser(c.req.valid("param").sessionID)
        return c.json(stopped)
      },
    )
    .post(
      "/:sessionID/hackbrowser/pause",
      describeRoute({
        summary: "Pause the active hackbrowser run",
        description:
          "Pauses an in-flight hackbrowser crawl: the AI agent stops at the next page boundary but the chromium window is left open so the user can manually log in / interact. Resume the run with /hackbrowser/resume, or tear it down with /hackbrowser/kill.",
        operationId: "session.hackbrowserPause",
        responses: {
          200: {
            description: "true when a run was paused, false when no active run",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const { pauseHackbrowser } = await import("@/tool/hackbrowser-launcher")
        return c.json(pauseHackbrowser(c.req.valid("param").sessionID))
      },
    )
    .post(
      "/:sessionID/hackbrowser/resume",
      describeRoute({
        summary: "Resume a paused hackbrowser run",
        description:
          "Resumes a previously paused hackbrowser crawl: the AI agent re-attaches to the existing chromium session (cookies/storage from any manual login are preserved) and continues the BFS from the saved page queue.",
        operationId: "session.hackbrowserResume",
        responses: {
          200: {
            description: "true when resumed, false when no active worker",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const { resumeHackbrowser } = await import("@/tool/hackbrowser-launcher")
        return c.json(resumeHackbrowser(c.req.valid("param").sessionID))
      },
    )
    .post(
      "/:sessionID/hackbrowser/kill",
      describeRoute({
        summary: "Tear down a paused hackbrowser run",
        description:
          "Closes the chromium window and exits the worker process for a paused (or active) hackbrowser run. The session phase is finalised as completed.",
        operationId: "session.hackbrowserKill",
        responses: {
          200: {
            description: "true when killed, false when no active worker",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const { killHackbrowser } = await import("@/tool/hackbrowser-launcher")
        return c.json(killHackbrowser(c.req.valid("param").sessionID))
      },
    )
    .get(
      "/:sessionID",
      describeRoute({
        summary: "Get session",
        description: "Retrieve detailed information about a specific HiveHack session.",
        tags: ["Session"],
        operationId: "session.get",
        responses: {
          200: {
            description: "Get session",
            content: {
              "application/json": {
                schema: resolver(Session.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.get.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        log.info("SEARCH", { url: c.req.url })
        const session = await Session.get(sessionID)
        return c.json(session)
      },
    )
    .get(
      "/:sessionID/children",
      describeRoute({
        summary: "Get session children",
        tags: ["Session"],
        description: "Retrieve all child sessions that were forked from the specified parent session.",
        operationId: "session.children",
        responses: {
          200: {
            description: "List of children",
            content: {
              "application/json": {
                schema: resolver(Session.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.children.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await Session.children(sessionID)
        return c.json(session)
      },
    )
    .get(
      "/:sessionID/todo",
      describeRoute({
        summary: "Get session todos",
        description: "Retrieve the todo list associated with a specific session, showing tasks and action items.",
        operationId: "session.todo",
        responses: {
          200: {
            description: "Todo list",
            content: {
              "application/json": {
                schema: resolver(Todo.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const todos = await Todo.get(sessionID)
        return c.json(todos)
      },
    )
    .put(
      "/:sessionID/todo",
      describeRoute({
        summary: "Update session todos",
        description: "Set/overwrite the complete list of todos for a specific session.",
        operationId: "session.todoUpdate",
        responses: {
          200: {
            description: "Todos successfully updated",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          todos: Todo.Info.array(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const todos = c.req.valid("json").todos
        await Todo.update({ sessionID, todos })
        return c.json(true)
      },
    )
    .get(
      "/:sessionID/vulnerability",
      describeRoute({
        summary: "Get session vulnerabilities",
        description: "Retrieve the list of vulnerabilities reported for a specific session.",
        operationId: "session.vulnerability",
        responses: {
          200: {
            description: "Vulnerability list",
            content: {
              "application/json": {
                schema: resolver(Vulnerability.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const list = Vulnerability.get(sessionID)
        return c.json(list)
      },
    )
    .patch(
      "/:sessionID/vulnerability/:vulnerabilityID",
      describeRoute({
        summary: "Update session vulnerability",
        description: "Update mutable fields (status, severity, title, etc.) of a single vulnerability.",
        operationId: "session.updateVulnerability",
        responses: {
          200: {
            description: "Updated vulnerability",
            content: {
              "application/json": {
                schema: resolver(Vulnerability.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          vulnerabilityID: z.string().meta({ description: "Vulnerability ID" }),
        }),
      ),
      validator("json", Vulnerability.Patch),
      async (c) => {
        const params = c.req.valid("param")
        const patch = c.req.valid("json")
        const updated = Vulnerability.update(params.vulnerabilityID, patch)
        if (!updated) return c.json({ errors: [{ message: "vulnerability not found" }] }, 404)
        return c.json(updated)
      },
    )
    .delete(
      "/:sessionID/vulnerability/:vulnerabilityID",
      describeRoute({
        summary: "Delete session vulnerability",
        description: "Delete a single vulnerability record from the session.",
        operationId: "session.deleteVulnerability",
        responses: {
          200: {
            description: "Successfully deleted",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          vulnerabilityID: z.string().meta({ description: "Vulnerability ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        const ok = Vulnerability.remove(params.vulnerabilityID)
        return c.json(ok)
      },
    )
    .get(
      "/:sessionID/blackboard",
      describeRoute({
        summary: "Get session blackboard",
        description: "Retrieve the blackboard facts (task-level context) associated with a root session.",
        operationId: "session.blackboard",
        responses: {
          200: {
            description: "Blackboard items",
            content: {
              "application/json": {
                schema: resolver(Blackboard.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const items = Blackboard.get(sessionID)
        return c.json(items)
      },
    )
    .patch(
      "/:sessionID/blackboard/:blackboardID",
      describeRoute({
        summary: "Update blackboard item",
        description: "Update mutable fields (kind, title, content) of a single blackboard fact.",
        operationId: "session.updateBlackboard",
        responses: {
          200: {
            description: "Updated blackboard item",
            content: {
              "application/json": {
                schema: resolver(Blackboard.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          blackboardID: z.string().meta({ description: "Blackboard item ID" }),
        }),
      ),
      validator(
        "json",
        Blackboard.Info.partial().pick({ kind: true, title: true, content: true }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        const result = Blackboard.update({ id: params.blackboardID, data: body })
        return c.json(result)
      },
    )
    .delete(
      "/:sessionID/blackboard/:blackboardID",
      describeRoute({
        summary: "Delete blackboard item",
        description: "Delete a single blackboard fact from the session.",
        operationId: "session.deleteBlackboard",
        responses: {
          200: {
            description: "Deleted",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          blackboardID: z.string().meta({ description: "Blackboard item ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        const ok = Blackboard.remove({ id: params.blackboardID })
        return c.json(ok)
      },
    )
    .get(
      "/:sessionID/blackboard/relation",
      describeRoute({
        summary: "Get blackboard relations",
        description: "Retrieve the directed relationships between blackboard facts for a session.",
        operationId: "session.blackboardRelations",
        responses: {
          200: {
            description: "Blackboard relations",
            content: {
              "application/json": {
                schema: resolver(Blackboard.RelationInfo.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        return c.json(Blackboard.getRelations(sessionID))
      },
    )
    .post(
      "/:sessionID/blackboard/relation",
      describeRoute({
        summary: "Create blackboard relation",
        description: "Create a directed relationship between two blackboard facts.",
        operationId: "session.createBlackboardRelation",
        responses: {
          200: {
            description: "Created relation",
            content: {
              "application/json": {
                schema: resolver(Blackboard.RelationInfo),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", Blackboard.RelationInfo.omit({ id: true, time: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const result = Blackboard.addRelation({ sessionID, data: body })
        return c.json(result)
      },
    )
    .patch(
      "/:sessionID/blackboard/relation/:relationID",
      describeRoute({
        summary: "Update blackboard relation",
        description: "Update the kind or confidence of a blackboard relation.",
        operationId: "session.updateBlackboardRelation",
        responses: {
          200: {
            description: "Updated relation",
            content: {
              "application/json": {
                schema: resolver(Blackboard.RelationInfo),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          relationID: z.string().meta({ description: "Relation ID" }),
        }),
      ),
      validator("json", Blackboard.RelationInfo.partial().pick({ kind: true, confidence: true })),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        const result = Blackboard.updateRelation({ id: params.relationID, data: body })
        return c.json(result)
      },
    )
    .delete(
      "/:sessionID/blackboard/relation/:relationID",
      describeRoute({
        summary: "Delete blackboard relation",
        description: "Delete a single blackboard relation.",
        operationId: "session.deleteBlackboardRelation",
        responses: {
          200: {
            description: "Deleted",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          relationID: z.string().meta({ description: "Relation ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        const ok = Blackboard.removeRelation({ id: params.relationID })
        return c.json(ok)
      },
    )
    .get(
      "/:sessionID/request",
      describeRoute({
        summary: "Get session requests",
        description: "Retrieve the list of normalized HTTP requests tracked for a specific session.",
        operationId: "session.request",
        responses: {
          200: {
            description: "Request list",
            content: {
              "application/json": {
                schema: resolver(Request.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const list = Request.get(sessionID)
        return c.json(list)
      },
    )
    .delete(
      "/:sessionID/request",
      describeRoute({
        summary: "Clear session requests",
        description: "Delete all captured HTTP requests for the specified session.",
        operationId: "session.requestClear",
        responses: {
          200: {
            description: "Number of removed requests",
            content: {
              "application/json": {
                schema: resolver(z.object({ removed: z.number() })),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const removed = Request.clear(sessionID)
        return c.json({ removed })
      },
    )
    .delete(
      "/:sessionID/request/:requestID",
      describeRoute({
        summary: "Delete a single request",
        description: "Delete a single captured HTTP request by ID.",
        operationId: "session.requestRemove",
        responses: {
          200: {
            description: "Whether the request was deleted",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
          requestID: z.string(),
        }),
      ),
      async (c) => {
        const ok = Request.remove(c.req.valid("param").requestID)
        return c.json(ok)
      },
    )
    .put(
      "/:sessionID/request/:requestID/pin",
      describeRoute({
        summary: "Pin or unpin a request",
        description: "Toggle the pinned state of a captured HTTP request.",
        operationId: "session.requestPin",
        responses: {
          200: {
            description: "Whether the operation succeeded",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
          requestID: z.string(),
        }),
      ),
      validator("json", z.object({ pinned: z.boolean() })),
      async (c) => {
        const ok = Request.pin(c.req.valid("param").requestID, c.req.valid("json").pinned)
        return c.json(ok)
      },
    )
    // Web Proxy Agent Context Endpoints
    .get(
      "/:sessionID/web/credentials",
      describeRoute({
        summary: "Get web credentials",
        description: "Retrieve the list of credentials for web security testing in this session.",
        operationId: "session.webCredentials",
        responses: {
          200: {
            description: "Credential list",
            content: {
              "application/json": {
                schema: resolver(WebCredential.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const list = WebCredential.get(sessionID)
        return c.json(list)
      },
    )
    .post(
      "/:sessionID/web/credentials",
      describeRoute({
        summary: "Add web credential",
        description: "Add a new credential for web security testing.",
        operationId: "session.addWebCredential",
        responses: {
          200: {
            description: "Created credential",
            content: {
              "application/json": {
                schema: resolver(WebCredential.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          label: z.string(),
          headers: z.record(z.string(), z.string()).optional(),
          container_id: z.string().optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const cred = WebCredential.add({
          sessionID,
          label: body.label,
          headers: body.headers,
          containerID: body.container_id,
        })
        return c.json(cred)
      },
    )
    .delete(
      "/:sessionID/web/credentials/:credentialID",
      describeRoute({
        summary: "Delete web credential",
        description: "Delete a credential from the session.",
        operationId: "session.deleteWebCredential",
        responses: {
          200: {
            description: "Successfully deleted",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          credentialID: z.string().meta({ description: "Credential ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        WebCredential.remove(params.credentialID)
        return c.json(true)
      },
    )
    .patch(
      "/:sessionID/web/credentials/:credentialID",
      describeRoute({
        summary: "Update web credential",
        description: "Update a credential's value, label, or role. Used for token refresh.",
        operationId: "session.updateWebCredential",
        responses: {
          200: {
            description: "Updated credential",
            content: {
              "application/json": {
                schema: resolver(WebCredential.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          credentialID: z.string().meta({ description: "Credential ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          headers: z.record(z.string(), z.string()).optional().meta({ description: "Auth headers" }),
          label: z.string().optional().meta({ description: "New label" }),
          container_id: z.string().optional().meta({ description: "Container ID" }),
          role_id: z.string().optional().meta({ description: "Role ID to link" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        try {
          const updated = WebCredential.update({
            id: params.credentialID,
            sessionID: params.sessionID,
            headers: body.headers,
            label: body.label,
            containerID: body.container_id,
            roleID: body.role_id,
          })
          if (!updated) {
            c.status(404)
            return c.json({ error: "Credential not found" })
          }
          return c.json(updated)
        } catch (err) {
          c.status(403)
          return c.json({ error: (err as Error).message })
        }
      },
    )
    .get(
      "/:sessionID/web/roles",
      describeRoute({
        summary: "Get web roles",
        description: "Retrieve discovered roles for web security testing.",
        operationId: "session.webRoles",
        responses: {
          200: {
            description: "Role list",
            content: {
              "application/json": {
                schema: resolver(WebRole.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const list = WebRole.get(c.req.valid("param").sessionID)
        return c.json(list)
      },
    )
    .get(
      "/:sessionID/web/objects",
      describeRoute({
        summary: "Get web objects",
        description: "Retrieve discovered data objects for web security testing.",
        operationId: "session.webObjects",
        responses: {
          200: {
            description: "Object list",
            content: {
              "application/json": {
                schema: resolver(WebObject.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const list = WebObject.get(c.req.valid("param").sessionID)
        return c.json(list)
      },
    )
    .get(
      "/:sessionID/web/functions",
      describeRoute({
        summary: "Get web functions",
        description: "Retrieve discovered endpoint functions for web security testing.",
        operationId: "session.webFunctions",
        responses: {
          200: {
            description: "Function list",
            content: {
              "application/json": {
                schema: resolver(WebFunction.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const list = WebFunction.get(c.req.valid("param").sessionID)
        return c.json(list)
      },
    )
    .get(
      "/:sessionID/web/sensitives",
      describeRoute({
        summary: "Get web sensitives",
        description: "Retrieve discovered sensitive information (tokens, keys, passwords, secrets, PII) for this session.",
        operationId: "session.webSensitives",
        responses: {
          200: {
            description: "Sensitive info list",
            content: {
              "application/json": {
                schema: resolver(WebSensitive.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const list = WebSensitive.get(c.req.valid("param").sessionID)
        return c.json(list)
      },
    )
    .delete(
      "/:sessionID/web/sensitives/:id",
      describeRoute({
        summary: "Delete web sensitive",
        operationId: "session.deleteWebSensitive",
        responses: { 200: { description: "Deleted" }, ...errors(400, 404) },
      }),
      validator("param", z.object({ sessionID: z.string(), id: z.string() })),
      async (c) => {
        WebSensitive.remove(c.req.valid("param").id)
        return c.json({ ok: true })
      },
    )
    .put(
      "/:sessionID/web/sensitives/:id/pin",
      describeRoute({
        summary: "Pin/unpin web sensitive",
        operationId: "session.pinWebSensitive",
        responses: { 200: { description: "Updated" }, ...errors(400, 404) },
      }),
      validator("param", z.object({ sessionID: z.string(), id: z.string() })),
      validator("json", z.object({ pinned: z.boolean() })),
      async (c) => {
        WebSensitive.pin(c.req.valid("param").id, c.req.valid("json").pinned)
        return c.json({ ok: true })
      },
    )
    .get(
      "/:sessionID/web/subdomains",
      describeRoute({
        summary: "Get web subdomains",
        description: "Retrieve discovered subdomains for this session.",
        operationId: "session.webSubdomains",
        responses: {
          200: {
            description: "Subdomain list",
            content: {
              "application/json": {
                schema: resolver(WebSubdomain.Info.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const list = WebSubdomain.get(c.req.valid("param").sessionID)
        return c.json(list)
      },
    )
    .delete(
      "/:sessionID/web/subdomains/:id",
      describeRoute({
        summary: "Delete web subdomain",
        operationId: "session.deleteWebSubdomain",
        responses: { 200: { description: "Deleted" }, ...errors(400, 404) },
      }),
      validator("param", z.object({ sessionID: z.string(), id: z.string() })),
      async (c) => {
        WebSubdomain.remove(c.req.valid("param").id)
        return c.json({ ok: true })
      },
    )
    .put(
      "/:sessionID/web/subdomains/:id/pin",
      describeRoute({
        summary: "Pin/unpin web subdomain",
        operationId: "session.pinWebSubdomain",
        responses: { 200: { description: "Updated" }, ...errors(400, 404) },
      }),
      validator("param", z.object({ sessionID: z.string(), id: z.string() })),
      validator("json", z.object({ pinned: z.boolean() })),
      async (c) => {
        WebSubdomain.pin(c.req.valid("param").id, c.req.valid("json").pinned)
        return c.json({ ok: true })
      },
    )
    .get(
      "/:sessionID/web/retest-queue",
      describeRoute({
        summary: "Get web retest queue",
        description: "Retrieve pending retests triggered by new discoveries.",
        operationId: "session.webRetestQueue",
        responses: {
          200: {
            description: "Retest queue",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    pending: z.array(WebRetest.Info),
                    counts: z.object({
                      pending: z.number(),
                      processing: z.number(),
                      completed: z.number(),
                    }),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ sessionID: z.string() })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const pending = WebRetest.getPending(sessionID)
        const counts = WebRetest.count(sessionID)
        return c.json({ pending, counts })
      },
    )
    .post(
      "/",
      describeRoute({
        summary: "Create session",
        description: "Create a new HiveHack session for interacting with AI assistants and managing conversations.",
        operationId: "session.create",
        responses: {
          ...errors(400),
          200: {
            description: "Successfully created session",
            content: {
              "application/json": {
                schema: resolver(Session.Info),
              },
            },
          },
        },
      }),
      validator("json", Session.create.schema.optional()),
      async (c) => {
        const body = c.req.valid("json") ?? {}
        const session = await Session.create(body)
        return c.json(session)
      },
    )
    .post(
      "/ingest",
      describeRoute({
        summary: "Ingest message",
        description:
          "Send a message as if from user input (e.g. from another port or service). Creates a new session if sessionID is missing or invalid. AI response streams into the same session and appears in TUI chat.",
        operationId: "session.ingest",
        responses: {
          202: {
            description: "Message accepted",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    sessionID: z
                      .string()
                      .meta({ description: "Session id (new or existing); use for follow-up ingest requests" }),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "json",
        z.object({
          text: z.string().min(1).meta({ description: "Message text (treated as user input)" }),
          sessionID: z
            .string()
            .optional()
            .meta({ description: "Existing session id; omit or leave invalid to create a new session" }),
          agent: z.string().optional().meta({ description: "Agent to use (default if omitted)" }),
          model: z
            .object({
              providerID: z.string(),
              modelID: z.string(),
            })
            .optional()
            .meta({ description: "Model to use (optional)" }),
          credential_id: z.string().optional().meta({ description: "Existing credential ID to use for this request" }),
          credential: z
            .object({
              label: z.string(),
              headers: z.record(z.string(), z.string()).optional(),
              container_id: z.string().optional(),
            })
            .optional()
            .meta({ description: "New credential to register with this request" }),
          response: z
            .object({
              status: z.number().meta({ description: "HTTP status code" }),
              headers: z.record(z.string(), z.string()).meta({ description: "Response headers" }),
              body: z.string().meta({ description: "Response body" }),
            })
            .optional()
            .meta({ description: "HTTP response data" }),
        }),
      ),
      async (c) => {
        const body = c.req.valid("json")
        let sessionID = body.sessionID
        if (sessionID) {
          try {
            await Session.get(sessionID)
          } catch {
            sessionID = undefined
          }
        }
        if (!sessionID) {
          const session = await Session.create({})
          sessionID = session.id
        }

        // Handle credential registration
        let credentialID = body.credential_id
        if (body.credential && !credentialID) {
          const cred = WebCredential.add({
            sessionID,
            label: body.credential.label,
            headers: body.credential.headers,
            containerID: body.credential.container_id,
          })
          credentialID = cred.id
          log.info("credential registered", { sessionID, credentialID, label: body.credential.label })
        }

        const parsed = Request.parseRawRequest(body.text)
        if (parsed) {
          const dedupeEnabled = await ProxySettings.isDedupeEnabled()

          // Fast deterministic raw-path pre-check (no LLM call)
          if (dedupeEnabled && Request.existsByRawPath(sessionID, parsed.method, parsed.path)) {
            log.info("duplicate request skipped (raw path)", { sessionID, method: parsed.method, path: parsed.path })
            c.status(202)
            return c.json({ sessionID, skipped: true })
          }

          const model = body.model ?? (await SessionPrompt.lastModel(sessionID))
          const normalizedPath = await Request.normalize({
            path: parsed.path,
            providerID: model.providerID,
            modelID: model.modelID,
          })

          // Interface-level dedupe: same method + normalized_path, ignoring
          // body/query differences (timestamps, ids, etc.)
          if (dedupeEnabled) {
            const isDuplicate = Request.exists({
              sessionID,
              method: parsed.method,
              normalizedPath,
            })
            if (isDuplicate) {
              log.info("duplicate request skipped", { sessionID, method: parsed.method, path: normalizedPath })
              c.status(202)
              return c.json({ sessionID, skipped: true })
            }
          }

          const truncatedRawRequest = truncateRawRequest(body.text)

          const req = Request.add({
            sessionID,
            method: parsed.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS",
            normalizedPath,
            credentialID,
            rawRequest: truncatedRawRequest,
            bodyHash: Request.hash(parsed.body),
            queryHash: Request.hashQueryKeys(parsed.query),
            response: body.response,
          })

          // Build prompt with credential context and response
          const promptText = buildPromptWithCredentialContext(truncatedRawRequest, credentialID, req.processed_response)

          ingestEnqueue(
            sessionID,
            { id: req.id, label: `${parsed.method} ${normalizedPath}`, queuedAt: Date.now() },
            async () => {
              Request.updateStatus({ id: req.id, status: "processing" })
              try {
                await SessionPrompt.prompt({
                  sessionID,
                  agent: body.agent ?? "proxy-agent",
                  model,
                  parts: [{ type: "text", text: promptText, synthetic: true }],
                })
              } finally {
                Request.updateStatus({ id: req.id, status: "processed" })
              }
            },
          )
        } else {
          // Non-HTTP request (plain text message)
          const promptText = buildPromptWithCredentialContext(body.text, credentialID)
          const model = body.model ?? (await SessionPrompt.lastModel(sessionID))
          ingestEnqueue(
            sessionID,
            { id: crypto.randomUUID(), label: "消息", queuedAt: Date.now() },
            () =>
              SessionPrompt.prompt({
                sessionID,
                agent: body.agent ?? "proxy-agent",
                model,
                parts: [{ type: "text", text: promptText, synthetic: true }],
              }),
          )
        }
        c.status(202)
        return c.json({ sessionID })
      },
    )
    .delete(
      "/:sessionID",
      describeRoute({
        summary: "Delete session",
        description: "Delete a session and permanently remove all associated data, including messages and history.",
        operationId: "session.delete",
        responses: {
          200: {
            description: "Successfully deleted session",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.remove.schema,
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        await Session.remove(sessionID)
        return c.json(true)
      },
    )
    .patch(
      "/:sessionID",
      describeRoute({
        summary: "Update session",
        description: "Update properties of an existing session, such as title or other metadata.",
        operationId: "session.update",
        responses: {
          200: {
            description: "Successfully updated session",
            content: {
              "application/json": {
                schema: resolver(Session.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      validator(
        "json",
        z.object({
          title: z.string().optional(),
          continuous: z.boolean().optional(),
          continuousCount: z.number().int().min(0).optional().nullable(),
          workflowID: z.string().optional().nullable(),
          time: z
            .object({
              archived: z.number().optional(),
            })
            .optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const updates = c.req.valid("json")

        let session = await Session.get(sessionID)
        if (updates.title !== undefined) {
          session = await Session.setTitle({ sessionID, title: updates.title })
        }
        if (updates.continuous !== undefined) {
          session = await Session.setContinuous({
            sessionID,
            continuous: updates.continuous,
            continuousCount: updates.continuousCount,
          })
        }
        if (updates.workflowID !== undefined) {
          session = await Session.setWorkflowID({ sessionID, workflowID: updates.workflowID })
        }
        if (updates.time?.archived !== undefined) {
          session = await Session.setArchived({ sessionID, time: updates.time.archived })
        }

        return c.json(session)
      },
    )
    .post(
      "/:sessionID/init",
      describeRoute({
        summary: "Initialize session",
        description:
          "Analyze the current application and create an AGENTS.md file with project-specific agent configurations.",
        operationId: "session.init",
        responses: {
          200: {
            description: "200",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", Session.initialize.schema.omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        await Session.initialize({ ...body, sessionID })
        return c.json(true)
      },
    )
    .post(
      "/:sessionID/fork",
      describeRoute({
        summary: "Fork session",
        description: "Create a new session by forking an existing session at a specific message point.",
        operationId: "session.fork",
        responses: {
          200: {
            description: "200",
            content: {
              "application/json": {
                schema: resolver(Session.Info),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: Session.fork.schema.shape.sessionID,
        }),
      ),
      validator("json", Session.fork.schema.omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const result = await Session.fork({ ...body, sessionID })
        return c.json(result)
      },
    )
    .post(
      "/:sessionID/abort",
      describeRoute({
        summary: "Abort session",
        description: "Abort an active session and stop any ongoing AI processing or command execution.",
        operationId: "session.abort",
        responses: {
          200: {
            description: "Aborted session",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        SessionPrompt.cancel(sessionID)
        ingestState.delete(sessionID)
        return c.json(true)
      },
    )
    .get(
      "/:sessionID/diff",
      describeRoute({
        summary: "Get message diff",
        description: "Get the file changes (diff) that resulted from a specific user message in the session.",
        operationId: "session.diff",
        responses: {
          200: {
            description: "Successfully retrieved diff",
            content: {
              "application/json": {
                schema: resolver(Snapshot.FileDiff.array()),
              },
            },
          },
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: SessionSummary.diff.schema.shape.sessionID,
        }),
      ),
      validator(
        "query",
        z.object({
          messageID: SessionSummary.diff.schema.shape.messageID,
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const params = c.req.valid("param")
        const result = await SessionSummary.diff({
          sessionID: params.sessionID,
          messageID: query.messageID,
        })
        return c.json(result)
      },
    )
    .post(
      "/:sessionID/summarize",
      describeRoute({
        summary: "Summarize session",
        description: "Generate a concise summary of the session using AI compaction to preserve key information.",
        operationId: "session.summarize",
        responses: {
          200: {
            description: "Summarized session",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          providerID: z.string(),
          modelID: z.string(),
          auto: z.boolean().optional().default(false),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const session = await Session.get(sessionID)
        await SessionRevert.cleanup(session)
        const msgs = await Session.messages({ sessionID })
        let currentAgent = await Agent.defaultAgent()
        for (let i = msgs.length - 1; i >= 0; i--) {
          const info = msgs[i].info
          if (info.role === "user") {
            currentAgent = info.agent || (await Agent.defaultAgent())
            break
          }
        }
        await SessionCompaction.create({
          sessionID,
          agent: currentAgent,
          model: {
            providerID: body.providerID,
            modelID: body.modelID,
          },
          auto: body.auto,
        })
        await SessionPrompt.loop({ sessionID })
        return c.json(true)
      },
    )
    .get(
      "/:sessionID/message",
      describeRoute({
        summary: "Get session messages",
        description: "Retrieve all messages in a session, including user prompts and AI responses.",
        operationId: "session.messages",
        responses: {
          200: {
            description: "List of messages",
            content: {
              "application/json": {
                schema: resolver(MessageV2.WithParts.array()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "query",
        z.object({
          limit: z.coerce.number().optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const messages = await Session.messages({
          sessionID: c.req.valid("param").sessionID,
          limit: query.limit,
        })
        return c.json(messages)
      },
    )
    .get(
      "/:sessionID/message/:messageID",
      describeRoute({
        summary: "Get message",
        description: "Retrieve a specific message from a session by its message ID.",
        operationId: "session.message",
        responses: {
          200: {
            description: "Message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Info,
                    parts: MessageV2.Part.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        const message = await MessageV2.get({
          sessionID: params.sessionID,
          messageID: params.messageID,
        })
        return c.json(message)
      },
    )
    .delete(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Delete a part from a message",
        operationId: "part.delete",
        responses: {
          200: {
            description: "Successfully deleted part",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
          partID: z.string().meta({ description: "Part ID" }),
        }),
      ),
      async (c) => {
        const params = c.req.valid("param")
        await Session.removePart({
          sessionID: params.sessionID,
          messageID: params.messageID,
          partID: params.partID,
        })
        return c.json(true)
      },
    )
    .patch(
      "/:sessionID/message/:messageID/part/:partID",
      describeRoute({
        description: "Update a part in a message",
        operationId: "part.update",
        responses: {
          200: {
            description: "Successfully updated part",
            content: {
              "application/json": {
                schema: resolver(MessageV2.Part),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
          messageID: z.string().meta({ description: "Message ID" }),
          partID: z.string().meta({ description: "Part ID" }),
        }),
      ),
      validator("json", MessageV2.Part),
      async (c) => {
        const params = c.req.valid("param")
        const body = c.req.valid("json")
        if (body.id !== params.partID || body.messageID !== params.messageID || body.sessionID !== params.sessionID) {
          throw new Error(
            `Part mismatch: body.id='${body.id}' vs partID='${params.partID}', body.messageID='${body.messageID}' vs messageID='${params.messageID}', body.sessionID='${body.sessionID}' vs sessionID='${params.sessionID}'`,
          )
        }
        const part = await Session.updatePart(body)
        return c.json(part)
      },
    )
    .post(
      "/:sessionID/message",
      describeRoute({
        summary: "Send message",
        description: "Create and send a new message to a session, streaming the AI response.",
        operationId: "session.prompt",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Assistant,
                    parts: MessageV2.Part.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", SessionPrompt.PromptInput.omit({ sessionID: true })),
      async (c) => {
        c.status(200)
        c.header("Content-Type", "application/json")
        return stream(c, async (stream) => {
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json")
          const msg = await SessionPrompt.prompt({ ...body, sessionID })
          stream.write(JSON.stringify(msg))
        })
      },
    )
    .post(
      "/:sessionID/prompt_async",
      describeRoute({
        summary: "Send async message",
        description:
          "Create and send a new message to a session asynchronously, starting the session if needed and returning immediately.",
        operationId: "session.prompt_async",
        responses: {
          204: {
            description: "Prompt accepted",
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", SessionPrompt.PromptInput.omit({ sessionID: true })),
      async (c) => {
        c.status(204)
        c.header("Content-Type", "application/json")
        return stream(c, async () => {
          const sessionID = c.req.valid("param").sessionID
          const body = c.req.valid("json")
          SessionPrompt.prompt({ ...body, sessionID }).catch((err) => {
            log.error("prompt_async failed", { sessionID, error: err })
            Bus.publish(Session.Event.Error, {
              sessionID,
              error: new NamedError.Unknown({
                message: err instanceof Error ? err.message : String(err),
              }).toObject(),
            })
          })
        })
      },
    )
    .post(
      "/:sessionID/command",
      describeRoute({
        summary: "Send command",
        description: "Send a new command to a session for execution by the AI assistant.",
        operationId: "session.command",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    info: MessageV2.Assistant,
                    parts: MessageV2.Part.array(),
                  }),
                ),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", SessionPrompt.CommandInput.omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const msg = await SessionPrompt.command({ ...body, sessionID })
        return c.json(msg)
      },
    )
    .post(
      "/:sessionID/shell",
      describeRoute({
        summary: "Run shell command",
        description: "Execute a shell command within the session context and return the AI's response.",
        operationId: "session.shell",
        responses: {
          200: {
            description: "Created message",
            content: {
              "application/json": {
                schema: resolver(MessageV2.Assistant),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator("json", SessionPrompt.ShellInput.omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const msg = await SessionPrompt.shell({ ...body, sessionID })
        return c.json(msg)
      },
    )
    .post(
      "/:sessionID/revert",
      describeRoute({
        summary: "Revert message",
        description: "Revert a specific message in a session, undoing its effects and restoring the previous state.",
        operationId: "session.revert",
        responses: {
          200: {
            description: "Updated session",
            content: {
              "application/json": {
                schema: resolver(Session.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      validator("json", SessionRevert.RevertInput.omit({ sessionID: true })),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        log.info("revert", c.req.valid("json"))
        const session = await SessionRevert.revert({
          sessionID,
          ...c.req.valid("json"),
        })
        return c.json(session)
      },
    )
    .post(
      "/:sessionID/unrevert",
      describeRoute({
        summary: "Restore reverted messages",
        description: "Restore all previously reverted messages in a session.",
        operationId: "session.unrevert",
        responses: {
          200: {
            description: "Updated session",
            content: {
              "application/json": {
                schema: resolver(Session.Info),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const session = await SessionRevert.unrevert({ sessionID })
        return c.json(session)
      },
    )
    .post(
      "/:sessionID/permissions/:permissionID",
      describeRoute({
        summary: "Respond to permission",
        deprecated: true,
        description: "Approve or deny a permission request from the AI assistant.",
        operationId: "permission.respond",
        responses: {
          200: {
            description: "Permission processed successfully",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string(),
          permissionID: z.string(),
        }),
      ),
      validator("json", z.object({ response: PermissionNext.Reply })),
      async (c) => {
        const params = c.req.valid("param")
        PermissionNext.reply({
          requestID: params.permissionID,
          reply: c.req.valid("json").response,
        })
        return c.json(true)
      },
    )
    .post(
      "/:sessionID/prompt-optimize",
      describeRoute({
        summary: "Optimize prompt",
        description: "Rewrite and improve the current user prompt using the session model without creating session messages.",
        operationId: "session.promptOptimize",
        responses: {
          200: {
            description: "Optimized prompt",
            content: {
              "application/json": {
                schema: resolver(z.object({ text: z.string() })),
              },
            },
          },
          ...errors(400, 404),
        },
      }),
      validator(
        "param",
        z.object({
          sessionID: z.string().meta({ description: "Session ID" }),
        }),
      ),
      validator(
        "json",
        z.object({
          text: z.string(),
          model: z
            .object({
              providerID: z.string(),
              modelID: z.string(),
            })
            .optional(),
        }),
      ),
      async (c) => {
        const sessionID = c.req.valid("param").sessionID
        const body = c.req.valid("json")
        const modelRef = body.model ?? (await SessionPrompt.lastModel(sessionID))
        if (!modelRef) return c.json({ message: "No model configured for this session" }, 400)
        const model = await Provider.getModel(modelRef.providerID, modelRef.modelID).catch(() => undefined)
        if (!model) return c.json({ message: "Model not found" }, 400)
        const language = await Provider.getLanguage(model)
        const result = await generateText({
          model: language,
          system:
            "You are a prompt optimization assistant. Rewrite the user's prompt to be clearer, more specific, and more effective for a security testing AI assistant. Preserve the original language and intent. Respond with ONLY the optimized prompt, no explanation.",
          prompt: body.text,
          maxOutputTokens: 2048,
        })
        return c.json({ text: result.text })
      },
    ),
)
