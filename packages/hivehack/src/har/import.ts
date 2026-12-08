import { parseHar } from "@hivehack-io/vortex/har"
import type { Transaction } from "@hivehack-io/vortex"

// HAR ingest adapter. HiveHack 2.0 ships this as a standalone CLI
// (packages/hackbrowser/src/har-ingest.ts) that POSTs raw HTTP text to
// /session/ingest. HiveHack instead writes into the two tables the existing
// pipeline already reads: `request` (vortex_scan / http_replay scope guard /
// evidence gate) and `proxy_traffic` (the UI traffic list + batch replay).

// Static noise, matching the 2.0 CLI. JS/mjs are deliberately NOT here:
// script bundles are prime targets (secrets, endpoints, vulnerable libs).
export const ASSET_RE = /\.(?:css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|eot|otf|mp4|webm|mp3|map)(?:\?|$)/i

const RAW_CAP = 512 * 1024
const DEFAULT_LIMIT = 500
const MAX_LIMIT = 5000
const AUTH_HEADERS = new Set([
  "authorization",
  "cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-session-token",
  "x-access-token",
])

export interface Options {
  sessionID: string
  host?: string
  include?: string
  assets?: boolean
  role?: string
  limit?: number
  dryRun?: boolean
  preview?: number
}

export interface Entry {
  method: string
  url: string
  host: string
  status: number
  contentType: string
  size: number
}

export interface Result {
  total: number
  filtered: number
  imported: number
  duplicates: number
  invalid: number
  hosts: Record<string, number>
  preview: Entry[]
  sessionID: string
  requestIDs: string[]
  proxyIDs: string[]
  errors: string[]
  dryRun: boolean
}

export function load(text: string): Transaction[] {
  return parseHar(text)
}

export async function loadFile(path: string): Promise<Transaction[]> {
  return load(await Bun.file(path).text())
}

export function filter(txs: Transaction[], options: Options): Transaction[] {
  const host = options.host?.toLowerCase()
  const include = options.include?.toLowerCase()
  const limit = Math.min(options.limit ?? DEFAULT_LIMIT, MAX_LIMIT)
  return txs
    .filter((tx) => !host || tx.host.toLowerCase().includes(host))
    .filter((tx) => !include || tx.request.url.toLowerCase().includes(include))
    .filter((tx) => options.assets || !ASSET_RE.test(tx.request.url))
    .slice(0, limit)
}

interface Parts {
  u: URL
  path: string
  query: string | null
  host: string
  port: number
  scheme: "http" | "https"
  reqHeaders: Record<string, string>
  respHeaders: Record<string, string>
  body: string
  status: number
  size: number
  duration: number
}

const METHODS = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"])

function headers(hs: { name: string; value: string }[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const h of hs ?? []) {
    if (!h.name || h.name.startsWith(":")) continue
    out[h.name] = h.value ?? ""
  }
  return out
}

function safeURL(value: string): URL | undefined {
  try {
    return new URL(value)
  } catch {
    return undefined
  }
}

function parts(tx: Transaction): Parts | undefined {
  const u = safeURL(tx.request.url)
  if (!u || !u.protocol.startsWith("http")) return undefined
  const resp = tx.response
  const body = resp?.body ?? ""
  const reqHeaders = headers(tx.request.headers)
  return {
    u,
    path: u.pathname || "/",
    query: u.search.replace(/^\?/, "") || null,
    host: u.hostname,
    port: Number(u.port) || (u.protocol === "https:" ? 443 : 80),
    scheme: u.protocol === "https:" ? "https" : "http",
    reqHeaders: { Host: u.host, ...reqHeaders },
    respHeaders: headers(resp?.headers),
    body,
    status: resp?.status ?? 0,
    size: resp?.bodyLength ?? Buffer.byteLength(body, "utf-8"),
    duration: tx.timing?.ms ?? 0,
  }
}

function rawRequest(tx: Transaction, p: Parts): string {
  const lines = [`${tx.request.method} ${p.path}${p.query ? `?${p.query}` : ""} HTTP/1.1`]
  for (const [name, value] of Object.entries(p.reqHeaders)) {
    if (name.startsWith(":")) continue
    lines.push(`${name}: ${value}`)
  }
  const text = `${lines.join("\r\n")}\r\n\r\n${tx.request.body ?? ""}`
  return text.length > RAW_CAP ? text.slice(0, RAW_CAP) : text
}

function auth(hs: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(hs).filter(([name]) => AUTH_HEADERS.has(name.toLowerCase())))
}

function preview(txs: Transaction[], list: Parts[], count: number): Entry[] {
  return txs.slice(0, count).map((tx, i) => ({
    method: tx.request.method,
    url: tx.request.url.slice(0, 200),
    host: list[i].host,
    status: list[i].status,
    contentType: list[i].respHeaders["content-type"] ?? list[i].respHeaders["Content-Type"] ?? "",
    size: list[i].size,
  }))
}

export async function run(txs: Transaction[], options: Options): Promise<Result> {
  const all = filter(txs, options)
  const valid: { tx: Transaction; p: Parts }[] = []
  const hosts: Record<string, number> = {}
  let invalid = 0
  for (const tx of all) {
    const p = parts(tx)
    if (!p || !METHODS.has(tx.request.method.toUpperCase())) {
      invalid++
      continue
    }
    valid.push({ tx, p })
    hosts[p.host] = (hosts[p.host] ?? 0) + 1
  }
  const count = Math.min(options.preview ?? 8, valid.length)
  const base: Result = {
    total: txs.length,
    filtered: all.length,
    imported: 0,
    duplicates: 0,
    invalid,
    hosts,
    preview: preview(
      valid.slice(0, count).map((v) => v.tx),
      valid.slice(0, count).map((v) => v.p),
      count,
    ),
    sessionID: options.sessionID,
    requestIDs: [],
    proxyIDs: [],
    errors: [],
    dryRun: options.dryRun ?? false,
  }
  if (options.dryRun) return base

  // Storage modules are loaded only when actually writing, so the read-only
  // scan path (vortex_scan har_path) never opens a database connection.
  const [{ Request }, { WebCredential }, { ProxyStore }] = await Promise.all([
    import("../session/request"),
    import("../session/web/web-credential"),
    import("../proxy/store"),
  ])

  // A role becomes a WebCredential so the imported traffic can participate in
  // cross-role (IDOR/BFLA) comparisons instead of being an inert text label.
  let credentialID: string | undefined
  if (options.role) {
    const collected = valid.reduce<Record<string, string>>((acc, v) => ({ ...acc, ...auth(v.p.reqHeaders) }), {})
    const existing = WebCredential.get(options.sessionID).find((c) => c.label === `har:${options.role}`)
    credentialID =
      existing?.id ??
      WebCredential.add({ sessionID: options.sessionID, label: `har:${options.role}`, headers: collected }).id
    if (existing && Object.keys(collected).length)
      WebCredential.update({ id: existing.id, sessionID: options.sessionID, headers: { ...existing.headers, ...collected } })
  }

  const seen = new Set<string>()
  for (const { tx, p } of valid) {
    const key = `${tx.request.method}|${tx.request.url}|${tx.request.body ?? ""}`
    if (seen.has(key)) {
      base.duplicates++
      continue
    }
    seen.add(key)
    const method = tx.request.method.toUpperCase() as
      | "GET"
      | "POST"
      | "PUT"
      | "PATCH"
      | "DELETE"
      | "HEAD"
      | "OPTIONS"
    const text = rawRequest(tx, p)
    try {
      const added = Request.add({
        sessionID: options.sessionID,
        method,
        normalizedPath: p.path,
        credentialID,
        rawRequest: text,
        bodyHash: Request.hash(tx.request.body),
        queryHash: Request.hashQueryKeys(p.query ?? undefined),
        response: { status: p.status, headers: p.respHeaders, body: p.body },
      })
      base.requestIDs.push(added.id)
      const proxyID = ProxyStore.insert({
        session_id: options.sessionID,
        scheme: p.scheme,
        method,
        host: p.host,
        port: p.port,
        path: p.path,
        query: p.query,
        status: p.status || null,
        duration_ms: p.duration,
        in_scope: true,
        ingested: false,
        request_headers: p.reqHeaders,
        request_body: tx.request.body ?? null,
        response_headers: p.respHeaders,
        response_body: p.body || null,
      })
      base.proxyIDs.push(proxyID)
      base.imported++
    } catch (error) {
      base.errors.push(`${method} ${p.path}: ${String(error)}`)
    }
  }
  return base
}
