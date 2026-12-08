// Shared ingest pipeline used by both:
//  - HTTP route POST /session/:id/ingest (browser-extension channel)
//  - The local MITM HTTP proxy (proxy/server.ts)
//
// Responsibilities:
//   - Resolve / create a session
//   - Register / reuse a WebCredential per (session, host) by default
//   - De-duplicate requests using method + normalized_path + body/query hash
//   - Truncate raw request to keep prompt size bounded
//   - Enqueue a SessionPrompt invocation against the proxy-agent

import { Session } from "../session"
import { SessionPrompt } from "../session/prompt"
import { Request } from "../session/request"
import { WebCredential, COMMON_AUTH_HEADERS } from "../session/web/web-credential"
import { Log } from "../util/log"
import { ProxySettings } from "./settings"
import { extractSensitives, extractSubdomains } from "./extractor"

const log = Log.create({ service: "proxy.ingest" })

const MAX_REQUEST_HEADERS = 20
const MAX_REQUEST_BODY = 8 * 1024

const queue = new Map<string, Promise<void>>()

// In-flight interface-level dedupe set. Key: `${sessionID}|${method}|${path}`.
// Prevents the race where two concurrent requests for the same endpoint both
// pass the DB check because neither has been inserted yet (e.g. while both are
// awaiting `Request.normalize`, which can take seconds).
const inflight = new Set<string>()

function enqueue(sessionID: string, task: () => Promise<unknown>) {
  const prev = queue.get(sessionID) ?? Promise.resolve()
  const next = prev.then(task).then(
    () => {},
    (err) => log.error("ingest prompt failed", { sessionID, error: String(err) }),
  )
  queue.set(sessionID, next)
  next.then(() => {
    if (queue.get(sessionID) === next) queue.delete(sessionID)
  })
}

function truncateRaw(raw: string) {
  const lines = raw.split("\n")
  if (!lines.length) return raw
  const out: string[] = [lines[0]]
  let blank = -1
  for (let i = 1; i < lines.length; i++)
    if (lines[i].trim() === "") {
      blank = i
      break
    }
  const headers = blank === -1 ? lines.slice(1) : lines.slice(1, blank)
  const kept = headers.slice(0, MAX_REQUEST_HEADERS)
  out.push(...kept)
  if (headers.length > kept.length) out.push(`[... ${headers.length - kept.length} more headers truncated ...]`)
  if (blank !== -1) {
    out.push("")
    const body = lines.slice(blank + 1).join("\n")
    const size = Buffer.byteLength(body, "utf-8")
    if (size > MAX_REQUEST_BODY) {
      out.push(body.slice(0, MAX_REQUEST_BODY))
      out.push(`\n[... body truncated: showing first ${MAX_REQUEST_BODY} of ${size} bytes ...]`)
    } else out.push(body)
  }
  return out.join("\n")
}

function buildPrompt(raw: string, credentialID?: string, processed?: string, instruction?: string) {
  const lines: string[] = ["## Credential Context"]
  if (!credentialID) lines.push("UNAUTHENTICATED (no credential captured for this request)")
  else {
    const cred = WebCredential.getById(credentialID)
    if (!cred) lines.push(`- credential_id: ${credentialID} (NOT FOUND)`)
    else {
      lines.push(`- credential_id: ${cred.id}`, `- label: ${cred.label}`)
      if (cred.container_id) lines.push(`- container_id: ${cred.container_id}`)
      if (Object.keys(cred.headers).length) {
        lines.push("- headers:")
        for (const [k, v] of Object.entries(cred.headers)) {
          const display = v.length > 80 ? v.slice(0, 80) + "..." : v
          lines.push(`  - ${k}: ${display}`)
        }
      }
      if (cred.role_id) lines.push(`- role_id: ${cred.role_id}`)
    }
  }
  lines.push("", "## Raw HTTP Request", "```", raw, "```")
  if (processed) lines.push("", "## Response", "```", processed, "```")
  if (instruction) lines.push("", "## Instruction / 用户指令", instruction)
  return lines.join("\n")
}

export function pickAuthHeaders(headers: Record<string, string>) {
  const out: Record<string, string> = {}
  for (const [k, v] of Object.entries(headers)) {
    if (COMMON_AUTH_HEADERS.includes(k.toLowerCase())) out[k] = v
  }
  return out
}

/**
 * Reconstruct an HTTP/1.1 raw request line + headers + body from a persisted
 * `proxy_traffic` row. Used by the offline batch-replay endpoint so a row
 * captured earlier can be fed to the agent verbatim.
 */
export function buildRawFromRow(row: {
  scheme: string
  method: string
  host: string
  port: number
  path: string
  query: string | null
  request_headers: Record<string, string>
  request_body: string | null
}): string {
  const defaultPort = row.scheme === "https" ? 443 : 80
  const hostPart = row.port === defaultPort ? row.host : `${row.host}:${row.port}`
  const fullUrl = `${row.scheme}://${hostPart}${row.path}${row.query ? "?" + row.query : ""}`
  const lines = [`${row.method} ${fullUrl} HTTP/1.1`]
  for (const [k, v] of Object.entries(row.request_headers)) lines.push(`${k}: ${v}`)
  lines.push("", row.request_body ?? "")
  return lines.join("\r\n")
}

export namespace Ingest {
  export type Input = {
    sessionID?: string
    rawRequest: string
    response?: { status: number; headers: Record<string, string>; body: string }
    /** When omitted, ingest auto-creates/reuses a credential keyed by (sessionID, host). */
    credentialID?: string
    credential?: { label: string; headers?: Record<string, string>; containerID?: string }
    /** Host derived from CONNECT or Host header (used for auto-credential bucketing). */
    host?: string
    /** Auth headers extracted from the live request, used to seed/refresh auto credential. */
    authHeaders?: Record<string, string>
    agent?: string
    model?: { providerID: string; modelID: string }
    instruction?: string
  }

  /**
   * Ingest a raw HTTP request (and optional response) into the proxy-agent pipeline.
   * Returns the resolved session id (creating a session if none was provided/valid).
   */
  export async function submit(input: Input): Promise<{ sessionID: string; skipped: boolean }> {
    let sessionID = input.sessionID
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

    // Resolve credential
    let credentialID = input.credentialID
    if (!credentialID && input.credential) {
      const cred = WebCredential.add({
        sessionID,
        label: input.credential.label,
        headers: input.credential.headers,
        containerID: input.credential.containerID,
      })
      credentialID = cred.id
    }
    // Auto credential: per (session, host) bucket so different hosts get distinct creds
    if (!credentialID && input.host) {
      const label = `auto:${input.host}`
      const list = WebCredential.get(sessionID)
      const existing = list.find((c) => c.label === label)
      const auth = input.authHeaders ?? {}
      if (existing) {
        if (Object.keys(auth).length) {
          WebCredential.update({ id: existing.id, sessionID, headers: { ...existing.headers, ...auth } })
        }
        credentialID = existing.id
      } else if (Object.keys(auth).length) {
        const cred = WebCredential.add({ sessionID, label, headers: auth })
        credentialID = cred.id
      }
    }

    const parsed = Request.parseRawRequest(input.rawRequest)
    if (!parsed) {
      // Non-HTTP text: just prompt the agent
      const promptText = buildPrompt(input.rawRequest, credentialID, undefined, input.instruction)
      const model = input.model ?? (await SessionPrompt.lastModel(sessionID))
      enqueue(sessionID, () =>
        SessionPrompt.prompt({
          sessionID: sessionID!,
          agent: input.agent ?? "proxy-agent",
          model,
          parts: [{ type: "text", text: promptText, synthetic: true }],
        }),
      )
      return { sessionID, skipped: false }
    }

    const dedupeEnabled = await ProxySettings.isDedupeEnabled()

    // Interface-level in-flight guard (prevents the race during async normalize)
    const rawKey = `${sessionID}|${parsed.method}|${parsed.path}`
    if (dedupeEnabled && inflight.has(rawKey)) {
      log.info("duplicate request skipped (in-flight)", { sessionID, method: parsed.method, path: parsed.path })
      return { sessionID, skipped: true }
    }
    if (dedupeEnabled) inflight.add(rawKey)

    // Fast deterministic pre-check: if an existing request already stores the
    // raw path as its normalized_path, skip immediately without calling the LLM.
    // This handles the common case (static paths like /einvoiceApi) that the LLM
    // would not change, and eliminates the risk of non-deterministic normalize.
    if (dedupeEnabled && Request.existsByRawPath(sessionID, parsed.method, parsed.path)) {
      inflight.delete(rawKey)
      log.info("duplicate request skipped (raw path)", { sessionID, method: parsed.method, path: parsed.path })
      return { sessionID, skipped: true }
    }

    const model = input.model ?? (await SessionPrompt.lastModel(sessionID))
    const normalizedPath = await Request.normalize({
      path: parsed.path,
      providerID: model.providerID,
      modelID: model.modelID,
    })

    if (dedupeEnabled) {
      // Interface-level dedupe: same method + normalized_path within session,
      // regardless of body/query hash differences (timestamps, ids, etc.)
      const isDup = Request.exists({
        sessionID,
        method: parsed.method,
        normalizedPath,
      })
      if (isDup) {
        inflight.delete(rawKey)
        log.info("duplicate request skipped", { sessionID, method: parsed.method, path: normalizedPath })
        return { sessionID, skipped: true }
      }
    }

    const truncated = truncateRaw(input.rawRequest)
    const req = Request.add({
      sessionID,
      method: parsed.method as "GET" | "POST" | "PUT" | "PATCH" | "DELETE" | "HEAD" | "OPTIONS",
      normalizedPath,
      credentialID,
      rawRequest: truncated,
      bodyHash: Request.hash(parsed.body),
      queryHash: Request.hashQueryKeys(parsed.query),
      response: input.response,
    })

    // Passive auto-extraction. Cheap (regex-only) and runs synchronously
    // before we hand off to the agent so the panel populates immediately.
    try {
      extractSensitives({
        sessionID,
        requestID: req.id,
        rawRequest: input.rawRequest,
        responseBody: input.response?.body,
      })
      extractSubdomains({
        sessionID,
        requestID: req.id,
        host: input.host,
        rawRequest: input.rawRequest,
        responseHeaders: input.response?.headers,
        responseBody: input.response?.body,
      })
    } catch (err) {
      log.error("extractor failed", { sessionID, error: String(err) })
    }

    const promptText = buildPrompt(truncated, credentialID, req.processed_response, input.instruction)

    enqueue(sessionID, async () => {
      Request.updateStatus({ id: req.id, status: "processing" })
      try {
        await SessionPrompt.prompt({
          sessionID: sessionID!,
          agent: input.agent ?? "proxy-agent",
          model,
          parts: [{ type: "text", text: promptText, synthetic: true }],
        })
      } finally {
        Request.updateStatus({ id: req.id, status: "processed" })
        if (dedupeEnabled) inflight.delete(rawKey)
      }
    })
    return { sessionID, skipped: false }
  }
}
