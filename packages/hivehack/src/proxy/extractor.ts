// Passive auto-extractor: scans live request/response data for sensitive
// fragments and subdomain hosts, then persists hits via WebSensitive /
// WebSubdomain. Runs synchronously on the ingest hot path so it MUST be
// cheap (regex-only, no network I/O).

import { WebSensitive } from "../session/web/web-sensitive"
import { WebSubdomain } from "../session/web/web-subdomain"
import { Log } from "../util/log"

const log = Log.create({ service: "proxy.extractor" })

// ─── Sensitive patterns ────────────────────────────────────────────────
// Each entry: { type, name, regex, capture? }
// `capture` selects a regex group as the value; defaults to whole match.
// Patterns are intentionally conservative — false positives are worse than
// missing a hit because the panel surfaces these directly.
const SENSITIVE_PATTERNS: Array<{
  type: string
  name: string
  regex: RegExp
  capture?: number
}> = [
  // JWT (eyJ... 3 base64url segments)
  { type: "token", name: "JWT", regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  // AWS Access Key ID
  { type: "key", name: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/g },
  // AWS Secret (rough heuristic; only flagged if labeled)
  { type: "secret", name: "AWS Secret", regex: /aws_secret_access_key["'\s:=]+([A-Za-z0-9/+=]{40})/gi, capture: 1 },
  // Google API Key
  { type: "key", name: "Google API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  // GitHub PAT
  { type: "token", name: "GitHub Token", regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g },
  // Slack token
  { type: "token", name: "Slack Token", regex: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  // OpenAI key
  { type: "key", name: "OpenAI Key", regex: /\bsk-[A-Za-z0-9]{20,}\b/g },
  // Private key block
  { type: "secret", name: "Private Key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/g },
  // Bearer in Authorization
  { type: "token", name: "Bearer Token", regex: /authorization["'\s:=]+bearer\s+([A-Za-z0-9._-]{20,})/gi, capture: 1 },
  // Password-like fields in JSON/form bodies
  { type: "password", name: "Password", regex: /["']?(?:password|passwd|pwd)["']?\s*[:=]\s*["']([^"'\s]{4,64})["']/gi, capture: 1 },
  // Email (PII)
  { type: "pii", name: "Email", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g },
  // China mobile (PII)
  { type: "pii", name: "Mobile", regex: /(?<!\d)1[3-9]\d{9}(?!\d)/g },
  // China ID card (PII) — basic shape only
  { type: "pii", name: "ID Card", regex: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dxX](?!\d)/g },
]

// Limit per-pattern hits per scan to avoid explosion on giant bodies.
const MAX_HITS_PER_PATTERN = 20

function uniqShort(value: string): string {
  // Compact representation used as the WebSensitive `name` key so duplicates
  // collapse via the existing (sessionID, name, type) dedupe.
  if (value.length <= 32) return value
  return value.slice(0, 12) + "…" + value.slice(-8)
}

// ─── Response-body sensitive detection (for traffic-row highlighting) ────
// A focused, high-signal subset used to flag a captured transaction as
// "contains sensitive data" so the UI can highlight the row. Kept separate
// from SENSITIVE_PATTERNS (which feeds the panel) so we can tune false
// positives independently — row highlighting should be conservative.
const DETECT_PATTERNS: Array<{ name: string; regex: RegExp }> = [
  { name: "JWT", regex: /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/ },
  { name: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Google API Key", regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { name: "GitHub Token", regex: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: "OpenAI Key", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { name: "Private Key", regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----/ },
  { name: "Password", regex: /["']?(?:password|passwd|pwd)["']?\s*[:=]\s*["'][^"'\s]{4,64}["']/i },
  { name: "Secret/Token Field", regex: /["'](?:secret|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)["']\s*:\s*["'][^"'\s]{8,}["']/i },
  { name: "ID Card", regex: /(?<!\d)[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dxX](?!\d)/ },
  { name: "Mobile", regex: /(?<!\d)1[3-9]\d{9}(?!\d)/ },
  { name: "Email", regex: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/ },
]

/**
 * Scan a response body for sensitive fragments. Returns the de-duplicated list
 * of matched pattern names (empty when nothing matched). Cheap (regex-only,
 * capped scan window) so it's safe on the persist hot path.
 */
export function detectSensitive(body: string | null | undefined): string[] {
  if (!body) return []
  const scan = body.length > 256 * 1024 ? body.slice(0, 256 * 1024) : body
  const hits: string[] = []
  for (const pat of DETECT_PATTERNS) {
    if (pat.regex.test(scan)) hits.push(pat.name)
  }
  return hits
}

export function extractSensitives(input: {
  sessionID: string
  requestID?: string
  rawRequest: string
  responseBody?: string
}) {
  const haystacks: Array<{ text: string; source: string }> = [
    { text: input.rawRequest, source: "request" },
  ]
  if (input.responseBody) haystacks.push({ text: input.responseBody, source: "response" })

  for (const { text, source } of haystacks) {
    if (!text) continue
    // Hard cap: avoid pathological cost on huge payloads.
    const scan = text.length > 256 * 1024 ? text.slice(0, 256 * 1024) : text
    for (const pat of SENSITIVE_PATTERNS) {
      pat.regex.lastIndex = 0
      let m: RegExpExecArray | null
      let hits = 0
      while ((m = pat.regex.exec(scan)) !== null && hits < MAX_HITS_PER_PATTERN) {
        hits++
        const raw = pat.capture !== undefined ? m[pat.capture] : m[0]
        if (!raw) continue
        try {
          WebSensitive.add({
            sessionID: input.sessionID,
            type: pat.type,
            name: `${pat.name}:${uniqShort(raw)}`,
            value: raw,
            source,
            requestID: input.requestID,
            discoveredFrom: "auto-extract",
          })
        } catch (err) {
          log.error("sensitive add failed", { error: String(err) })
        }
        // Defensive guard against zero-width matches that would infinite-loop.
        if (m.index === pat.regex.lastIndex) pat.regex.lastIndex++
      }
    }
  }
}

// ─── Subdomain extraction ──────────────────────────────────────────────
// Pulls hostnames from:
//  - Request Host / authority
//  - Response Location / Referer / common CORS headers
//  - Any URL-shaped strings in headers and (capped) response body
const HOST_PATTERN = /\bhttps?:\/\/([A-Za-z0-9][A-Za-z0-9.-]*[A-Za-z0-9])(?::\d+)?/g
const BARE_HOST_PATTERN = /(?<![A-Za-z0-9.-])([a-z0-9][a-z0-9-]*\.[a-z0-9.-]+\.[a-z]{2,})(?![A-Za-z0-9.-])/gi

function isPlausibleHost(h: string): boolean {
  if (!h) return false
  if (h.length > 253) return false
  if (!h.includes(".")) return false
  // Skip pure numeric (likely IPv4) — IPs are recorded against the host they back, not as a host themselves.
  if (/^[\d.]+$/.test(h)) return false
  // Skip obvious local / private suffixes.
  if (h.endsWith(".local") || h.endsWith(".localhost")) return false
  if (h === "localhost") return false
  return true
}

export function extractSubdomains(input: {
  sessionID: string
  requestID?: string
  host?: string
  rawRequest: string
  responseHeaders?: Record<string, string>
  responseBody?: string
}) {
  const found = new Set<string>()
  const consider = (h: string | undefined, source: string) => {
    if (!h) return
    const host = h.toLowerCase().split(":")[0].trim()
    if (!isPlausibleHost(host)) return
    if (found.has(host)) return
    found.add(host)
    try {
      WebSubdomain.add({
        sessionID: input.sessionID,
        hostname: host,
        source,
        requestID: input.requestID,
        discoveredFrom: "auto-extract",
      })
    } catch (err) {
      log.error("subdomain add failed", { error: String(err) })
    }
  }

  consider(input.host, "request")

  const headers = input.responseHeaders ?? {}
  for (const [k, v] of Object.entries(headers)) {
    const lk = k.toLowerCase()
    if (lk === "location" || lk === "referer" || lk === "access-control-allow-origin" || lk === "content-security-policy") {
      let m: RegExpExecArray | null
      HOST_PATTERN.lastIndex = 0
      while ((m = HOST_PATTERN.exec(v)) !== null) consider(m[1], lk)
    }
  }

  if (input.responseBody) {
    const scan = input.responseBody.length > 128 * 1024 ? input.responseBody.slice(0, 128 * 1024) : input.responseBody
    let m: RegExpExecArray | null
    HOST_PATTERN.lastIndex = 0
    let count = 0
    while ((m = HOST_PATTERN.exec(scan)) !== null && count < 100) {
      consider(m[1], "response")
      count++
    }
    BARE_HOST_PATTERN.lastIndex = 0
    count = 0
    while ((m = BARE_HOST_PATTERN.exec(scan)) !== null && count < 100) {
      consider(m[1], "response")
      count++
    }
  }
}
