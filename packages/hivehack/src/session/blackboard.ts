import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import { Database, eq, asc } from "../storage/db"
import { BlackboardTable, BlackboardRelationTable } from "./session.sql"
import { Identifier } from "../id/id"
import { Session } from "./index"

const Kind = z.enum([
  "target_asset",
  "infra",
  "auth",
  "constraint",
  "verified_path",
  "finding",
  "vulnerability",
  "exploit",
  "poc",
  "attack_chain",
  "generic",
])

const RelationKind = z.enum(["discovered_on", "leads_to", "exploits", "depends_on", "confirmed_by", "pending"])

export namespace Blackboard {
  export const Info = z
    .object({
      id: z.string(),
      kind: Kind,
      title: z.string(),
      content: z.string(),
      source_session_id: z.string().optional(),
      time: z
        .object({
          created: z.number(),
          updated: z.number(),
        })
        .optional(),
    })
    .meta({ ref: "Blackboard" })
  export type Info = z.infer<typeof Info>

  export const RelationInfo = z
    .object({
      id: z.string(),
      source_id: z.string(),
      target_id: z.string(),
      kind: RelationKind,
      confidence: z.number().min(0).max(100).default(100),
      time: z
        .object({
          created: z.number(),
          updated: z.number(),
        })
        .optional(),
    })
    .meta({ ref: "BlackboardRelation" })
  export type RelationInfo = z.infer<typeof RelationInfo>

  export const Event = {
    Updated: BusEvent.define(
      "blackboard.updated",
      z.object({
        sessionID: z.string(),
        items: z.array(Info),
      }),
    ),
    RelationUpdated: BusEvent.define(
      "blackboard.relation.updated",
      z.object({
        sessionID: z.string(),
        relations: z.array(RelationInfo),
      }),
    ),
  }

  export function add(input: {
    sessionID: string
    data: Omit<Info, "id" | "time" | "source_session_id"> & { source_session_id?: string }
  }) {
    const root = Session.root(input.sessionID)
    const id = Identifier.ascending("blackboard")
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(BlackboardTable)
        .values({
          id,
          session_id: root,
          source_session_id: input.data.source_session_id ?? input.sessionID,
          kind: input.data.kind,
          title: input.data.title,
          content: input.data.content,
          time_created: now,
          time_updated: now,
        })
        .run(),
    )
    const items = get(root)
    Bus.publish(Event.Updated, { sessionID: root, items })
    return items.find((i) => i.id === id)!
  }

  export function update(input: { id: string; data: Partial<Pick<Info, "kind" | "title" | "content">> }) {
    const row = Database.use((db) =>
      db.select({ session_id: BlackboardTable.session_id }).from(BlackboardTable).where(eq(BlackboardTable.id, input.id)).get(),
    )
    if (!row) return
    const now = Date.now()
    const values: Record<string, unknown> = { time_updated: now }
    if (input.data.kind !== undefined) values.kind = input.data.kind
    if (input.data.title !== undefined) values.title = input.data.title
    if (input.data.content !== undefined) values.content = input.data.content
    Database.use((db) => db.update(BlackboardTable).set(values).where(eq(BlackboardTable.id, input.id)).run())
    const items = get(row.session_id)
    Bus.publish(Event.Updated, { sessionID: row.session_id, items })
    return items.find((i) => i.id === input.id)
  }

  export function remove(input: { id: string }) {
    const row = Database.use((db) =>
      db.select({ session_id: BlackboardTable.session_id }).from(BlackboardTable).where(eq(BlackboardTable.id, input.id)).get(),
    )
    if (!row) return false
    Database.use((db) => db.delete(BlackboardTable).where(eq(BlackboardTable.id, input.id)).run())
    const items = get(row.session_id)
    Bus.publish(Event.Updated, { sessionID: row.session_id, items })
    return true
  }

  export function get(sessionID: string): Info[] {
    const root = Session.root(sessionID)
    const rows = Database.use((db) =>
      db
        .select()
        .from(BlackboardTable)
        .where(eq(BlackboardTable.session_id, root))
        .orderBy(asc(BlackboardTable.time_created))
        .all(),
    )
    return rows.map((row) => ({
      id: row.id,
      kind: row.kind as Info["kind"],
      title: row.title,
      content: row.content,
      source_session_id: row.source_session_id,
      time: {
        created: row.time_created!,
        updated: row.time_updated!,
      },
    }))
  }

  export function addRelation(input: {
    sessionID: string
    data: Omit<RelationInfo, "id" | "time">
  }) {
    const root = Session.root(input.sessionID)
    const id = Identifier.ascending("bb-rel")
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(BlackboardRelationTable)
        .values({
          id,
          session_id: root,
          source_id: input.data.source_id,
          target_id: input.data.target_id,
          kind: input.data.kind,
          confidence: input.data.confidence,
          time_created: now,
          time_updated: now,
        })
        .run(),
    )
    const relations = getRelations(root)
    Bus.publish(Event.RelationUpdated, { sessionID: root, relations })
    return relations.find((r) => r.id === id)!
  }

  export function updateRelation(input: {
    id: string
    data: Partial<Pick<RelationInfo, "kind" | "confidence">>
  }) {
    const row = Database.use((db) =>
      db
        .select({ session_id: BlackboardRelationTable.session_id })
        .from(BlackboardRelationTable)
        .where(eq(BlackboardRelationTable.id, input.id))
        .get(),
    )
    if (!row) return
    const values: Record<string, unknown> = { time_updated: Date.now() }
    if (input.data.kind !== undefined) values.kind = input.data.kind
    if (input.data.confidence !== undefined) values.confidence = input.data.confidence
    Database.use((db) =>
      db.update(BlackboardRelationTable).set(values).where(eq(BlackboardRelationTable.id, input.id)).run(),
    )
    const relations = getRelations(row.session_id)
    Bus.publish(Event.RelationUpdated, { sessionID: row.session_id, relations })
    return relations.find((r) => r.id === input.id)
  }

  export function removeRelation(input: { id: string }) {
    const row = Database.use((db) =>
      db
        .select({ session_id: BlackboardRelationTable.session_id })
        .from(BlackboardRelationTable)
        .where(eq(BlackboardRelationTable.id, input.id))
        .get(),
    )
    if (!row) return false
    Database.use((db) => db.delete(BlackboardRelationTable).where(eq(BlackboardRelationTable.id, input.id)).run())
    const relations = getRelations(row.session_id)
    Bus.publish(Event.RelationUpdated, { sessionID: row.session_id, relations })
    return true
  }

  export function getRelations(sessionID: string): RelationInfo[] {
    const root = Session.root(sessionID)
    const rows = Database.use((db) =>
      db
        .select()
        .from(BlackboardRelationTable)
        .where(eq(BlackboardRelationTable.session_id, root))
        .orderBy(asc(BlackboardRelationTable.time_created))
        .all(),
    )
    return rows.map((row) => ({
      id: row.id,
      source_id: row.source_id,
      target_id: row.target_id,
      kind: row.kind as RelationInfo["kind"],
      confidence: row.confidence ?? 100,
      time: {
        created: row.time_created!,
        updated: row.time_updated!,
      },
    }))
  }
}
