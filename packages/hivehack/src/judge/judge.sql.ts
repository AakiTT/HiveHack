import { sqliteTable, text, index } from "drizzle-orm/sqlite-core"
import { Timestamps } from "@/storage/schema.sql"

/**
 * One row per LLM-as-judge decision: every gated tool call writes a record here
 * (including fail-open fallbacks) so the settings page can show block/allow
 * history, judge health, and success/failure rates.
 */
export const JudgeDecisionTable = sqliteTable(
  "judge_decision",
  {
    id: text().primaryKey(),
    tool: text().notNull(),
    args: text({ mode: "json" }).$type<Record<string, unknown>>().notNull(),
    verdict: text().$type<"allow" | "block">().notNull(),
    reason: text().notNull(),
    outcome: text().$type<"ok" | "error">().notNull(),
    model: text().notNull(),
    provider_id: text().notNull(),
    session_id: text(),
    ...Timestamps,
  },
  (table) => [
    index("judge_decision_time_created_idx").on(table.time_created),
    index("judge_decision_verdict_idx").on(table.verdict),
    index("judge_decision_tool_idx").on(table.tool),
  ],
)
