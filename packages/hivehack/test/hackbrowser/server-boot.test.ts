import { describe, test, expect } from "bun:test"
import { Server } from "@/server/server"

describe("hackbrowser server boot", () => {
  test("server can boot and hackbrowser routes are registered", async () => {
    const s = Server.listen({ hostname: "127.0.0.1", port: 0, webUI: false })
    try {
      const base = `http://127.0.0.1:${s.port}`
      const doc = await fetch(`${base}/doc`)
      expect(doc.status).toBe(200)
      const spec = (await doc.json()) as { paths?: Record<string, unknown> }
      const paths = spec.paths ?? {}
      const hbPaths = Object.keys(paths).filter((p) => p.includes("hackbrowser"))
      expect(hbPaths.length).toBeGreaterThanOrEqual(3)
    } finally {
      s.stop()
    }
  })
})
