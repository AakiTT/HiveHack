import type { Message, SessionStatus } from "@hivehack-io/sdk/v2/client"

export const questionSubtitle = (count: number, t: (key: string) => string) => {
  if (count === 0) return ""
  return `${count} ${t(count > 1 ? "ui.common.question.other" : "ui.common.question.one")}`
}

const final = (message: Extract<Message, { role: "assistant" }>) => {
  if (!message.time.completed) return false
  if (message.error) return true
  return !!message.finish && message.finish !== "tool-calls" && message.finish !== "unknown"
}

export const sessionWorking = (input: { status?: SessionStatus; messages?: Message[] }) => {
  if (!input.status || input.status.type === "idle") return false

  const last = input.messages?.at(-1)
  if (!last) return true
  if (last.role === "user") return true

  return !final(last)
}
