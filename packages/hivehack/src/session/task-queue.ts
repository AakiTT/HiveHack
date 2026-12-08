// Task concurrency limiter — prevents LLM rate-limiting when many subagent
// tasks are dispatched simultaneously (e.g. batch task creation).
//
// Tasks that exceed the configured max_task_concurrency enter a FIFO queue
// and their session status is reported as "queued" until a slot opens.

import { Log } from "../util/log"
import { Config } from "../config/config"
import { SessionStatus } from "./status"

const log = Log.create({ service: "task-queue" })

const DEFAULT_MAX_CONCURRENCY = 25

let running = 0
const queue: Array<{ resolve: () => void; sessionID: string }> = []

let overrideMax: number | undefined

/**
 * Override the max concurrency at runtime (called from settings API).
 */
export function setMaxTaskConcurrency(value: number) {
  overrideMax = Math.max(1, Math.min(50, value))
  log.info("max task concurrency updated", { max: overrideMax })
}

function maxConcurrency(): number {
  if (overrideMax !== undefined) return overrideMax
  return cachedMaxConcurrency
}

let cachedMaxConcurrency = DEFAULT_MAX_CONCURRENCY

async function refreshMaxConcurrency() {
  try {
    const config = await Config.get()
    cachedMaxConcurrency = config?.experimental?.max_task_concurrency ?? DEFAULT_MAX_CONCURRENCY
  } catch {
    // keep default
  }
}

/**
 * Acquire a task execution slot. If the concurrency limit is reached,
 * the returned promise won't resolve until a slot opens.
 * Emits a "session.status" event with type "queued" while waiting.
 */
export async function acquireTaskSlot(sessionID: string): Promise<void> {
  await refreshMaxConcurrency()
  const max = maxConcurrency()
  if (running < max) {
    running++
    log.info("task slot acquired immediately", { sessionID, running, max })
    return
  }

  // Emit queued status so the UI shows "等待中"
  log.info("task queued", { sessionID, running, max, queueLength: queue.length })
  try {
    SessionStatus.set(sessionID, { type: "queued" })
  } catch (e) {
    log.warn("failed to set queued status", { error: String(e) })
  }

  await new Promise<void>((resolve) => {
    queue.push({ resolve, sessionID })
  })
  running++
  log.info("task slot acquired from queue", { sessionID, running, max })
}

/**
 * Release a task execution slot. If tasks are queued, the next one starts.
 */
export function releaseTaskSlot(sessionID: string): void {
  running = Math.max(0, running - 1)
  const next = queue.shift()
  if (next) {
    log.info("dequeuing next task", { nextSessionID: next.sessionID, remaining: queue.length })
    next.resolve()
  }
  log.info("task slot released", { sessionID, running, queueLength: queue.length })
}

/**
 * Get current queue stats.
 */
export function taskQueueStats() {
  return { running, queued: queue.length, max: maxConcurrency() }
}
