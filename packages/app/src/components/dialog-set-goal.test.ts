import { describe, expect, test } from "bun:test"
import { buildGoalContextText } from "./dialog-set-goal-helpers"

describe("buildGoalContextText", () => {
  test("wraps the goal text in a goal tag with goal_complete instructions", () => {
    const text = buildGoalContextText("Audit the login flow")
    expect(text).toBe(
      [
        "<goal>",
        "The user set the following goal for this conversation. Keep working towards it.",
        "Only call the goal_complete tool when EVERY requirement of the goal has been verifiably achieved.",
        "Do not call it merely because you produced a report, summary, or deliverable, and do not call it if any",
        "part is unmet, failed, out of scope, or uncertain. In that case keep working, or state plainly what still",
        "remains. When the goal is fully and demonstrably achieved, call goal_complete once with a short summary",
        "that cites the concrete evidence for each requirement.",
        "Audit the login flow",
        "</goal>",
      ].join("\n"),
    )
  })

  test("keeps multi-line goals intact", () => {
    const text = buildGoalContextText("line1\nline2")
    expect(text).toContain("line1\nline2")
  })
})
