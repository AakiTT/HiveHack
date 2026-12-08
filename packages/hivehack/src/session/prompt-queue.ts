import { BusEvent } from "@/bus/bus-event"
import { Bus } from "@/bus"
import z from "zod"
import { Database, eq, and, asc, lt, sql } from "../storage/db"
import { UserPromptQueueTable } from "./session.sql"
import { SessionStatus } from "./status"
import { Identifier } from "../id/id"
import { Log } from "../util/log"

export namespace PromptQueue {
  const log = Log.create({ service: "session.prompt-queue" })

  export const MAX_ATTEMPTS = 3

  // A "processing" row outlives its process only after a crash/force-quit.
  // Anything older than a day is an orphan from a previous run — remove it so
  // list() stops reporting phantom inflight prompts. The long threshold keeps
  // this safe even with multiple project instances sharing the database.
  function clearStale() {
    Database.use((db) =>
      db
        .delete(UserPromptQueueTable)
        .where(
          and(
            eq(UserPromptQueueTable.status, "processing"),
            lt(UserPromptQueueTable.time_updated, Date.now() - 86_400_000),
          ),
        )
        .run(),
    )
  }

  export const Event = {
    Updated: BusEvent.define(
      "session.prompt-queue.updated",
      z.object({ sessionID: z.string() }),
    ),
  }

  export const Item = z.object({
    label: z.string(),
    mode: z.enum(["normal", "shell"]),
    parts: z.array(z.record(z.string(), z.unknown())),
    model: z
      .object({
        providerID: z.string(),
        modelID: z.string(),
      })
      .optional(),
    agent: z.string().optional(),
    variant: z.string().optional(),
    system: z.string().optional(),
  })
  export type Item = z.infer<typeof Item>

  export function enqueue(input: { sessionID: string } & Item) {
    const now = Date.now()
    Database.use((db) =>
      db
        .insert(UserPromptQueueTable)
        .values({
          id: Identifier.ascending("message"),
          session_id: input.sessionID,
          label: input.label,
          mode: input.mode,
          parts: input.parts as any,
          model: input.model ?? null,
          agent: input.agent ?? null,
          variant: input.variant ?? null,
          system: input.system ?? null,
          status: "pending",
          attempt: 0,
          error: null,
          position: nextPosition(input.sessionID),
          time_created: now,
          time_updated: now,
        })
        .run(),
    )
    Bus.publish(Event.Updated, { sessionID: input.sessionID })
    dequeue(input.sessionID).catch((err) =>
      log.error("dequeue after enqueue failed", { sessionID: input.sessionID, error: err }),
    )
  }

  function nextPosition(sessionID: string) {
    const row = Database.use((db) =>
      db
        .select({ position: UserPromptQueueTable.position })
        .from(UserPromptQueueTable)
        .where(eq(UserPromptQueueTable.session_id, sessionID))
        .orderBy(sql`${UserPromptQueueTable.position} desc`)
        .limit(1)
        .get(),
    )
    return (row?.position ?? -1) + 1
  }

  export function list(sessionID: string) {
    clearStale()
    const rows = Database.use((db) =>
      db
        .select()
        .from(UserPromptQueueTable)
        .where(eq(UserPromptQueueTable.session_id, sessionID))
        .orderBy(asc(UserPromptQueueTable.position))
        .all(),
    )
    const items: Array<{ id: string; label: string; mode: string; queuedAt: number }> = []
    let inflight = 0
    for (const row of rows) {
      if (row.status === "pending") {
        items.push({ id: row.id, label: row.label, mode: row.mode, queuedAt: row.time_created })
      } else if (row.status === "processing") {
        inflight++
      }
    }
    return { items, inflight }
  }

  export function remove(sessionID: string, itemID: string): boolean {
    return Database.transaction((db) => {
      const item = db
        .select({ id: UserPromptQueueTable.id })
        .from(UserPromptQueueTable)
        .where(
          and(
            eq(UserPromptQueueTable.session_id, sessionID),
            eq(UserPromptQueueTable.id, itemID),
            eq(UserPromptQueueTable.status, "pending"),
          ),
        )
        .get()
      if (!item) return false
      db.delete(UserPromptQueueTable).where(eq(UserPromptQueueTable.id, itemID)).run()
      Bus.publish(Event.Updated, { sessionID })
      return true
    })
  }

  export function prioritize(sessionID: string, itemID: string): boolean {
    return Database.transaction((db) => {
      const item = db
        .select()
        .from(UserPromptQueueTable)
        .where(
          and(
            eq(UserPromptQueueTable.session_id, sessionID),
            eq(UserPromptQueueTable.id, itemID),
            eq(UserPromptQueueTable.status, "pending"),
          ),
        )
        .get()
      if (!item) return false
      const min = db
        .select({ position: UserPromptQueueTable.position })
        .from(UserPromptQueueTable)
        .where(eq(UserPromptQueueTable.session_id, sessionID))
        .orderBy(asc(UserPromptQueueTable.position))
        .limit(1)
        .get()
      const next = (min?.position ?? 0) - 1
      db.update(UserPromptQueueTable)
        .set({ position: next, time_updated: Date.now() })
        .where(eq(UserPromptQueueTable.id, itemID))
        .run()
      Bus.publish(Event.Updated, { sessionID })
      return true
    })
  }

  export async function dequeue(sessionID: string): Promise<void> {
    clearStale()
    if (SessionStatus.get(sessionID).type !== "idle") return
    const item = Database.transaction((db) => {
      const pending = db
        .select()
        .from(UserPromptQueueTable)
        .where(
          and(eq(UserPromptQueueTable.session_id, sessionID), eq(UserPromptQueueTable.status, "pending")),
        )
        .orderBy(asc(UserPromptQueueTable.position))
        .limit(1)
        .get()
      if (!pending) return null
      db.update(UserPromptQueueTable)
        .set({ status: "processing", time_updated: Date.now() })
        .where(eq(UserPromptQueueTable.id, pending.id))
        .run()
      return pending
    })
    if (!item) return
    try {
      await dispatch({ sessionID, item })
      Database.use((db) => db.delete(UserPromptQueueTable).where(eq(UserPromptQueueTable.id, item.id)).run())
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err)
      log.error("prompt queue dispatch failed", { sessionID, itemID: item.id, error })
      Database.transaction((db) => {
        const nextAttempt = (item.attempt ?? 0) + 1
        if (nextAttempt >= MAX_ATTEMPTS) {
          db.delete(UserPromptQueueTable).where(eq(UserPromptQueueTable.id, item.id)).run()
          return
        }
        const max = db
          .select({ position: UserPromptQueueTable.position })
          .from(UserPromptQueueTable)
          .where(eq(UserPromptQueueTable.session_id, sessionID))
          .orderBy(sql`${UserPromptQueueTable.position} desc`)
          .limit(1)
          .get()
        db.update(UserPromptQueueTable)
          .set({
            status: "pending",
            attempt: nextAttempt,
            error,
            position: (max?.position ?? 0) + 1,
            time_updated: Date.now(),
          })
          .where(eq(UserPromptQueueTable.id, item.id))
          .run()
      })
    } finally {
      Bus.publish(Event.Updated, { sessionID })
      queueMicrotask(() => dequeue(sessionID))
    }
  }

  async function dispatch(input: { sessionID: string; item: typeof UserPromptQueueTable.$inferSelect }) {
    const { SessionPrompt } = await import("./prompt")
    const text = extractText(input.item.parts)
    if (input.item.mode === "shell") {
      if (!input.item.agent) throw new Error("shell queue item missing agent")
      await SessionPrompt.shell({
        sessionID: input.sessionID,
        agent: input.item.agent,
        model: input.item.model ?? undefined,
        command: text,
      })
      return
    }
    if (text.startsWith("/")) {
      const [command, ...rest] = text.slice(1).split(/\s+/)
      await SessionPrompt.command({
        sessionID: input.sessionID,
        command,
        arguments: rest.join(" "),
        agent: input.item.agent ?? undefined,
        model: input.item.model ? `${input.item.model.providerID}/${input.item.model.modelID}` : undefined,
        variant: input.item.variant ?? undefined,
        parts: input.item.parts.filter((p) => (p as any).type === "file") as any,
      })
      return
    }
    await SessionPrompt.prompt({
      sessionID: input.sessionID,
      agent: input.item.agent ?? undefined,
      model: input.item.model ?? undefined,
      parts: input.item.parts as any,
      system: input.item.system ?? undefined,
      variant: input.item.variant ?? undefined,
    })
  }

  function extractText(parts: unknown[]): string {
    return (parts as Array<{ type?: string; text?: string }>)
      .filter((p) => p.type === "text")
      .map((p) => p.text ?? "")
      .join("")
      .trim()
  }
}
