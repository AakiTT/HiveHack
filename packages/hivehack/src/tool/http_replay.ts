import z from "zod"
import { Tool } from "./tool"
import DESCRIPTION from "./http_replay.txt"
import { Request } from "../session/request"
import { HttpMessage, Apply, Send, BackendFetch, BackendSocket, Governor } from "@hivehack-io/vortex/send"
import { buildRequest } from "@hivehack-io/vortex/replay"
import { reflects } from "@hivehack-io/vortex/canary"

// HiveHack 2.0's Vortex send engine, wired into HiveHack's tool surface.
// The engine itself is a workspace package (@hivehack-io/vortex); this file is only
// the host adapter: scope guard, session-scoped governors, evidence formatting.

const Codec = z.enum([
  "url",
  "url-all",
  "url-double",
  "base64",
  "base64url",
  "hex",
  "html-dec",
  "html-hex",
  "unicode",
  "upper",
  "lower",
])

const Op = z.enum([
  "set-query",
  "add-query",
  "remove-query",
  "set-header",
  "add-header",
  "remove-header",
  "set-body",
  "set-method",
  "set-target",
  "body-merge",
  "body-set-field",
  "body-remove-field",
  "set-cookie",
  "remove-cookie",
  "set-path-param",
])

const Mutation = z.object({
  op: Op.describe("Field-level mutation to apply"),
  name: z.string().optional().describe("Param/header/cookie name, or JSON dot-path for body-set-field"),
  value: z.string().optional().describe("New value (encoded by the encode pipeline before being written)"),
  encode: z
    .array(Codec)
    .optional()
    .describe('Ordered codecs applied to value, e.g. ["url","url"] for double-encoding'),
})

interface Governance {
  budget: Governor.GlobalBudget
  breaker: Governor.CircuitBreaker
  limiter: Governor.AimdLimiter
  bucket: Governor.TokenBucket
}

const states = new Map<string, Governance>()

function governance(sessionID: string): Governance {
  const existing = states.get(sessionID)
  if (existing) return existing
  const created: Governance = {
    budget: new Governor.GlobalBudget(),
    breaker: new Governor.CircuitBreaker(),
    limiter: new Governor.AimdLimiter(),
    bucket: new Governor.TokenBucket(Governor.DEFAULTS.rateLimitStartRps, Governor.DEFAULTS.rateLimitStartRps, Date.now()),
  }
  states.set(sessionID, created)
  return created
}

/** Hosts already observed in this session's captured traffic. */
function capturedHosts(sessionID: string): Set<string> {
  const hosts = new Set<string>()
  for (const r of Request.get(sessionID)) {
    const host = r.raw_request && /^Host:\s*([^\r\n]+)/im.exec(r.raw_request)?.[1]
    if (host) hosts.add(host.trim().toLowerCase())
    try {
      const parsed = new URL(r.normalized_path, "http://placeholder.invalid").hostname.toLowerCase()
      if (parsed !== "placeholder.invalid") hosts.add(parsed)
    } catch {}
  }
  return hosts
}

async function pace(bucket: Governor.TokenBucket): Promise<boolean> {
  for (let i = 0; i < 40; i++) {
    if (bucket.take(Date.now())) return true
    await Bun.sleep(50)
  }
  return false
}

const dec = new TextDecoder("latin1")

function render(result: Send.Result, req: HttpMessage.Request, origin: string, scope: string, canary?: string) {
  const res = result.response
  const body = res ? dec.decode(res.body) : ""
  const headers = res ? res.headers.map((h) => `${h.name}: ${h.value}`).join("\n") : ""
  const lines = [
    `scope: ${scope}`,
    `status: ${res ? `${res.status} ${res.reason}` : "no response"}`,
    res ? `headers:\n${headers}` : `error: ${result.error?.kind ?? "unknown"} ${result.error?.message ?? ""}`,
    `timing: ${result.timing.totalMs}ms`,
    `attempts: ${result.attempts}${result.skipped ? ` (skipped: ${result.skipped})` : ""}`,
    `body (latin1, capped ${Governor.DEFAULTS.responseBodyCapBytes} bytes):\n${body.slice(0, 4096)}`,
  ]
  if (canary) {
    const encoded = body.includes(canary.replace(/[<>"']/g, (c) => `&#${c.charCodeAt(0)};`))
    lines.push(`canary: ${reflects(body, canary) ? "reflected raw" : encoded ? "reflected html-encoded" : "absent"}`)
  }
  lines.push(`curl: ${Apply.toCurl(req, origin)}`)
  lines.push(
    `governance: budget=${Governor.DEFAULTS.globalRequestBudget}/session, rps=${Governor.DEFAULTS.rateLimitStartRps}, breaker=${Governor.DEFAULTS.circuitBreakerThreshold} failures/${Governor.DEFAULTS.circuitBreakerCooldownMs}ms`,
  )
  return lines.join("\n")
}

const Parameters = z.object({
  url: z.string().describe("Absolute http(s) URL — resolves origin/host/port/TLS"),
  method: z.string().optional().describe("HTTP method for structured mode (default GET)"),
  headers: z.record(z.string(), z.string()).optional().describe("Extra request headers for structured mode"),
  body: z.string().optional().describe("Request body for structured mode"),
  raw_request: z
    .string()
    .optional()
    .describe("Exact raw HTTP request bytes. When set, uses the byte-exact TCP/TLS backend; url resolves the peer"),
  mutations: z.array(Mutation).optional().describe("Ordered field-level mutations applied before sending"),
  canary_token: z.string().optional().describe("Token injected via a mutation — reports raw/html-encoded/absent reflection"),
  follow_redirects: z.boolean().optional().describe("Follow 3xx (default false, for pentest visibility)"),
  insecure_tls: z.boolean().optional().describe("Accept invalid/self-signed certs (default true)"),
  timeout_ms: z.number().int().positive().optional().describe("Per-send timeout; raise above intended SLEEP for time-based tests"),
})

interface ReplayMeta {
  replay?: {
    status?: number
    attempts: number
    skipped?: "budget" | "circuit"
    timing_ms: number
    scope: string
  }
}

export const HttpReplayTool = Tool.define<typeof Parameters, ReplayMeta>("http_replay", {
  description: DESCRIPTION,
  parameters: Parameters,
  async execute(params, ctx) {
    let url: URL
    try {
      url = new URL(params.url)
    } catch {
      return { title: "http_replay — invalid url", output: `Invalid URL: ${params.url}`, metadata: {} }
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      return { title: "http_replay — invalid scheme", output: "Only http:// and https:// are supported.", metadata: {} }
    }

    const hosts = capturedHosts(ctx.sessionID)
    const scope = hosts.size === 0 ? "unbounded (no captured traffic in this session)" : "captured-host"
    if (hosts.size > 0 && !hosts.has(url.hostname.toLowerCase())) {
      return {
        title: "http_replay — refused (out of scope)",
        output: `Refusing host "${url.hostname}": not among this session's captured hosts (${[...hosts].join(", ")}). Capture traffic first.`,
        metadata: {},
      }
    }

    await ctx.ask({
      permission: "http_replay",
      patterns: [url.host],
      always: ["*"],
      metadata: {},
    })

    const rawBytes = params.raw_request ? new TextEncoder().encode(params.raw_request) : undefined
    const built = params.raw_request
      ? { req: HttpMessage.parse(params.raw_request), origin: url.origin }
      : buildRequest({
          url: params.url,
          method: params.method,
          headers: params.headers,
          body: params.body,
        })

    const ops: Apply.Mutation[] = (params.mutations ?? []).map((m) => ({
      op: m.op,
      name: m.name,
      value: m.value,
      encode: m.encode,
    }))
    const req = ops.length ? Apply.mutations(built.req, ops) : built.req

    const gov = governance(ctx.sessionID)
    if (!(await pace(gov.bucket))) {
      return {
        title: "http_replay — rate limited",
        output: `Local token bucket exhausted (${Governor.DEFAULTS.rateLimitStartRps} rps). Retry shortly.`,
        metadata: {},
      }
    }

    const insecure = params.insecure_tls !== false
    const result = params.raw_request
      ? await Send.governed(
          () =>
            // With no mutations, send the caller's bytes verbatim (byte-exact).
            // Mutations necessarily rebuild the message from the parsed model.
            BackendSocket.send(ops.length === 0 && rawBytes ? rawBytes : HttpMessage.serialize(req), {
              host: url.hostname,
              port: Number(url.port) || (url.protocol === "https:" ? 443 : 80),
              tls: url.protocol === "https:",
              rejectUnauthorized: !insecure,
              totalTimeoutMs: params.timeout_ms,
              signal: ctx.abort,
            }),
          req.method,
          { budget: gov.budget, breaker: gov.breaker, limiter: gov.limiter },
        )
      : await Send.governed(
          () =>
            BackendFetch.send(req, {
              origin: built.origin,
              rejectUnauthorized: !insecure,
              followRedirects: params.follow_redirects ?? false,
              totalTimeoutMs: params.timeout_ms,
              signal: ctx.abort,
            }),
          req.method,
          { budget: gov.budget, breaker: gov.breaker, limiter: gov.limiter },
        )

    return {
      title: `http_replay ${result.response?.status ?? result.error?.kind ?? "skipped"} — ${url.host}`,
      output: render(result, req, built.origin, scope, params.canary_token),
      metadata: {
        replay: {
          status: result.response?.status,
          attempts: result.attempts,
          skipped: result.skipped,
          timing_ms: result.timing.totalMs,
          scope,
        },
      },
    }
  },
})
