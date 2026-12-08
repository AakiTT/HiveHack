import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import { Database, eq, and } from "../../storage/db"
import { WebSubdomainTable } from "../session.sql"
import { Identifier } from "../../id/id"

export namespace WebSubdomain {
  export const Info = z
    .object({
      id: z.string(),
      session_id: z.string(),
      hostname: z.string(),
      ip: z.string().optional(),
      source: z.string().optional(), // dns, crawl, cert, brute
      status: z.string().optional(), // alive, dead, unknown
      request_id: z.string().optional(),
      discovered_from: z.string().optional(),
      pinned: z.number().optional(),
      time: z.object({
        created: z.number(),
        updated: z.number(),
      }),
    })
    .meta({ ref: "WebSubdomain" })
  export type Info = z.infer<typeof Info>

  export const Event = {
    Updated: BusEvent.define(
      "web_subdomain.updated",
      z.object({
        sessionID: z.string(),
        subdomains: z.array(Info),
      }),
    ),
  }

  export function add(input: {
    sessionID: string
    hostname: string
    ip?: string
    source?: string
    status?: string
    requestID?: string
    discoveredFrom?: string
  }): Info {
    const existing = getByHostname(input.sessionID, input.hostname)
    if (existing) return existing

    const id = Identifier.ascending("web_subdomain")
    const now = Date.now()

    Database.use((db) => {
      db.insert(WebSubdomainTable)
        .values({
          id,
          session_id: input.sessionID,
          hostname: input.hostname,
          ip: input.ip ?? null,
          source: input.source ?? null,
          status: input.status ?? null,
          request_id: input.requestID ?? null,
          discovered_from: input.discoveredFrom ?? null,
          time_created: now,
          time_updated: now,
        })
        .run()
    })

    const list = get(input.sessionID)
    Bus.publish(Event.Updated, { sessionID: input.sessionID, subdomains: list })

    return {
      id,
      session_id: input.sessionID,
      hostname: input.hostname,
      ip: input.ip,
      source: input.source,
      status: input.status,
      request_id: input.requestID,
      discovered_from: input.discoveredFrom,
      pinned: 0,
      time: { created: now, updated: now },
    }
  }

  export function get(sessionID: string): Info[] {
    const rows = Database.use((db) =>
      db.select().from(WebSubdomainTable).where(eq(WebSubdomainTable.session_id, sessionID)).all(),
    )
    return rows.map((row) => ({
      id: row.id,
      session_id: row.session_id,
      hostname: row.hostname,
      ip: row.ip ?? undefined,
      source: row.source ?? undefined,
      status: row.status ?? undefined,
      request_id: row.request_id ?? undefined,
      discovered_from: row.discovered_from ?? undefined,
      pinned: row.pinned ?? 0,
      time: { created: row.time_created, updated: row.time_updated },
    }))
  }

  export function getByHostname(sessionID: string, hostname: string): Info | undefined {
    const row = Database.use((db) =>
      db
        .select()
        .from(WebSubdomainTable)
        .where(
          and(
            eq(WebSubdomainTable.session_id, sessionID),
            eq(WebSubdomainTable.hostname, hostname),
          ),
        )
        .get(),
    )
    if (!row) return undefined
    return {
      id: row.id,
      session_id: row.session_id,
      hostname: row.hostname,
      ip: row.ip ?? undefined,
      source: row.source ?? undefined,
      status: row.status ?? undefined,
      request_id: row.request_id ?? undefined,
      discovered_from: row.discovered_from ?? undefined,
      pinned: row.pinned ?? 0,
      time: { created: row.time_created, updated: row.time_updated },
    }
  }

  export function pin(id: string, pinned: boolean): void {
    Database.use((db) => {
      const row = db
        .update(WebSubdomainTable)
        .set({ pinned: pinned ? 1 : 0, time_updated: Date.now() })
        .where(eq(WebSubdomainTable.id, id))
        .returning()
        .get()
      if (row) {
        const list = get(row.session_id)
        Database.effect(() => Bus.publish(Event.Updated, { sessionID: row.session_id, subdomains: list }))
      }
    })
  }

  export function remove(id: string): void {
    Database.use((db) => {
      const row = db.select().from(WebSubdomainTable).where(eq(WebSubdomainTable.id, id)).get()
      if (row) {
        db.delete(WebSubdomainTable).where(eq(WebSubdomainTable.id, id)).run()
        const list = get(row.session_id)
        Database.effect(() => Bus.publish(Event.Updated, { sessionID: row.session_id, subdomains: list }))
      }
    })
  }
}
