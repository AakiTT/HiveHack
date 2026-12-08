import z from "zod"
import { Tool } from "./tool"
import { Goal } from "@/session/goal"

export const GoalCompleteTool = Tool.define("goal_complete", {
  description:
    "Report that the session goal has been fully achieved. " +
    "Only call this when the conversation carries a <goal> marker and EVERY requirement of that goal has been " +
    "verifiably met. Producing a report or deliverable is not by itself completion. If any part is unmet, " +
    "failed, out of scope, or uncertain, do NOT call this tool — keep working instead. " +
    "Call it at most once, with a summary that cites the concrete evidence for each requirement. " +
    "If no goal is set for this conversation, do not call this tool.",
  parameters: z.object({
    summary: z
      .string()
      .describe("One short paragraph describing what was accomplished and the key outcome"),
  }),
  async execute(params, ctx) {
    Goal.complete(ctx.sessionID, params.summary)
    return {
      title: "Goal completed",
      output:
        "Goal completion reported to the user for confirmation. " +
        "Wrap up cleanly, but stay available in case the user says the goal is not actually met yet.",
      metadata: {
        summary: params.summary,
      },
    }
  },
})
