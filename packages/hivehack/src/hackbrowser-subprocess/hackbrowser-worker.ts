#!/usr/bin/env node
// Hackbrowser worker 鈥?runs as a subprocess of the main hivehack binary.
// Receives a WorkerOptions payload via stdin, calls runCrawl, and streams
// log records, CSEvents, and the final result back to the parent via stdout.
//
// Transport: UTF-8 JSON lines (one object per line) on stdin/stdout.
// The parent writes { type: "start", options } once, then optionally
// { type: "abort" }. This process writes log/event/result/error lines.
//
// Why a separate process: Bun compiled binaries resolve all external module
// references at startup. Playwright as an external dep 鈫?startup crash when
// playwright is not installed. Moving hackbrowser here removes playwright
// from the main hivehack binary's module graph entirely.

import { createAnthropic } from "@ai-sdk/anthropic"
import { createOpenAI } from "@ai-sdk/openai"
import { createOpenAICompatible } from "@ai-sdk/openai-compatible"
import type { LanguageModel } from "ai"
import { runCrawl, isPaused, killPaused } from "@hivehack-io/hackbrowser/api"
import type { CrawlOptions, LogRecord, CSEvent } from "@hivehack-io/hackbrowser/api"
import type { ParentMessage, WorkerMessage, WorkerOptions, ModelDescriptor } from "./worker-ipc"
import readline from "readline"

// ============================================================
// IPC helpers
// ============================================================

function send(msg: WorkerMessage): void {
  process.stdout.write(JSON.stringify(msg) + "\n")
}

// ============================================================
// Model reconstruction from ModelDescriptor
// ============================================================

function createModelFromDescriptor(desc: ModelDescriptor): LanguageModel {
  if (desc.npm?.includes("anthropic")) {
    const opts: Record<string, unknown> = {}
    if (desc.apiKey) opts.apiKey = desc.apiKey
    if (desc.baseURL) opts.baseURL = desc.baseURL
    if (desc.headers) opts.headers = desc.headers
    return createAnthropic(opts as Parameters<typeof createAnthropic>[0])(desc.modelApiId)
  }

  if (desc.npm === "@ai-sdk/openai") {
    const opts: Record<string, unknown> = {}
    if (desc.apiKey) opts.apiKey = desc.apiKey
    if (desc.baseURL) opts.baseURL = desc.baseURL
    if (desc.headers) opts.headers = desc.headers
    return createOpenAI(opts as Parameters<typeof createOpenAI>[0])(desc.modelApiId)
  }

  // openai-compatible, openrouter, azure, mistral, groq, deepinfra, cerebras,
  // cohere, togetherai, perplexity, vercel, gateway, gitlab, xai, etc. 鈥?  // all expose OpenAI-compatible endpoints.
  return createOpenAICompatible({
    name: "hackbrowser-provider",
    apiKey: desc.apiKey ?? "",
    baseURL: desc.baseURL ?? "https://api.openai.com/v1",
    headers: desc.headers,
  }).languageModel(desc.modelApiId)
}

// ============================================================
// CrawlOptions builder from WorkerOptions
// ============================================================

function buildCrawlOptions(opts: WorkerOptions, signal: AbortSignal, pauseKey: string): CrawlOptions {
  const logSink = (rec: LogRecord) => {
    send({
      type: "log",
      level: rec.level.toLowerCase() as "debug" | "info" | "warn" | "error",
      service: rec.service,
      message: rec.message,
      extra: rec.extra,
    })
  }
  const eventSink = (event: CSEvent) => {
    send({ type: "event", event })
  }

  const model = createModelFromDescriptor(opts.model)

  const credentialFields: Partial<CrawlOptions> = (() => {
    const d = opts.credentialDispatch
    if (d.kind === "single") return { authenticated: true, credentialID: d.credentialID }
    if (d.kind === "multi") return { multiCredentials: d.multiCredentials.map((c) => ({ id: c.id })) }
    return {}
  })()

  // Pause/resume is only implemented for single-credential mode (and
  // anonymous, which shares the same code path). Multi-credential parallel
  // crawls keep the legacy abort-closes-browser semantics.
  const d = opts.credentialDispatch
  const isMulti = d.kind === "multi" && d.multiCredentials.length >= 2

  return {
    url: opts.url,
    sessionID: opts.sessionID,
    scope: opts.scope,
    exclude: opts.exclude,
    steps: opts.steps,
    headless: opts.headless,
    panel: opts.panel,
    hivehackUrl: opts.hivehackUrl,
    model,
    logSink,
    eventSink,
    signal,
    pauseKey: isMulti ? undefined : pauseKey,
    suspendOnAbort: !isMulti,
    ...credentialFields,
  }
}

// ============================================================
// Main
// ============================================================
//
// Worker lifecycle (with pause/resume):
//
//   start   鈫? spawn runCrawl (state A: crawling)
//   abort   鈫? legacy hard-stop, agent closes browser, worker exits
//   pause   鈫? same wire as abort, but agent's suspendOnAbort=true means
//              browser stays open + state suspended; runCrawl resolves
//              with paused=true 鈫?worker emits { type: "paused" } and
//              parks waiting for the next IPC (state B: paused)
//   resume  鈫? re-arm controller, re-enter runCrawl with the same
//              pauseKey; agent restores from the suspended map and
//              picks up at the BFS loop (state A: crawling)
//   kill    鈫? tear down the paused browser and exit the worker process
//              (state C: terminated)

async function main(): Promise<void> {
  const rl = readline.createInterface({ input: process.stdin, terminal: false })

  let workerOpts: WorkerOptions | null = null
  let controller = new AbortController()
  let pauseKey = ""
  // Track whether we explicitly asked to terminate so the rl.close handler
  // doesn't double-exit when kill() already scheduled process.exit.
  let terminating = false

  const runOnce = async (): Promise<void> => {
    if (!workerOpts) return
    try {
      const crawlOpts = buildCrawlOptions(workerOpts, controller.signal, pauseKey)
      const result = await runCrawl(crawlOpts)
      if (result.paused) {
        send({
          type: "paused",
          pagesExplored: result.pagesExplored,
          capturedEndpoints: result.capturedEndpoints,
        })
        // Stay alive 鈥?wait for resume/kill.
        return
      }
      send({
        type: "result",
        pagesExplored: result.pagesExplored,
        capturedEndpoints: result.capturedEndpoints,
        errors: result.errors,
        usage: result.usage,
      })
      // Normal completion 鈫?flush and exit so the parent can release its
      // activeRuns slot. setImmediate gives stdout a chance to drain.
      terminating = true
      setImmediate(() => process.exit(0))
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      send({ type: "error", message })
      terminating = true
      setImmediate(() => process.exit(1))
    }
  }

  rl.on("line", (line) => {
    const trimmed = line.trim()
    if (!trimmed) return
    let msg: ParentMessage
    try {
      msg = JSON.parse(trimmed) as ParentMessage
    } catch {
      return
    }

    switch (msg.type) {
      case "start": {
        if (workerOpts) return
        workerOpts = msg.options
        // Single, stable pauseKey for the lifetime of this worker
        // process. Tying it to sessionID keeps it human-readable in
        // logs without leaking PII.
        pauseKey = `hb-${workerOpts.sessionID ?? "anon"}`
        void runOnce()
        return
      }
      case "abort": {
        controller.abort()
        return
      }
      case "pause": {
        // Same wire as abort; agent's suspendOnAbort flag is what makes
        // it suspend rather than tear down. We don't reset the controller
        // here 鈥?runOnce() has already returned by the time resume
        // arrives, and resume re-creates a fresh controller.
        controller.abort()
        return
      }
      case "resume": {
        // Only meaningful when a paused state exists. If not, this is a
        // no-op; we still emit "resumed" so the parent's status update
        // is idempotent.
        controller = new AbortController()
        send({ type: "resumed" })
        void runOnce()
        return
      }
      case "kill": {
        terminating = true
        if (isPaused(pauseKey)) {
          // Suspended: tear the browser down explicitly (the BFS loop
          // is no longer running so finally won't fire).
          void killPaused(pauseKey).finally(() => process.exit(0))
        } else {
          // Crawl in flight 鈥?fall back to abort and give the BFS finally
          // a small grace window to close the browser before we hard-exit.
          controller.abort()
          setTimeout(() => process.exit(0), 2000)
        }
        return
      }
    }
  })

  // Wait until stdin closes (parent terminates or closes the pipe)
  await new Promise<void>((resolve) => rl.once("close", resolve))
  if (!terminating) {
    // Parent closed the pipe without sending kill 鈥?exit cleanly.
    process.exit(0)
  }
}

process.on("uncaughtException", (err) => {
  process.stderr.write(`hackbrowser-worker uncaught: ${String(err)}\n`)
  send({ type: "error", message: `uncaught: ${String(err)}` })
  process.exit(1)
})
process.on("unhandledRejection", (reason) => {
  const message = reason instanceof Error ? reason.message : String(reason)
  process.stderr.write(`hackbrowser-worker unhandled: ${message}\n`)
  send({ type: "error", message: `unhandled: ${message}` })
  process.exit(1)
})

main().catch((err) => {
  process.stderr.write(`hackbrowser-worker fatal: ${String(err)}\n`)
  process.exitCode = 1
})
