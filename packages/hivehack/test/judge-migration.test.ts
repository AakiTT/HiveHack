import { describe, expect, test } from "bun:test"
import { Database as BunDatabase } from "bun:sqlite"
import { drizzle } from "drizzle-orm/bun-sqlite"
import { desc } from "drizzle-orm"
import { readdirSync, readFileSync } from "fs"
import { fileURLToPath, URL } from "url"
import { JudgeDecisionTable } from "../src/judge/judge.sql"

const MIGRATION_FILE = fileURLToPath(new URL("../migration/20261006120000_judge_decision/migration.sql", import.meta.url))
const MIGRATION_DIR = fileURLToPath(new URL("../migration", import.meta.url))

describe("judge_decision schema", () => {
  test("migration.sql creates a table matching the drizzle schema", () => {
    const sqlite = new BunDatabase(":memory:")
    const text = readFileSync(MIGRATION_FILE, "utf-8")
    for (const statement of text
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean)) {
      sqlite.run(statement)
    }

    const db = drizzle({ client: sqlite, schema: { JudgeDecisionTable } })
    const now = Date.now()
    db.insert(JudgeDecisionTable)
      .values({
        id: "jud_test",
        tool: "bash",
        args: { command: "whoami" },
        verdict: "allow",
        reason: "",
        outcome: "ok",
        model: "test/small",
        provider_id: "test",
        session_id: null,
        time_created: now,
        time_updated: now,
      })
      .run()

    const rows = db.select().from(JudgeDecisionTable).orderBy(desc(JudgeDecisionTable.time_created)).all()
    expect(rows).toHaveLength(1)
    expect(rows[0]!.tool).toBe("bash")
    expect(rows[0]!.verdict).toBe("allow")
    expect(rows[0]!.args).toEqual({ command: "whoami" })
    sqlite.close()
  })

  test("migration timestamps are sortable (YYYYMMDDHHmmss prefixes)", () => {
    const dirs = readdirSync(MIGRATION_DIR, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
    expect([...dirs].sort()).toEqual(dirs)
  })
})
