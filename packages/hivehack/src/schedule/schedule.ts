import z from "zod"
import { Log } from "../util/log"
import { Storage } from "@/storage/storage"
import { Scheduler } from "@/scheduler"

export namespace Schedule {
  const log = Log.create({ service: "schedule" })

  const TICK_MS = 30_000

  export const Info = z
    .object({
      id: z.string(),
      name: z.string(),
      prompt: z.string(),
      directory: z.string(),
      agent: z.string().optional(),
      model: z
        .object({
          providerID: z.string(),
          modelID: z.string(),
        })
        .optional(),
      minMessages: z.number().int().min(0).optional(),
      type: z.enum(["once", "interval", "daily"]),
      runAt: z.number().optional(),
      intervalMinutes: z.number().int().min(1).optional(),
      dailyTime: z.string().optional(),
      enabled: z.boolean(),
      nextRun: z.number(),
      lastRun: z.number().optional(),
      lastSessionID: z.string().optional(),
      lastError: z.string().optional(),
      runCount: z.number().int().min(0),
      createdAt: z.number(),
    })
    .meta({ ref: "ScheduledTask" })
  export type Info = z.output<typeof Info>

  export const CreateInput = z.object({
    name: z.string().min(1),
    prompt: z.string().min(1),
    directory: z.string().min(1),
    agent: z.string().optional(),
    model: Info.shape.model,
    minMessages: z.number().int().min(0).optional(),
    type: z.enum(["once", "interval", "daily"]),
    runAt: z.number().optional(),
    intervalMinutes: z.number().int().min(1).optional(),
    dailyTime: z.string().regex(/^\d{1,2}:\d{2}$/).optional(),
    enabled: z.boolean().optional(),
  })
  export type CreateInput = z.infer<typeof CreateInput>

  export const UpdateInput = CreateInput.partial().extend({ enabled: z.boolean().optional() })
  export type UpdateInput = z.infer<typeof UpdateInput>

  const running = new Set<string>()

  export function computeNextRun(input: Pick<Info, "type" | "runAt" | "intervalMinutes" | "dailyTime">, from = Date.now()): number {
    if (input.type === "once") return input.runAt ?? from
    if (input.type === "interval") return from + (input.intervalMinutes ?? 60) * 60_000
    // daily
    const [h, m] = (input.dailyTime ?? "09:00").split(":").map((x) => parseInt(x, 10))
    const next = new Date(from)
    next.setHours(h, m, 0, 0)
    if (next.getTime() <= from) next.setDate(next.getDate() + 1)
    return next.getTime()
  }

  export async function list(): Promise<Info[]> {
    const keys = await Storage.list(["schedule"])
    const items = await Promise.all(
      keys.map((key) => Storage.read<Info>(key).catch(() => undefined)),
    )
    return items.filter((x): x is Info => !!x).sort((a, b) => a.createdAt - b.createdAt)
  }

  export async function get(id: string): Promise<Info | undefined> {
    return Storage.read<Info>(["schedule", id]).catch(() => undefined)
  }

  export async function create(input: CreateInput): Promise<Info> {
    const now = Date.now()
    const info: Info = {
      id: crypto.randomUUID(),
      name: input.name,
      prompt: input.prompt,
      directory: input.directory,
      agent: input.agent,
      model: input.model,
      minMessages: input.minMessages,
      type: input.type,
      runAt: input.runAt,
      intervalMinutes: input.intervalMinutes,
      dailyTime: input.dailyTime,
      enabled: input.enabled ?? true,
      nextRun: computeNextRun(input, now),
      runCount: 0,
      createdAt: now,
    }
    await Storage.write(["schedule", info.id], info)
    log.info("created", { id: info.id, type: info.type, nextRun: info.nextRun })
    return info
  }

  export async function update(id: string, patch: UpdateInput): Promise<Info | undefined> {
    const current = await get(id)
    if (!current) return undefined
    const next: Info = { ...current, ...patch }
    // Recompute nextRun if scheduling fields or enabled changed
    const reschedule =
      patch.type !== undefined ||
      patch.runAt !== undefined ||
      patch.intervalMinutes !== undefined ||
      patch.dailyTime !== undefined ||
      (patch.enabled === true && current.enabled === false)
    if (reschedule) next.nextRun = computeNextRun(next, Date.now())
    await Storage.write(["schedule", id], next)
    return next
  }

  export async function remove(id: string): Promise<void> {
    await Storage.remove(["schedule", id])
    running.delete(id)
  }

  async function execute(info: Info): Promise<string> {
    const { Instance } = await import("@/project/instance")
    const { Session } = await import("@/session")
    const { SessionPrompt } = await import("@/session/prompt")
    const { InstanceBootstrap } = await import("@/project/bootstrap")

    return Instance.provide({
      directory: info.directory,
      init: InstanceBootstrap,
      async fn() {
        const session = await Session.create({ title: info.name })
        const parts = await SessionPrompt.resolvePromptParts(info.prompt)
        void SessionPrompt.prompt({
          sessionID: session.id,
          ...(info.model ? { model: info.model } : {}),
          ...(info.agent ? { agent: info.agent } : {}),
          ...(info.minMessages && info.minMessages > 0 ? { minMessages: info.minMessages } : {}),
          parts,
        }).catch((err) => log.error("prompt failed", { id: info.id, error: err }))
        return session.id
      },
    })
  }

  export async function runNow(id: string): Promise<Info | undefined> {
    const info = await get(id)
    if (!info) return undefined
    return fire(info)
  }

  async function fire(info: Info): Promise<Info> {
    if (running.has(info.id)) return info
    running.add(info.id)
    const now = Date.now()
    const next: Info = { ...info, lastRun: now, runCount: info.runCount + 1, lastError: undefined }
    try {
      next.lastSessionID = await execute(info)
      log.info("fired", { id: info.id, session: next.lastSessionID })
    } catch (err) {
      next.lastError = err instanceof Error ? err.message : String(err)
      log.error("fire failed", { id: info.id, error: next.lastError })
    } finally {
      running.delete(info.id)
    }
    if (info.type === "once") {
      next.enabled = false
    } else {
      next.nextRun = computeNextRun(next, now)
    }
    await Storage.write(["schedule", info.id], next).catch(() => {})
    return next
  }

  async function tick() {
    const now = Date.now()
    const items = await list()
    for (const info of items) {
      if (!info.enabled) continue
      if (info.nextRun > now) continue
      if (running.has(info.id)) continue
      await fire(info)
    }
  }

  export function init() {
    Scheduler.register({
      id: "schedule.tick",
      interval: TICK_MS,
      run: tick,
      scope: "global",
    })
  }
}
