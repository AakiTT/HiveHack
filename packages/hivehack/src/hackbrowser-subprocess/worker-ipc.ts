// IPC message types shared between hackbrowser-launcher (parent) and
// hackbrowser-worker (child). Transport: UTF-8 JSON lines over stdin/stdout.
// One JSON object per line. No framing needed 鈥?each line is a complete message.

import type { CSEvent } from "@hivehack-io/hackbrowser/api"

// ============================================================
// Serializable model descriptor 鈥?parent extracts this from
// Provider state so the worker can reconstruct a LanguageModel
// without importing hivehack's Provider system.
// ============================================================

export interface ModelDescriptor {
  npm: string
  apiKey?: string
  baseURL?: string
  modelApiId: string
  headers?: Record<string, string>
}

// ============================================================
// Serializable credential dispatch 鈥?mirrors CrawlOptions auth
// fields but without method calls.
// ============================================================

export type CredentialDispatch =
  | { kind: "none" }
  | { kind: "single"; credentialID: string }
  | { kind: "multi"; multiCredentials: { id: string }[] }

// ============================================================
// WorkerOptions 鈥?everything the worker needs to call runCrawl.
// All fields are JSON-serializable primitives or plain objects.
// ============================================================

export interface WorkerOptions {
  url: string
  sessionID?: string
  directory?: string
  scope?: string[]
  exclude?: string[]
  steps?: number
  headless: boolean
  panel: boolean
  hivehackUrl: string
  model: ModelDescriptor
  credentialDispatch: CredentialDispatch
}

// ============================================================
// Parent 鈫?Worker (stdin)
// ============================================================
//
// pause:  abort the current crawl but DO NOT close the browser. The agent
//         will park its state under pauseKey (set on start) and the worker
//         stays alive waiting for resume/kill.
// resume: re-enter runCrawl with the same pauseKey so the agent picks up
//         from the saved state.
// kill:   tear down the paused browser and exit the worker process.
// abort:  legacy hard-stop 鈥?closes the browser and exits.

export type ParentMessage =
  | { type: "start"; options: WorkerOptions }
  | { type: "abort" }
  | { type: "pause" }
  | { type: "resume" }
  | { type: "kill" }

// ============================================================
// Worker 鈫?Parent (stdout)
// ============================================================

export interface WorkerUsage {
  inputTokens: number
  outputTokens: number
  cacheReadTokens: number
  cacheWriteTokens: number
}

export type WorkerMessage =
  | { type: "log"; level: "debug" | "info" | "warn" | "error"; service: string; message: string; extra?: unknown }
  | { type: "event"; event: CSEvent }
  | { type: "result"; pagesExplored: number; capturedEndpoints: number; errors: string[]; usage: WorkerUsage }
  | { type: "error"; message: string }
  // Crawl entered a paused state 鈥?browser is still open, worker is alive.
  // Carries the latest sidebar metrics so the parent can transition the
  // HackbrowserStatus phase to "paused" with up-to-date counters.
  | { type: "paused"; pagesExplored: number; capturedEndpoints: number }
  // Crawl resumed 鈥?parent should transition phase back to "crawling".
  | { type: "resumed" }
