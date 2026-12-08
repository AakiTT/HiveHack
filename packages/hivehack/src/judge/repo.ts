import { Database } from "@/storage/db"
import { Identifier } from "@/id/id"
import { Log } from "@/util/log"
import { and, desc, eq, gte, like, or, sql, type SQL } from "drizzle-orm"
import { JudgeDecisionTable } from "./judge.sql"

export namespace JudgeRepo {
  const log = Log.create({ service: "judge-repo" })

  /** Keep at most this many most-recent decisions to bound table growth. */
  const RETENTION_LIMIT = 5000

  export type Verdict = "allow" | "block"
  export type Outcome = "ok" | "error"

  /** A single persisted judge decision, as returned by the API. */
  export type Decision = {
    id: string
    tool: string
    args: Record<string, unknown>
    verdict: Verdict
    reason: string
    outcome: Outcome
    model: string
    provider_id: string
    session_id: string | null
    time_created: number
    time_updated: number
  }

  export type RecordInput = {
    tool: string
    args: Record<string, unknown>
    verdict: Verdict
    reason: string
    outcome: Outcome
    model: string
    providerID: string
    sessionID?: string
  }

  export type ListInput = {
    verdict?: Verdict
    tool?: string
    since?: number
    search?: string
    limit?: number
    offset?: number
  }

  export type Stats = {
    total: number
    allow: number
    block: number
    ok: number
    error: number
  }

  function buildConditions(input: { verdict?: Verdict; tool?: string; since?: number; search?: string }) {
    const conditions: SQL[] = []
    if (input.verdict) conditions.push(eq(JudgeDecisionTable.verdict, input.verdict))
    if (input.tool) conditions.push(eq(JudgeDecisionTable.tool, input.tool))
    if (input.since) conditions.push(gte(JudgeDecisionTable.time_created, input.since))
    if (input.search) {
      conditions.push(
        or(
          like(JudgeDecisionTable.tool, `%${input.search}%`),
          like(JudgeDecisionTable.reason, `%${input.search}%`),
        )!,
      )
    }
    return conditions
  }

  // Never throws: a DB hiccup must not break the gate. Logs and swallows.
  export async function record(input: RecordInput) {
    try {
      // bun:sqlite is a sync driver — the query builder is lazy and only runs
      // when consumed with .run()/.all()/.get().
      Database.use((db) =>
        db
          .insert(JudgeDecisionTable)
          .values({
            id: Identifier.ascending("judge"),
            tool: input.tool,
            args: input.args,
            verdict: input.verdict,
            reason: input.reason,
            outcome: input.outcome,
            model: input.model,
            provider_id: input.providerID,
            session_id: input.sessionID ?? null,
          })
          .run(),
      )
      // Trim to the retention window (keep the newest N).
      Database.use((db) =>
        db
          .delete(JudgeDecisionTable)
          .where(
            sql`id NOT IN (SELECT id FROM judge_decision ORDER BY time_created DESC LIMIT ${RETENTION_LIMIT})`,
          )
          .run(),
      )
    } catch (err) {
      log.error("judge decision record failed", { error: err })
    }
  }

  // Page via limit+1 so we can signal `hasMore` without a count query.
  export async function list(input: ListInput): Promise<{ data: Decision[]; hasMore: boolean }> {
    const conditions = buildConditions(input)
    const limit = input.limit ?? 50
    const offset = input.offset ?? 0
    const rows = (await Database.use((db) =>
      db
        .select()
        .from(JudgeDecisionTable)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .orderBy(desc(JudgeDecisionTable.time_created), desc(JudgeDecisionTable.id))
        .limit(limit + 1)
        .offset(offset)
        .all(),
    )) as unknown as Decision[]
    const hasMore = rows.length > limit
    return { data: hasMore ? rows.slice(0, limit) : rows, hasMore }
  }

  // Aggregate in JS from the (capped) rows.
  export async function stats(input: { since?: number } = {}): Promise<Stats> {
    const conditions = buildConditions({ since: input.since })
    const rows = await Database.use((db) =>
      db
        .select()
        .from(JudgeDecisionTable)
        .where(conditions.length > 0 ? and(...conditions) : undefined)
        .all(),
    )
    const result: Stats = { total: 0, allow: 0, block: 0, ok: 0, error: 0 }
    for (const row of rows) {
      result.total++
      if (row.verdict === "allow") result.allow++
      if (row.verdict === "block") result.block++
      if (row.outcome === "ok") result.ok++
      if (row.outcome === "error") result.error++
    }
    return result
  }

  /** Delete every recorded decision. Irreversible; called from the settings UI. */
  export async function clear() {
    await Database.use((db) => db.delete(JudgeDecisionTable).run())
  }
}
