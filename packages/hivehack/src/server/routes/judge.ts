import { Hono } from "hono"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import { JudgeRepo } from "../../judge/repo"
import { DEFAULT_JUDGE_PROMPT } from "../../judge"
import { errors } from "../error"
import { lazy } from "../../util/lazy"

const JudgeDecisionSchema = z.object({
  id: z.string(),
  tool: z.string(),
  args: z.record(z.string(), z.unknown()),
  verdict: z.union([z.literal("allow"), z.literal("block")]),
  reason: z.string(),
  outcome: z.union([z.literal("ok"), z.literal("error")]),
  model: z.string(),
  provider_id: z.string(),
  session_id: z.string().nullable(),
  time_created: z.number(),
  time_updated: z.number(),
})

const JudgeStatsSchema = z.object({
  total: z.number(),
  allow: z.number(),
  block: z.number(),
  ok: z.number(),
  error: z.number(),
})

export const JudgeRoutes = lazy(() =>
  new Hono()
    .get(
      "/",
      describeRoute({
        summary: "List judge decisions",
        description: "List LLM-as-judge decisions (block/allow history) with optional filtering.",
        operationId: "judge.list",
        responses: {
          200: {
            description: "Judge decision history",
            content: {
              "application/json": {
                schema: resolver(
                  z.object({
                    data: JudgeDecisionSchema.array(),
                    hasMore: z.boolean(),
                  }),
                ),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z.object({
          verdict: z.enum(["allow", "block"]).optional(),
          tool: z.string().optional(),
          since: z.coerce.number().optional(),
          search: z.string().optional(),
          limit: z.coerce.number().optional(),
          offset: z.coerce.number().optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        const result = await JudgeRepo.list(query)
        return c.json(result)
      },
    )
    .get(
      "/stats",
      describeRoute({
        summary: "Judge stats",
        description: "Aggregated allow/block counts plus judge health (ok/error outcome counts).",
        operationId: "judge.stats",
        responses: {
          200: {
            description: "Aggregated judge stats",
            content: {
              "application/json": {
                schema: resolver(JudgeStatsSchema),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator(
        "query",
        z.object({
          since: z.coerce.number().optional(),
        }),
      ),
      async (c) => {
        const query = c.req.valid("query")
        return c.json(await JudgeRepo.stats(query))
      },
    )
    .get(
      "/prompt",
      describeRoute({
        summary: "Get default judge prompt",
        description:
          "Return the built-in default LLM-as-judge gatekeeper prompt, used as the starting point when customizing judge rules.",
        operationId: "judge.defaultPrompt",
        responses: {
          200: {
            description: "Default judge prompt",
            content: {
              "application/json": {
                schema: resolver(z.object({ prompt: z.string() })),
              },
            },
          },
        },
      }),
      async (c) => c.json({ prompt: DEFAULT_JUDGE_PROMPT }),
    )
    .delete(
      "/",
      describeRoute({
        summary: "Clear judge decisions",
        description: "Delete all recorded LLM-as-judge decisions. Irreversible.",
        operationId: "judge.clear",
        responses: {
          200: {
            description: "Cleared",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      async (c) => {
        await JudgeRepo.clear()
        return c.json(true)
      },
    ),
)
