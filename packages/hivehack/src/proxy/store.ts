// Persistence + querying for proxy traffic captured by the local MITM proxy.
// Wraps Drizzle so callers don't need to know the schema shape.

import { ulid } from "ulid"
import { and, asc, desc, eq, gte, gt, inArray, like, lt, not, or, sql, type SQL } from "drizzle-orm"
import { Database } from "../storage/db"
import { ProxyTrafficTable, ProxyReplayTable } from "./proxy.sql"
import { detectSensitive } from "./extractor"

export namespace ProxyStore {
  export type Row = typeof ProxyTrafficTable.$inferSelect
  export type Summary = Omit<Row, "request_body" | "response_body" | "request_headers" | "response_headers"> & {
    /** Derived from the response Content-Type header (mime only, params stripped). */
    content_type: string | null
  }

  // Body cap when persisting (independent of the wire-cap in server.ts).
  const PERSIST_CAP = 64 * 1024

  const STATIC_EXTENSIONS = [
    "js", "mjs", "jsx", "ts", "tsx", "css", "scss", "sass", "less",
    "png", "jpg", "jpeg", "gif", "webp", "avif", "bmp", "svg", "ico",
    "woff", "woff2", "ttf", "otf", "eot", "map",
    "mp4", "webm", "mp3", "ogg", "wav", "flac", "aac",
    "pdf", "zip", "gz", "tar", "rar", "7z",
  ]

  function clip(s: string | undefined | null): { body: string | null; size: number; truncated: boolean } {
    if (!s) return { body: s ?? null, size: 0, truncated: false }
    const size = Buffer.byteLength(s, "utf-8")
    if (size <= PERSIST_CAP) return { body: s, size, truncated: false }
    // Cut at byte boundary; cheap conservative slice on chars.
    const cut = s.slice(0, PERSIST_CAP)
    return { body: cut + `\n[... truncated ${size - PERSIST_CAP} bytes ...]`, size, truncated: true }
  }

  export type InsertInput = {
    session_id?: string | null
    scheme: "http" | "https"
    method: string
    host: string
    port: number
    path: string
    query?: string | null
    status?: number | null
    duration_ms: number
    in_scope: boolean
    ingested: boolean
    request_headers: Record<string, string>
    request_body?: string | null
    response_headers?: Record<string, string> | null
    response_body?: string | null
    error?: string | null
  }

  export function insert(input: InsertInput): string {
    const reqClip = clip(input.request_body ?? null)
    const respClip = clip(input.response_body ?? null)
    const sensitive = detectSensitive(input.response_body ?? null)
    const id = `prx_${ulid()}`
    Database.use((tx) =>
      tx
        .insert(ProxyTrafficTable)
        .values({
          id,
          session_id: input.session_id ?? null,
          scheme: input.scheme,
          method: input.method,
          host: input.host,
          port: input.port,
          path: input.path,
          query: input.query ?? null,
          status: input.status ?? null,
          duration_ms: input.duration_ms,
          in_scope: input.in_scope,
          ingested: input.ingested,
          request_headers: input.request_headers,
          request_body: reqClip.body,
          request_body_size: reqClip.size,
          request_truncated: reqClip.truncated,
          response_headers: input.response_headers ?? null,
          response_body: respClip.body,
          response_body_size: respClip.size,
          response_truncated: respClip.truncated,
          sensitive: sensitive.length ? sensitive : null,
          error: input.error ?? null,
        })
        .run(),
    )
    return id
  }

  export type ListQuery = {
    limit?: number
    sinceID?: string // for incremental polling (returns rows with id > sinceID)
    beforeID?: string // for cursor pagination going backwards
    host?: string
    path?: string
    method?: string[]
    status?: string[] // exact code ("200") or range ("2xx","4xx","5xx")
    scopeOnly?: boolean
    hideStatic?: boolean
    sessionID?: string
  }

  export function list(q: ListQuery = {}): Summary[] {
    const limit = Math.min(Math.max(q.limit ?? 200, 1), 1000)
    return Database.use((tx) => {
      const where = [] as any[]
      if (q.host) where.push(like(ProxyTrafficTable.host, `%${q.host}%`))
      if (q.path) where.push(like(ProxyTrafficTable.path, `%${q.path}%`))
      if (q.hideStatic) {
        const pathLower = sql<string>`LOWER(${ProxyTrafficTable.path})`
        const staticConditions = STATIC_EXTENSIONS.map((ext) => like(pathLower, `%.${ext}`)).filter(
          (x) => x !== undefined,
        ) as SQL<unknown>[]
        where.push(not(or(...staticConditions)!))
      }
      if (q.method?.length) where.push(inArray(ProxyTrafficTable.method, q.method.map((m) => m.toUpperCase())))
      if (q.status?.length) {
        const statusConditions = q.status
          .map((s) => {
            if (/^\d+xx$/i.test(s)) {
              const base = parseInt(s[0]) * 100
              return and(gte(ProxyTrafficTable.status, base), lt(ProxyTrafficTable.status, base + 100))
            }
            const code = parseInt(s)
            if (!isNaN(code)) return eq(ProxyTrafficTable.status, code)
            return undefined
          })
          .filter(Boolean)
        if (statusConditions.length === 1) where.push(statusConditions[0])
        else if (statusConditions.length) where.push(or(...statusConditions))
      }
      if (q.scopeOnly) where.push(eq(ProxyTrafficTable.in_scope, true))
      if (q.sessionID) where.push(eq(ProxyTrafficTable.session_id, q.sessionID))
      if (q.sinceID) where.push(gt(ProxyTrafficTable.id, q.sinceID))
      if (q.beforeID) where.push(lt(ProxyTrafficTable.id, q.beforeID))

      const rows = tx
        .select({
          id: ProxyTrafficTable.id,
          session_id: ProxyTrafficTable.session_id,
          scheme: ProxyTrafficTable.scheme,
          method: ProxyTrafficTable.method,
          host: ProxyTrafficTable.host,
          port: ProxyTrafficTable.port,
          path: ProxyTrafficTable.path,
          query: ProxyTrafficTable.query,
          status: ProxyTrafficTable.status,
          duration_ms: ProxyTrafficTable.duration_ms,
          in_scope: ProxyTrafficTable.in_scope,
          ingested: ProxyTrafficTable.ingested,
          request_body_size: ProxyTrafficTable.request_body_size,
          request_truncated: ProxyTrafficTable.request_truncated,
          response_body_size: ProxyTrafficTable.response_body_size,
          response_truncated: ProxyTrafficTable.response_truncated,
          content_type: sql<string | null>`json_extract(${ProxyTrafficTable.response_headers}, '$."content-type"')`,
          sensitive: ProxyTrafficTable.sensitive,
          error: ProxyTrafficTable.error,
          time_created: ProxyTrafficTable.time_created,
          time_updated: ProxyTrafficTable.time_updated,
        })
        .from(ProxyTrafficTable)
        .where(where.length ? and(...where) : undefined)
        .orderBy(q.sinceID ? asc(ProxyTrafficTable.id) : desc(ProxyTrafficTable.id))
        .limit(limit)
        .all()
      return rows as unknown as Summary[]
    })
  }

  export function get(id: string): Row | null {
    return Database.use((tx) => {
      const row = tx.select().from(ProxyTrafficTable).where(eq(ProxyTrafficTable.id, id)).get()
      return (row ?? null) as Row | null
    })
  }

  /**
   * Flag the given rows as ingested. Used by batch-replay (offline mode) so the
   * UI can reflect which captured rows have been pushed to the agent.
   */
  export function markIngested(ids: string[], sessionID?: string | null): number {
    if (!ids.length) return 0
    Database.use((tx) =>
      tx
        .update(ProxyTrafficTable)
        .set({
          ingested: true,
          ...(sessionID ? { session_id: sessionID } : {}),
        })
        .where(inArray(ProxyTrafficTable.id, ids))
        .run(),
    )
    return ids.length
  }

  export function clear(): number {
    return Database.use((tx) => {
      const before = tx.select({ c: sql<number>`count(*)` }).from(ProxyTrafficTable).get()
      tx.delete(ProxyTrafficTable).run()
      return before?.c ?? 0
    })
  }

  export function stats() {
    return Database.use((tx) => {
      const total = tx.select({ c: sql<number>`count(*)` }).from(ProxyTrafficTable).get()
      const ingested = tx
        .select({ c: sql<number>`count(*)` })
        .from(ProxyTrafficTable)
        .where(eq(ProxyTrafficTable.ingested, true))
        .get()
      const distinctHosts = tx
        .select({ c: sql<number>`count(distinct host)` })
        .from(ProxyTrafficTable)
        .get()
      const last = tx
        .select({ t: ProxyTrafficTable.time_created })
        .from(ProxyTrafficTable)
        .orderBy(desc(ProxyTrafficTable.time_created))
        .limit(1)
        .get()
      return {
        total: total?.c ?? 0,
        ingested: ingested?.c ?? 0,
        hosts: distinctHosts?.c ?? 0,
        last: last?.t ?? null,
      }
    })
  }
}

// Persistence for Repeater-style replay tabs (the PROXY "重放" sub-tab).
// Each row is one editable request + its latest response, supporting multiple
// Burp-like numbered tabs that survive reloads.
export namespace ProxyReplayStore {
  export type Row = typeof ProxyReplayTable.$inferSelect

  const PERSIST_CAP = 64 * 1024

  function clipBody(s: string | undefined | null): { body: string | null; size: number; truncated: boolean } {
    if (!s) return { body: s ?? null, size: 0, truncated: false }
    const size = Buffer.byteLength(s, "utf-8")
    if (size <= PERSIST_CAP) return { body: s, size, truncated: false }
    const cut = s.slice(0, PERSIST_CAP)
    return { body: cut + `\n[... truncated ${size - PERSIST_CAP} bytes ...]`, size, truncated: true }
  }

  export type CreateInput = {
    name?: string | null
    scheme: "http" | "https"
    method: string
    host: string
    port: number
    path: string
    query?: string | null
    raw_request: string
  }

  function nextSeq(): number {
    return Database.use((tx) => {
      const row = tx.select({ m: sql<number>`coalesce(max(${ProxyReplayTable.seq}), 0)` }).from(ProxyReplayTable).get()
      return (row?.m ?? 0) + 1
    })
  }

  export function create(input: CreateInput): Row {
    const id = `rpl_${ulid()}`
    const seq = nextSeq()
    Database.use((tx) =>
      tx
        .insert(ProxyReplayTable)
        .values({
          id,
          seq,
          name: input.name ?? null,
          scheme: input.scheme,
          method: input.method,
          host: input.host,
          port: input.port,
          path: input.path,
          query: input.query ?? null,
          raw_request: input.raw_request,
          status: null,
          duration_ms: null,
          response_headers: null,
          response_body: null,
          response_body_size: null,
          response_truncated: null,
          sensitive: null,
          error: null,
        })
        .run(),
    )
    return get(id)!
  }

  export function list(): Row[] {
    return Database.use((tx) =>
      tx.select().from(ProxyReplayTable).orderBy(asc(ProxyReplayTable.seq)).all() as Row[],
    )
  }

  export function get(id: string): Row | null {
    return Database.use((tx) => {
      const row = tx.select().from(ProxyReplayTable).where(eq(ProxyReplayTable.id, id)).get()
      return (row ?? null) as Row | null
    })
  }

  export type UpdateRequestInput = {
    name?: string | null
    scheme?: "http" | "https"
    method?: string
    host?: string
    port?: number
    path?: string
    query?: string | null
    raw_request?: string
  }

  /** Persist edits to the request side (raw text + base context + name). */
  export function updateRequest(id: string, input: UpdateRequestInput): Row | null {
    const patch: Record<string, unknown> = {}
    for (const key of ["name", "scheme", "method", "host", "port", "path", "query", "raw_request"] as const) {
      if (input[key] !== undefined) patch[key] = input[key]
    }
    if (Object.keys(patch).length === 0) return get(id)
    Database.use((tx) => tx.update(ProxyReplayTable).set(patch).where(eq(ProxyReplayTable.id, id)).run())
    return get(id)
  }

  export type UpdateResponseInput = {
    status?: number | null
    duration_ms?: number | null
    response_headers?: Record<string, string> | null
    response_body?: string | null
    error?: string | null
  }

  /** Persist the latest response after a send. */
  export function updateResponse(id: string, input: UpdateResponseInput): Row | null {
    const respClip = clipBody(input.response_body ?? null)
    const sensitive = detectSensitive(input.response_body ?? null)
    Database.use((tx) =>
      tx
        .update(ProxyReplayTable)
        .set({
          status: input.status ?? null,
          duration_ms: input.duration_ms ?? null,
          response_headers: input.response_headers ?? null,
          response_body: respClip.body,
          response_body_size: respClip.size,
          response_truncated: respClip.truncated,
          sensitive: sensitive.length ? sensitive : null,
          error: input.error ?? null,
        })
        .where(eq(ProxyReplayTable.id, id))
        .run(),
    )
    return get(id)
  }

  export function remove(id: string): boolean {
    return Database.use((tx) => {
      const before = tx.select({ c: sql<number>`count(*)` }).from(ProxyReplayTable).where(eq(ProxyReplayTable.id, id)).get()
      tx.delete(ProxyReplayTable).where(eq(ProxyReplayTable.id, id)).run()
      return (before?.c ?? 0) > 0
    })
  }
}
