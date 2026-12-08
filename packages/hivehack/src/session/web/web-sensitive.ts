import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import { Database, eq, and } from "../../storage/db"
import { WebSensitiveTable } from "../session.sql"
import { Identifier } from "../../id/id"

export namespace WebSensitive {
  export const Info = z
    .object({
      id: z.string(),
      session_id: z.string(),
      type: z.string(), // token, key, password, secret, pii, config
      name: z.string(),
      value: z.string().optional(),
      source: z.string().optional(), // header, body, url, cookie, response
      request_id: z.string().optional(),
      discovered_from: z.string().optional(),
      pinned: z.number().optional(),
      time: z.object({
        created: z.number(),
        updated: z.number(),
      }),
    })
    .meta({ ref: "WebSensitive" })
  export type Info = z.infer<typeof Info>

  export const Event = {
    Updated: BusEvent.define(
      "web_sensitive.updated",
      z.object({
        sessionID: z.string(),
        sensitives: z.array(Info),
      }),
    ),
  }

  export function add(input: {
    sessionID: string
    type: string
    name: string
    value?: string
    source?: string
    requestID?: string
    discoveredFrom?: string
  }): Info {
    const existing = getByNameAndType(input.sessionID, input.name, input.type)
    if (existing) return existing

    const id = Identifier.ascending("web_sensitive")
    const now = Date.now()

    Database.use((db) => {
      db.insert(WebSensitiveTable)
        .values({
          id,
          session_id: input.sessionID,
          type: input.type,
          name: input.name,
          value: input.value ?? null,
          source: input.source ?? null,
          request_id: input.requestID ?? null,
          discovered_from: input.discoveredFrom ?? null,
          time_created: now,
          time_updated: now,
        })
        .run()
    })

    const list = get(input.sessionID)
    Bus.publish(Event.Updated, { sessionID: input.sessionID, sensitives: list })

    return {
      id,
      session_id: input.sessionID,
      type: input.type,
      name: input.name,
      value: input.value,
      source: input.source,
      request_id: input.requestID,
      discovered_from: input.discoveredFrom,
      pinned: 0,
      time: { created: now, updated: now },
    }
  }

  export function get(sessionID: string): Info[] {
    const rows = Database.use((db) =>
      db.select().from(WebSensitiveTable).where(eq(WebSensitiveTable.session_id, sessionID)).all(),
    )
    return rows.map((row) => ({
      id: row.id,
      session_id: row.session_id,
      type: row.type,
      name: row.name,
      value: row.value ?? undefined,
      source: row.source ?? undefined,
      request_id: row.request_id ?? undefined,
      discovered_from: row.discovered_from ?? undefined,
      pinned: row.pinned ?? 0,
      time: { created: row.time_created, updated: row.time_updated },
    }))
  }

  export function getByNameAndType(sessionID: string, name: string, type: string): Info | undefined {
    const row = Database.use((db) =>
      db
        .select()
        .from(WebSensitiveTable)
        .where(
          and(
            eq(WebSensitiveTable.session_id, sessionID),
            eq(WebSensitiveTable.name, name),
            eq(WebSensitiveTable.type, type),
          ),
        )
        .get(),
    )
    if (!row) return undefined
    return {
      id: row.id,
      session_id: row.session_id,
      type: row.type,
      name: row.name,
      value: row.value ?? undefined,
      source: row.source ?? undefined,
      request_id: row.request_id ?? undefined,
      discovered_from: row.discovered_from ?? undefined,
      pinned: row.pinned ?? 0,
      time: { created: row.time_created, updated: row.time_updated },
    }
  }

  export function pin(id: string, pinned: boolean): void {
    Database.use((db) => {
      const row = db
        .update(WebSensitiveTable)
        .set({ pinned: pinned ? 1 : 0, time_updated: Date.now() })
        .where(eq(WebSensitiveTable.id, id))
        .returning()
        .get()
      if (row) {
        const list = get(row.session_id)
        Database.effect(() => Bus.publish(Event.Updated, { sessionID: row.session_id, sensitives: list }))
      }
    })
  }

  export function remove(id: string): void {
    Database.use((db) => {
      const row = db.select().from(WebSensitiveTable).where(eq(WebSensitiveTable.id, id)).get()
      if (row) {
        db.delete(WebSensitiveTable).where(eq(WebSensitiveTable.id, id)).run()
        const list = get(row.session_id)
        Database.effect(() => Bus.publish(Event.Updated, { sessionID: row.session_id, sensitives: list }))
      }
    })
  }
}
