import { describe, expect, test } from "bun:test"
import type { Message } from "@hivehack-io/sdk/v2/client"
import { sessionWorking } from "./session-prompt-helpers"

const user = (id: string): Message => ({
  id,
  sessionID: "ses_1",
  role: "user",
  time: { created: 1 },
  agent: "build",
  model: { providerID: "test", modelID: "test" },
})

const assistant = (id: string, input?: Partial<Extract<Message, { role: "assistant" }>>): Message => ({
  id,
  sessionID: "ses_1",
  role: "assistant",
  time: { created: 2 },
  parentID: "msg_1",
  modelID: "test",
  providerID: "test",
  mode: "build",
  agent: "build",
  path: { cwd: "/tmp", root: "/tmp" },
  cost: 0,
  tokens: {
    input: 0,
    output: 0,
    reasoning: 0,
    cache: { read: 0, write: 0 },
  },
  ...input,
})

describe("sessionWorking", () => {
  test("returns false for idle status", () => {
    expect(sessionWorking({ status: { type: "idle" }, messages: [user("msg_1")] })).toBe(false)
  })

  test("keeps active status while latest message is user", () => {
    expect(sessionWorking({ status: { type: "busy" }, messages: [user("msg_1")] })).toBe(true)
  })

  test("ignores stale active status after final assistant message", () => {
    expect(
      sessionWorking({
        status: { type: "busy" },
        messages: [user("msg_1"), assistant("msg_2", { time: { created: 2, completed: 3 }, finish: "stop" })],
      }),
    ).toBe(false)
  })

  test("keeps active status for unfinished tool-call assistant message", () => {
    expect(
      sessionWorking({
        status: { type: "busy" },
        messages: [user("msg_1"), assistant("msg_2", { time: { created: 2, completed: 3 }, finish: "tool-calls" })],
      }),
    ).toBe(true)
  })

  test("ignores stale active status after assistant error completes", () => {
    expect(
      sessionWorking({
        status: { type: "retry", attempt: 1, message: "rate limited", next: 4 },
        messages: [
          user("msg_1"),
          assistant("msg_2", {
            time: { created: 2, completed: 3 },
            error: { name: "UnknownError", data: { message: "failed" } },
          }),
        ],
      }),
    ).toBe(false)
  })
})
