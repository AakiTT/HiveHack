import { sqliteTable, text, integer, index } from "drizzle-orm/sqlite-core"
import { Timestamps } from "../storage/schema.sql"

// One row per HTTP transaction observed by the local MITM proxy.
// `session_id` is nullable because the proxy may capture before any session is pinned;
// when ingest creates a fresh session the row is updated to point at it.
export const ProxyTrafficTable = sqliteTable(
  "proxy_traffic",
  {
    id: text().primaryKey(),
    session_id: text(),
    scheme: text().notNull(), // "http" | "https"
    method: text().notNull(),
    host: text().notNull(),
    port: integer().notNull(),
    path: text().notNull(),
    query: text(),
    status: integer(), // null when upstream errored
    duration_ms: integer().notNull(),
    in_scope: integer({ mode: "boolean" }).notNull(),
    ingested: integer({ mode: "boolean" }).notNull(),
    request_headers: text({ mode: "json" }).notNull().$type<Record<string, string>>(),
    request_body: text(), // capped, plain text or base64 marker for binary
    request_body_size: integer().notNull(),
    request_truncated: integer({ mode: "boolean" }).notNull(),
    response_headers: text({ mode: "json" }).$type<Record<string, string>>(),
    response_body: text(),
    response_body_size: integer().notNull(),
    response_truncated: integer({ mode: "boolean" }).notNull(),
    // Names of sensitive-info patterns matched in the response body (JSON array).
    // Empty/absent when nothing matched. Used by the UI to highlight the row.
    sensitive: text({ mode: "json" }).$type<string[]>(),
    error: text(),
    ...Timestamps,
  },
  (table) => [
    index("proxy_traffic_created_idx").on(table.time_created),
    index("proxy_traffic_host_idx").on(table.host),
    index("proxy_traffic_session_idx").on(table.session_id),
  ],
)

// One row per Repeater-style replay tab. Persists the (user-editable) raw
// request plus the latest response so the 重放 sub-tab survives reloads and
// can host multiple numbered tabs like Burp Repeater.
export const ProxyReplayTable = sqliteTable(
  "proxy_replay",
  {
    id: text().primaryKey(),
    // Monotonic per-tab number used for the default tab label (#1, #2, ...).
    seq: integer().notNull(),
    name: text(), // optional custom tab name (null → show #seq)
    // Base connection context — the raw request text can't always express it.
    scheme: text().notNull(), // "http" | "https"
    method: text().notNull(),
    host: text().notNull(),
    port: integer().notNull(),
    path: text().notNull(),
    query: text(),
    // The editable raw HTTP/1.1 request exactly as shown in the editor.
    raw_request: text().notNull(),
    // Latest response snapshot (null until the tab has been sent at least once).
    status: integer(),
    duration_ms: integer(),
    response_headers: text({ mode: "json" }).$type<Record<string, string>>(),
    response_body: text(),
    response_body_size: integer(),
    response_truncated: integer({ mode: "boolean" }),
    sensitive: text({ mode: "json" }).$type<string[]>(),
    error: text(),
    ...Timestamps,
  },
  (table) => [index("proxy_replay_seq_idx").on(table.seq)],
)
