import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "fs"
import { tmpdir } from "os"
import { join } from "path"

// Isolate data dir and inject the judge config exactly like a user enabling the
// toggle would (global config merged into Config.get()).
const dataDir = mkdtempSync(join(tmpdir(), "hivehack-judge-"))
process.env.XDG_DATA_HOME = dataDir
process.env.HIVEHACK_CONFIG_CONTENT = JSON.stringify({ llm_judge: { enabled: true, fail_open: true } })

import { Judge } from "../src/judge"
import { JudgeRepo } from "../src/judge/repo"
import { Config } from "../src/config/config"
import { Instance } from "../src/project/instance"

const cwd = process.cwd()

describe("Judge.check end-to-end", () => {
  test("updateGlobal persists llm_judge and Config.get() merges it", async () => {
    await Instance.provide({ directory: cwd, fn: async () => {
      await Config.updateGlobal({ llm_judge: { enabled: true, fail_open: true } })
      const cfg = await Config.get()
      expect(cfg.llm_judge?.enabled).toBe(true)
    }})
  })

  test("check records a decision even when the judge model fails (fail-open)", async () => {
    await Instance.provide({ directory: cwd, fn: async () => {
      await Config.updateGlobal({ llm_judge: { enabled: true, fail_open: true } })
      const verdict = await Judge.check({
        tool: "bash",
        args: { command: "rm -rf /tmp/x" },
        providerID: "anthropic",
        abort: new AbortController().signal,
      })
      // No API key in this environment -> judge errors -> fail-open allow.
      expect(verdict.allowed).toBe(true)

      const stats = await JudgeRepo.stats()
      expect(stats.total).toBe(1)
      expect(stats.allow).toBe(1)
      expect(stats.error).toBe(1)

      const list = await JudgeRepo.list({})
      expect(list.data).toHaveLength(1)
      expect(list.data[0]!.tool).toBe("bash")
      expect(list.data[0]!.verdict).toBe("allow")
      expect(list.data[0]!.outcome).toBe("error")
    }})
  })
})
