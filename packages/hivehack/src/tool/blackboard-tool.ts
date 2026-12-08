import z from "zod"
import { Tool } from "./tool"
import DESCRIPTION from "./blackboard.txt"
import { Blackboard } from "../session/blackboard"

const Kind = z.enum(["target_asset", "auth", "constraint", "verified_path", "finding", "generic"])

export const BlackboardWriteTool = Tool.define("blackboard_write", {
  description: DESCRIPTION,
  parameters: z.object({
    kind: Kind.describe("Category of the fact"),
    title: z.string().describe("Short title for the fact"),
    content: z.string().describe("Detailed content of the fact"),
  }),
  async execute(params, ctx) {
    await ctx.ask({
      permission: "blackboard_write",
      patterns: ["*"],
      always: ["*"],
      metadata: {},
    })

    const result = Blackboard.add({
      sessionID: ctx.sessionID,
      data: {
        kind: params.kind,
        title: params.title,
        content: params.content,
      },
    })

    return {
      title: `[${result.kind}] ${result.title}`,
      output: JSON.stringify(result, null, 2),
      metadata: { blackboard: result },
    }
  },
})

export const BlackboardListTool = Tool.define("blackboard_list", {
  description: "List the metadata (IDs, categories, titles, and creation times) of all blackboard facts for the current root session, without their detailed content, to save context space.",
  parameters: z.object({}),
  async execute(_params, ctx) {
    await ctx.ask({
      permission: "blackboard_read",
      patterns: ["*"],
      always: ["*"],
      metadata: {},
    })

    const items = Blackboard.get(ctx.sessionID)
    const list = items.map((item) => ({
      id: item.id,
      kind: item.kind,
      title: item.title,
      time: item.time,
    }))

    return {
      title: `${list.length} facts listed`,
      metadata: { blackboard_list: list },
      output: list.length === 0
        ? "No blackboard facts recorded yet."
        : JSON.stringify(list, null, 2),
    }
  },
})

export const BlackboardGetTool = Tool.define("blackboard_get", {
  description: "Retrieve the full detailed content of specific blackboard facts by providing their record IDs.",
  parameters: z.object({
    ids: z.array(z.string()).describe("List of blackboard record IDs to retrieve detailed content for"),
  }),
  async execute(params, ctx) {
    await ctx.ask({
      permission: "blackboard_read",
      patterns: ["*"],
      always: ["*"],
      metadata: {},
    })

    const items = Blackboard.get(ctx.sessionID)
    const results = items.filter((item) => params.ids.includes(item.id))

    return {
      title: `Retrieved ${results.length} facts`,
      metadata: { blackboard: results },
      output: results.length === 0
        ? "No matching blackboard facts found for the specified IDs."
        : JSON.stringify(results, null, 2),
    }
  },
})

export const BlackboardSearchTool = Tool.define("blackboard_search", {
  description: "Search for blackboard facts whose titles or contents contain the specified query keyword.",
  parameters: z.object({
    query: z.string().describe("Search keyword to filter blackboard entries by title or content"),
  }),
  async execute(params, ctx) {
    await ctx.ask({
      permission: "blackboard_read",
      patterns: ["*"],
      always: ["*"],
      metadata: {},
    })

    const items = Blackboard.get(ctx.sessionID)
    const queryLower = params.query.toLowerCase()
    const results = items.filter(
      (item) =>
        item.title.toLowerCase().includes(queryLower) ||
        item.content.toLowerCase().includes(queryLower),
    )

    return {
      title: `Found ${results.length} facts matching query`,
      metadata: { blackboard_search: results },
      output: results.length === 0
        ? `No blackboard facts found matching query: "${params.query}"`
        : JSON.stringify(results, null, 2),
    }
  },
})
