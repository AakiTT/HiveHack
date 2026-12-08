import { describe, expect, mock, test } from "bun:test"
import { Instance } from "../../src/project/instance"
import { Session } from "../../src/session"
import { SessionStatus } from "../../src/session/status"
import { PromptQueue } from "../../src/session/prompt-queue"
import { Database, eq } from "../../src/storage/db"
import { UserPromptQueueTable } from "../../src/session/session.sql"
import { tmpdir } from "../fixture/fixture"

function item(label: string, mode: "normal" | "shell" = "normal"): Omit<
  Parameters<typeof PromptQueue.enqueue>[0],
  "sessionID"
> {
  return {
    label,
    mode,
    parts: [{ type: "text", text: label }],
  }
}

async function flush() {
  await new Promise((resolve) => queueMicrotask(resolve))
  await new Promise((resolve) => setTimeout(resolve, 50))
}

function mockSessionPrompt(handlers: {
  prompt?: (sessionID: string) => Promise<void>
  command?: (sessionID: string) => Promise<void>
  shell?: (sessionID: string) => Promise<void>
}) {
  mock.module("../../src/session/prompt", () => ({
    SessionPrompt: {
      prompt: async (input: { sessionID: string }) => {
        SessionStatus.set(input.sessionID, { type: "busy" })
        await handlers.prompt?.(input.sessionID)
      },
      command: async (input: { sessionID: string }) => {
        SessionStatus.set(input.sessionID, { type: "busy" })
        await handlers.command?.(input.sessionID)
      },
      shell: async (input: { sessionID: string }) => {
        SessionStatus.set(input.sessionID, { type: "busy" })
        await handlers.shell?.(input.sessionID)
      },
    },
  }))
}

describe("session.prompt-queue", () => {
  test("enqueue adds item to pending list", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("hello") })
        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(1)
        expect(snapshot.items[0].label).toBe("hello")
        expect(snapshot.items[0].mode).toBe("normal")
        expect(snapshot.inflight).toBe(0)

        await Session.remove(session.id)
      },
    })
  })

  test("list orders items by enqueue position", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("first") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("second") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("third") })

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items.map((i) => i.label)).toEqual(["first", "second", "third"])

        await Session.remove(session.id)
      },
    })
  })

  test("remove deletes a pending item", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("a") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("b") })
        const before = PromptQueue.list(session.id)
        const id = before.items[0].id

        const ok = PromptQueue.remove(session.id, id)
        expect(ok).toBe(true)

        const after = PromptQueue.list(session.id)
        expect(after.items.map((i) => i.label)).toEqual(["b"])

        const noop = PromptQueue.remove(session.id, id)
        expect(noop).toBe(false)

        await Session.remove(session.id)
      },
    })
  })

  test("prioritize moves item to front", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("a") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("b") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("c") })
        const before = PromptQueue.list(session.id)
        const lastID = before.items[2].id

        const ok = PromptQueue.prioritize(session.id, lastID)
        expect(ok).toBe(true)

        const after = PromptQueue.list(session.id)
        expect(after.items[0].id).toBe(lastID)
        expect(after.items.map((i) => i.label)).toEqual(["c", "a", "b"])

        await Session.remove(session.id)
      },
    })
  })

  test("dequeue skips when session is not idle", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("blocked") })
        await flush()

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(1)
        expect(snapshot.inflight).toBe(0)

        await Session.remove(session.id)
      },
    })
  })

  test("dequeue processes first pending item when idle", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("first") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("second") })

        mockSessionPrompt({})
        SessionStatus.set(session.id, { type: "idle" })
        await PromptQueue.dequeue(session.id)
        await flush()

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(1)
        expect(snapshot.items[0].label).toBe("second")

        await Session.remove(session.id)
      },
    })
  })

  test("failed dispatch retries and moves item to back", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("will-fail") })
        PromptQueue.enqueue({ sessionID: session.id, ...item("next") })
        await flush()

        mockSessionPrompt({ prompt: () => Promise.reject(new Error("boom")) })
        SessionStatus.set(session.id, { type: "idle" })
        await PromptQueue.dequeue(session.id)
        await flush()

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(2)
        expect(snapshot.items[0].label).toBe("next")
        expect(snapshot.items[1].label).toBe("will-fail")

        const row = Database.use((db) =>
          db.select().from(UserPromptQueueTable).where(eq(UserPromptQueueTable.session_id, session.id)).get(),
        )
        expect(row?.attempt).toBe(1)
        expect(row?.status).toBe("pending")
        expect(row?.error).toInclude("boom")

        await Session.remove(session.id)
      },
    })
  })

  test("failed dispatch is removed after max attempts", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("dies") })
        await flush()

        mockSessionPrompt({ prompt: () => Promise.reject(new Error("boom")) })
        for (let i = 0; i < PromptQueue.MAX_ATTEMPTS; i++) {
          SessionStatus.set(session.id, { type: "idle" })
          await PromptQueue.dequeue(session.id)
          await flush()
        }

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(0)
        expect(snapshot.inflight).toBe(0)

        await Session.remove(session.id)
      },
    })
  })

  test("shell queue item requires agent", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("no-agent-shell", "shell") })
        await flush()

        queueMicrotask(() => SessionStatus.set(session.id, { type: "busy" }))
        SessionStatus.set(session.id, { type: "idle" })
        await PromptQueue.dequeue(session.id)
        await flush()

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(1)
        const row = Database.use((db) =>
          db.select().from(UserPromptQueueTable).where(eq(UserPromptQueueTable.session_id, session.id)).get(),
        )
        expect(row?.attempt).toBe(1)
        expect(row?.error).toInclude("missing agent")

        await Session.remove(session.id)
      },
    })
  })

  test("queue persists across database reset", async () => {
    await using tmp = await tmpdir()
    await Instance.provide({
      directory: tmp.path,
      fn: async () => {
        const session = await Session.create({})
        SessionStatus.set(session.id, { type: "busy" })

        PromptQueue.enqueue({ sessionID: session.id, ...item("survivor") })
        await flush()

        Database.Client.reset()
        Database.Client()

        const snapshot = PromptQueue.list(session.id)
        expect(snapshot.items).toHaveLength(1)
        expect(snapshot.items[0].label).toBe("survivor")

        await Session.remove(session.id)
      },
    })
  })
})
