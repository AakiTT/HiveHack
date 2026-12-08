import { Hono } from "hono"
import { describeRoute, resolver, validator } from "hono-openapi"
import { streamSSE } from "hono/streaming"
import z from "zod"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Instance } from "../../project/instance"
import { Log } from "../../util/log"
import { lazy } from "../../util/lazy"
import { Config } from "../../config/config"
import { Schedule } from "../../schedule/schedule"
import { errors } from "../error"

const log = Log.create({ service: "server" })

export const GlobalDisposedEvent = BusEvent.define("global.disposed", z.object({}))

export const GlobalRoutes = lazy(() =>
  new Hono()
    .get(
      "/health",
      describeRoute({
        summary: "Get health",
        description: "Get health information about the HiveHack server.",
        operationId: "global.health",
        responses: {
          200: {
            description: "Health information",
            content: {
              "application/json": {
                schema: resolver(z.object({ healthy: z.literal(true) })),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json({ healthy: true })
      },
    )
    .get(
      "/event",
      describeRoute({
        summary: "Get global events",
        description: "Subscribe to global events from the HiveHack system using server-sent events.",
        operationId: "global.event",
        responses: {
          200: {
            description: "Event stream",
            content: {
              "text/event-stream": {
                schema: resolver(
                  z
                    .object({
                      directory: z.string(),
                      payload: BusEvent.payloads(),
                    })
                    .meta({
                      ref: "GlobalEvent",
                    }),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        log.info("global event connected")
        c.header("Cache-Control", "no-cache, no-transform")
        c.header("X-Accel-Buffering", "no")
        c.header("Connection", "keep-alive")
        return streamSSE(c, async (stream) => {
          // Flush ~32KB padding to push through proxy buffers (Cloudflare tunnel, Nginx, etc.)
          for (let i = 0; i < 8; i++) await stream.write(`: ${" ".repeat(4000)}\n`)
          await stream.writeSSE({
            data: JSON.stringify({
              payload: {
                type: "server.connected",
                properties: {},
              },
            }),
          })
          async function handler(event: any) {
            await stream.writeSSE({
              data: JSON.stringify(event),
            })
          }
          GlobalBus.on("event", handler)

          // Send heartbeat every 30s to prevent WKWebView timeout (60s default)
          const heartbeat = setInterval(() => {
            stream.writeSSE({
              data: JSON.stringify({
                payload: {
                  type: "server.heartbeat",
                  properties: {},
                },
              }),
            })
          }, 30000)

          await new Promise<void>((resolve) => {
            stream.onAbort(() => {
              clearInterval(heartbeat)
              GlobalBus.off("event", handler)
              resolve()
              log.info("global event disconnected")
            })
          })
        })
      },
    )
    .get(
      "/event/poll",
      describeRoute({
        summary: "Poll global events",
        description:
          "Long-poll for global events. Returns collected events as JSON array. Use when SSE streaming is unavailable (e.g. behind Cloudflare tunnel).",
        operationId: "global.event.poll",
        responses: {
          200: {
            description: "Collected events",
            content: {
              "application/json": {
                schema: resolver(
                  z.array(
                    z.object({
                      directory: z.string().optional(),
                      payload: BusEvent.payloads(),
                    }),
                  ),
                ),
              },
            },
          },
        },
      }),
      async (c) => {
        const events: Array<{ directory?: string; payload: unknown }> = []
        const handler = (event: any) => events.push(event)
        GlobalBus.on("event", handler)
        try {
          // Wait up to 5s, resolve early once events arrive
          await new Promise<void>((resolve) => {
            const check = setInterval(() => {
              if (events.length > 0) {
                clearInterval(check)
                clearTimeout(timeout)
                resolve()
              }
            }, 100)
            const timeout = setTimeout(() => {
              clearInterval(check)
              resolve()
            }, 5000)
          })
        } finally {
          GlobalBus.off("event", handler)
        }
        return c.json(events)
      },
    )
    .get(
      "/config",
      describeRoute({
        summary: "Get global configuration",
        description: "Retrieve the current global HiveHack configuration settings and preferences.",
        operationId: "global.config.get",
        responses: {
          200: {
            description: "Get global config info",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
        },
      }),
      async (c) => {
        return c.json(await Config.getGlobal())
      },
    )
    .patch(
      "/config",
      describeRoute({
        summary: "Update global configuration",
        description: "Update global HiveHack configuration settings and preferences.",
        operationId: "global.config.update",
        responses: {
          200: {
            description: "Successfully updated global config",
            content: {
              "application/json": {
                schema: resolver(Config.Info),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Config.Info),
      async (c) => {
        const config = c.req.valid("json")
        const next = await Config.updateGlobal(config)
        return c.json(next)
      },
    )
    .get(
      "/workflows",
      describeRoute({
        summary: "List workflows",
        description: "List all configured workflow prompt sequences.",
        operationId: "global.workflows.list",
        responses: {
          200: {
            description: "Workflows",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), Config.Workflow)),
              },
            },
          },
        },
      }),
      async (c) => c.json((await Config.getGlobal()).workflows ?? {}),
    )
    .get(
      "/workflows/:id",
      describeRoute({
        summary: "Get workflow",
        description: "Get a single workflow by ID.",
        operationId: "global.workflows.get",
        responses: {
          200: {
            description: "Workflow",
            content: {
              "application/json": {
                schema: resolver(Config.Workflow),
              },
            },
          },
          ...errors(404),
        },
      }),
      async (c) => {
        const workflow = (await Config.getGlobal()).workflows?.[c.req.param("id")]
        if (!workflow) return c.json({ message: "Workflow not found" }, 404)
        return c.json(workflow)
      },
    )
    .post(
      "/workflows/:id",
      describeRoute({
        summary: "Create or update workflow",
        description: "Create or update a workflow prompt sequence.",
        operationId: "global.workflows.set",
        responses: {
          200: {
            description: "Updated workflows",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), Config.Workflow)),
              },
            },
          },
          ...errors(400),
        },
      }),
      validator("json", Config.Workflow),
      async (c) => {
        const id = c.req.param("id")
        const workflow = c.req.valid("json")
        const next = await Config.updateGlobal({ workflows: { [id]: workflow } })
        return c.json(next.workflows ?? {})
      },
    )
    .delete(
      "/workflows/:id",
      describeRoute({
        summary: "Delete workflow",
        description: "Delete a workflow prompt sequence by ID.",
        operationId: "global.workflows.delete",
        responses: {
          200: {
            description: "Updated workflows",
            content: {
              "application/json": {
                schema: resolver(z.record(z.string(), Config.Workflow)),
              },
            },
          },
          ...errors(404),
        },
      }),
      async (c) => {
        const id = c.req.param("id")
        const current = await Config.getGlobal()
        const workflows = { ...(current.workflows ?? {}) }
        if (!workflows[id]) return c.json({ message: "Workflow not found" }, 404)
        delete workflows[id]
        const next = await Config.updateGlobal({ workflows }, { replaceKeys: ["workflows"] })
        return c.json(next.workflows ?? {})
      },
    )
    .get(
      "/schedule",
      describeRoute({
        summary: "List scheduled tasks",
        description: "List all scheduled (timed) tasks.",
        operationId: "global.schedule.list",
        responses: {
          200: {
            description: "Scheduled tasks",
            content: { "application/json": { schema: resolver(Schedule.Info.array()) } },
          },
        },
      }),
      async (c) => c.json(await Schedule.list()),
    )
    .post(
      "/schedule",
      describeRoute({
        summary: "Create scheduled task",
        description: "Create a new scheduled (timed) task.",
        operationId: "global.schedule.create",
        responses: {
          200: {
            description: "Created",
            content: { "application/json": { schema: resolver(Schedule.Info) } },
          },
          ...errors(400),
        },
      }),
      validator("json", Schedule.CreateInput),
      async (c) => c.json(await Schedule.create(c.req.valid("json"))),
    )
    .patch(
      "/schedule/:id",
      describeRoute({
        summary: "Update scheduled task",
        description: "Update an existing scheduled task.",
        operationId: "global.schedule.update",
        responses: {
          200: {
            description: "Updated",
            content: { "application/json": { schema: resolver(Schedule.Info) } },
          },
          ...errors(400, 404),
        },
      }),
      validator("param", z.object({ id: z.string() })),
      validator("json", Schedule.UpdateInput),
      async (c) => {
        const next = await Schedule.update(c.req.valid("param").id, c.req.valid("json"))
        if (!next) return c.json({ errors: [{ message: "Scheduled task not found" }] }, 404)
        return c.json(next)
      },
    )
    .post(
      "/schedule/:id/run",
      describeRoute({
        summary: "Run scheduled task now",
        description: "Trigger a scheduled task immediately.",
        operationId: "global.schedule.run",
        responses: {
          200: {
            description: "Triggered",
            content: { "application/json": { schema: resolver(Schedule.Info) } },
          },
          ...errors(404),
        },
      }),
      validator("param", z.object({ id: z.string() })),
      async (c) => {
        const next = await Schedule.runNow(c.req.valid("param").id)
        if (!next) return c.json({ errors: [{ message: "Scheduled task not found" }] }, 404)
        return c.json(next)
      },
    )
    .delete(
      "/schedule/:id",
      describeRoute({
        summary: "Delete scheduled task",
        description: "Delete a scheduled task.",
        operationId: "global.schedule.delete",
        responses: {
          200: {
            description: "Deleted",
            content: { "application/json": { schema: resolver(z.boolean()) } },
          },
        },
      }),
      validator("param", z.object({ id: z.string() })),
      async (c) => {
        await Schedule.remove(c.req.valid("param").id)
        return c.json(true)
      },
    )
    .post(
      "/dispose",
      describeRoute({
        summary: "Dispose instance",
        description: "Clean up and dispose all HiveHack instances, releasing all resources.",
        operationId: "global.dispose",
        responses: {
          200: {
            description: "Global disposed",
            content: {
              "application/json": {
                schema: resolver(z.boolean()),
              },
            },
          },
        },
      }),
      async (c) => {
        await Instance.disposeAll()
        GlobalBus.emit("event", {
          directory: "global",
          payload: {
            type: GlobalDisposedEvent.type,
            properties: {},
          },
        })
        return c.json(true)
      },
    ),
)
