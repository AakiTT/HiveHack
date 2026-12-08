import { describe, test, expect } from "bun:test"

describe("hackbrowser smoke", () => {
  test("tool module exports hackbrowser", async () => {
    const mod = await import("@/tool/hackbrowser")
    expect(mod).toBeDefined()
    const keys = Object.keys(mod)
    expect(keys.length).toBeGreaterThan(0)
  })

  test("launcher module loads", async () => {
    const mod = await import("@/tool/hackbrowser-launcher")
    expect(mod).toBeDefined()
  })

  test("status module exports namespace", async () => {
    const mod = await import("@/session/hackbrowser-status")
    expect(mod).toBeDefined()
    expect(mod.HackbrowserStatus).toBeDefined()
  })

  test("worker ipc types module loads", async () => {
    const mod = await import("@/hackbrowser-subprocess/worker-ipc")
    expect(mod).toBeDefined()
  })

  test("registry module loads without error", async () => {
    const mod = await import("@/tool/registry")
    expect(mod).toBeDefined()
  })
})
