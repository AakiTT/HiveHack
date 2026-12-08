// Hackbrowser launcher 鈥?single binding point between hivehack's tool
// system and the hackbrowser worker subprocess. Tool, Slash, and CLI
// subcommand all funnel through here.
//
// Responsibilities (SRP 鈥?three internal stages):
//   1. prepareCrawl()    sync prep 鈥?Provider model descriptor, Server URL,
//                         credential validation, WorkerOptions; throws on
//                         validation fail or missing worker/runtime (Karar 5,
//                         INTEGRATION.md 搂13.1)
//   2. backgroundRun()   async fire-and-forget runner 鈥?owns worker subprocess
//                         lifecycle, IPC reader loop, activeRuns slot release,
//                         error logging
//   3. launchHackbrowser() orchestration 鈥?re-entrance guard, prep, spawn
//                         worker, kick off background reader, immediate return
//                         so the tool framework unblocks the chat session
//                         prompt loop (Faz B.0 / 搂13.6)
//
// Subprocess approach (subprocess.md): the main binary has ZERO playwright
// references. Hackbrowser runs in a separate worker process
// (hackbrowser-worker.js) so playwright is only loaded in that process 鈥?// never at hivehack startup. This fixes the Bun compiled binary startup
// crash for both npm install and install.sh users.
//
// Karar 2 (DI) preserved: model, logSink, eventSink injected by parent.
// With subprocess these become IPC relay 鈥?parent receives log/event
// messages from worker stdout and applies them locally.

import path from "path"
import { existsSync } from "fs"
import { Provider } from "../provider/provider"
import { Server } from "../server/server"
import { Log } from "../util/log"
import { Identifier } from "../id/id"
import { Session } from "../session"
import { SessionPrompt } from "../session/prompt"
import { HackbrowserStatus } from "../session/hackbrowser-status"
import { Global } from "../global"
import { Flag } from "../flag/flag"
import { WebAuth } from "../server/web-auth"
import type {
  WorkerOptions,
  WorkerMessage,
  ParentMessage,
  CredentialDispatch,
} from "../hackbrowser-subprocess/worker-ipc"

const log = Log.create({ service: "hackbrowser-launcher" })

// Bun.spawn returns stdin as `number | FileSink | undefined` depending on
// how stdin is configured. When stdin: "pipe" is used it's always a FileSink,
// but TypeScript doesn't narrow it at use sites. This helper safely writes
// a JSON line to the worker's stdin AND flushes the buffer immediately.
//
// Why the explicit flush: Bun's FileSink buffers writes. Without flush() the
// JSON line sits in the parent's user-space buffer and the worker's readline
// never sees it. The initial { type: "start" } line is delivered by accident
// because spawn's plumbing drains the sink on the very next tick, but every
// subsequent control message ({ type: "pause" / "resume" / "kill" / "abort" })
// happens long after the worker is settled — the buffer never auto-flushes,
// so the UI's pause/stop buttons silently no-op. Flushing on every write is
// the correct fix; the cost is one syscall per ~30-byte JSON line, which is
// negligible compared to the cost of a stalled worker.
async function workerWrite(proc: ReturnType<typeof Bun.spawn>, line: string): Promise<boolean> {
  const stdin = proc.stdin
  if (!stdin || typeof stdin === "number") {
    log.warn("workerWrite: no stdin sink", { hasStdin: !!stdin, kind: typeof stdin })
    return false
  }
  try {
    stdin.write(line)
    // FileSink.flush() returns a Promise<number>. We MUST await it: without
    // it the JSON line sits in the parent's user-space buffer and the
    // worker's readline never sees it. The initial { type: "start" } line
    // happens to be flushed by spawn's plumbing on the next tick, but every
    // subsequent control message ({ type: "pause" / "resume" / "kill" /
    // "abort" }) arrives long after the worker is settled — without the
    // explicit flush the UI's pause/stop buttons silently no-op.
    const flush = (stdin as unknown as { flush?: () => unknown | Promise<unknown> }).flush
    if (typeof flush === "function") {
      const result = flush.call(stdin)
      if (result && typeof (result as Promise<unknown>).then === "function") {
        await result
      }
    }
    return true
  } catch (err) {
    log.error("workerWrite failed", { err: err instanceof Error ? err.message : String(err), line: line.trim() })
    return false
  }
}

// ============================================================
// activeRuns 鈥?per-session worker subprocess handle
// ============================================================
//
// Karar 5: re-entrance is an error, not a queue. One hackbrowser run per
// session; concurrent invocations get a clear error rather than silent
// serialization (INTEGRATION.md 搂2 Karar 5).
//
// WorkerHandle replaces the previous AbortController: the subprocess is the
// cancellation unit. stopHackbrowser() sends { type: "abort" } via stdin.

interface WorkerHandle {
  proc: ReturnType<typeof Bun.spawn>
  modelInfo: { providerID: string; modelID: string }
  // User-initiated termination reason. Set by stopHackbrowser / killHackbrowser
  // BEFORE the control message goes out so the IPC reader knows the
  // follow-up "browser closed" / "context closed" errors from playwright
  // are side effects of OUR kill, not a real crash. Without this flag the
  // worker's mandatory result-with-errors message (playwright's
  // page.evaluate throws when we tear the browser down mid-flight) would
  // flip the UI to "failed" right after the user clicks "结束" — which is
  // exactly the reporting bug operators kept hitting.
  terminated?: "kill" | "abort"
}

const activeRuns = new Map<string, WorkerHandle>()

// Errors that are a DIRECT side-effect of the user tearing the browser
// down (either via /hackbrowser/kill, /hackbrowser/stop, or by closing
// the chromium window manually). When `handle.terminated` is set — or
// the phase is already "completed" (killHackbrowser set that eagerly) —
// we drop these from the error list so the run can resolve as completed
// instead of failed. Kept as substring checks (case-insensitive) because
// playwright wraps the same underlying condition into many phrasings
// depending on the API that was in flight.
function isBrowserClosedError(msg: string): boolean {
  const m = msg.toLowerCase()
  return (
    m.includes("target page, context or browser has been closed") ||
    m.includes("browser has been closed") ||
    m.includes("browser has disconnected") ||
    m.includes("browser closed") ||
    m.includes("context has been closed") ||
    m.includes("page has been closed") ||
    m.includes("target closed") ||
    m.includes("execution context was destroyed") ||
    m.includes("protocol error") && m.includes("target closed")
  )
}

export interface LauncherOptions {
  // Crawl URL. Named `target` here (and in all hivehack-facing surfaces:
  // tool, slash form, CLI subcommand) for clarity; mapped to WorkerOptions.url.
  target: string
  sessionID: string
  directory?: string
  scope?: string[]
  exclude?: string[]
  // Credential IDs to crawl as. Length determines crawl mode:
  //   undefined / [] 鈫?anonymous (no login, no tagging)
  //   [id]           鈫?manual login + tag captures with this credential ID
  //   [id1, id2, 鈥  鈫?multi-credential mode: per-credential manual login,
  //                    captures tagged per identity (role-based access tests)
  // ANY non-empty value forces headless: false because every credentialed
  // crawl uses manual login (auto-login is intentionally not exposed).
  // Library limit (INTEGRATION.md 搂10.10): manual-login wait does not
  // honor the abort signal yet, so Esc / /hackbrowser-stop cannot cancel
  // during the login wait phase.
  credentials?: string[]
  steps?: number
  headless?: boolean
  // Soft signal 鈥?forwarded to worker as { type: "abort" } IPC message.
  // INTEGRATION.md 搂10.6.
  signal?: AbortSignal
}

/**
 * Result of `launchHackbrowser`. Tool returns immediately while the crawl
 * runs in background; callers don't see CrawlResult 鈥?that lands in
 * HackbrowserStatus (Faz B.2) and the per-session sidebar.
 */
export interface KickOffResult {
  sessionID: string
  started: boolean
  message: string
}

/** Output of prepareCrawl. modelInfo is preserved separately so the
 * background runner can attribute synthetic session messages
 * (failure path) to the same provider/model that the crawl ran with. */
interface PreparedWorker {
  workerOptions: WorkerOptions
  modelInfo: { providerID: string; modelID: string }
  workerPath: string
  runtime: string
}

/**
 * Resolve external dependencies and build WorkerOptions.
 * Sync prep 鈥?anything that can fail before claiming the activeRuns slot:
 * worker binary existence, runtime discovery, Provider model resolution,
 * credential/headless validation. Throws on any failure so launchHackbrowser
 * can surface the error to the tool caller without poisoning the slot.
 */
async function prepareCrawl(opts: LauncherOptions): Promise<PreparedWorker> {
  // 1. Locate worker. Probe candidates in order:
  //    a) Global.Path.bin/hackbrowser-worker.js  鈥?placed by postinstall
  //    b) <exe-dir>/hackbrowser-worker.js        鈥?bundled next to the compiled
  //       binary (build.ts copies into dist/<platform>/bin/)
  //    c) <exe-dir>/bin/hackbrowser-worker.js    鈥?alt layout
  //    d) <src>/hackbrowser-subprocess/hackbrowser-worker.ts 鈥?dev mode (run
  //       directly via bun against the workspace source).
  const candidates = [
    path.join(Global.Path.bin, "hackbrowser-worker.js"),
    path.join(Global.Path.exe, "hackbrowser-worker.js"),
    path.join(Global.Path.exe, "bin", "hackbrowser-worker.js"),
    path.join(import.meta.dir, "..", "hackbrowser-subprocess", "hackbrowser-worker.ts"),
  ]
  const workerPath = candidates.find((p) => existsSync(p)) ?? ""
  if (!workerPath) {
    throw new Error(
      `hackbrowser worker not found. Tried:\n  ${candidates.join("\n  ")}\n` +
        `Build/install hivehack so the worker bundle is placed at Global.Path.bin.`,
    )
  }

  // Node.js treats .js as CommonJS by default unless a nearby package.json
  // declares "type": "module". The worker bundle is ESM, so make sure the
  // runtime directory carries that marker. This fixes the Windows desktop
  // path where postinstall may not have written (or may have overwritten)
  // the marker in ~/.local/share/hivehack/bin.
  if (!workerPath.endsWith(".ts")) {
    await Bun.file(path.join(path.dirname(workerPath), "package.json")).write(
      JSON.stringify({ type: "module" }, null, 2),
    )
  }

  const isDevWorker = workerPath.endsWith(".ts")

  // 2. Find a JS runtime to run the worker.
  //    - .ts dev fallback: must be bun (node can't import .ts directly).
  //    - .js production worker: PREFER NODE. Bun + Playwright + Windows has a
  //      known bug with `--remote-debugging-pipe` where the CDP pipe never
  //      handshakes (Chrome launches but `chromium.launch()` hangs until
  //      timeout). Node works in <200ms; bun hangs >60s. See:
  //      https://github.com/oven-sh/bun/issues 鈥?IPC stdio buffering quirks.
  const bun = Bun.which("bun")
  const node = Bun.which("node")
  const runtime = isDevWorker ? bun : (node ?? bun)
  if (!runtime) {
    throw new Error(
      isDevWorker
        ? "hackbrowser dev worker requires bun to run the .ts source. Install bun: https://bun.sh"
        : "hackbrowser requires node (preferred) or bun to run the worker process. Install Node.js: https://nodejs.org",
    )
  }

  // 2b. Verify playwright is resolvable. Try worker dir first, then process.cwd
  //    (dev mode: workspace root has playwright as a workspace dep).
  let playwrightOk = false
  for (const from of [path.dirname(workerPath), Global.Path.bin, process.cwd()]) {
    try {
      await Bun.resolve("playwright", from)
      playwrightOk = true
      break
    } catch {
      // try next candidate
    }
  }
  if (!playwrightOk) {
    throw new Error(
      `playwright is not installed. Run:\n` +
        `  npm install --prefix ${Global.Path.data} playwright\n` +
        `  npx playwright install chromium`,
    )
  }

  // 3. Resolve LLM via hivehack Provider 鈥?extract serializable descriptor
  //    instead of a LanguageModel instance (subprocess.md: model resolution).
  const modelInfo = await SessionPrompt.lastModel(opts.sessionID)
  const modelDetails = await Provider.getModel(modelInfo.providerID, modelInfo.modelID)
  const modelDescriptor = await Provider.getModelDescriptor(modelDetails)
  log.info("resolved model for hackbrowser run", {
    provider: modelInfo.providerID,
    model: modelInfo.modelID,
  })

  // 4. In-process loopback URL for the HTTP ingest path. Karar 6 鈥?kept
  //    HTTP for v1 to leave the existing ingest pipeline untouched.
  const hivehackUrl = Server.url().toString().replace(/\/$/, "")

  // 5. Credential dispatch 鈥?translate hivehack credential IDs into the
  //    serializable CredentialDispatch union the worker sends to runCrawl.
  const ids = opts.credentials ?? []
  if (ids.length >= 1 && opts.headless !== false) {
    throw new Error(
      `Crawling with credentials requires headless=false so the user can log in manually. ` +
        `Got ${ids.length} credential ID${ids.length === 1 ? "" : "s"} with headless=${opts.headless ?? "default(true)"}.`,
    )
  }
  const credentialDispatch: CredentialDispatch =
    ids.length >= 2
      ? { kind: "multi", multiCredentials: ids.map((id) => ({ id })) }
      : ids.length === 1
        ? { kind: "single", credentialID: ids[0] }
        : { kind: "none" }

  const session = await Session.get(opts.sessionID)

  const workerOptions: WorkerOptions = {
    url: opts.target,
    sessionID: opts.sessionID,
    directory: opts.directory ?? session.directory,
    scope: opts.scope,
    exclude: opts.exclude,
    steps: opts.steps,
    headless: opts.headless ?? true,
    panel: opts.headless === false,
    hivehackUrl,
    model: modelDescriptor,
    credentialDispatch,
  }

  return { workerOptions, modelInfo, workerPath, runtime }
}

/**
 * Write a synthetic user-message into the session so the LLM can see a
 * failure on the next prompt. Asymmetric reporting per Karar 2 in 搂13.1:
 * failures are surfaced this way; successes stay sidebar-only to avoid
 * tempting the LLM into polling loops.
 *
 * Same pattern as IngestSummary.write 鈥?see session/ingest-summary.ts.
 */
async function writeSyntheticMessage(
  sessionID: string,
  text: string,
  kind: string,
  modelInfo: { providerID: string; modelID: string },
): Promise<void> {
  const messageID = Identifier.ascending("message")
  const now = Date.now()
  await Session.updateMessage({
    id: messageID,
    role: "user",
    sessionID,
    time: { created: now },
    agent: "hackbrowser",
    model: modelInfo,
  })
  await Session.updatePart({
    id: Identifier.ascending("part"),
    messageID,
    sessionID,
    type: "text",
    text,
    time: { start: now, end: now },
    metadata: { kind },
  })
}

/**
 * Wake the root LLM turn up so it continues the TODO list after the
 * background crawl finishes (success or failure). Without this, the chat
 * session sits idle even though `writeSyntheticMessage` deposited a
 * "completed/failed" breadcrumb — desktop chat UI doesn't auto-prompt on
 * synthetic user-message arrival. We bypass that by calling
 * SessionPrompt.prompt() directly with the breadcrumb text as the user
 * turn, which both records the message AND drives a fresh LLM loop.
 *
 * Falls back to writeSyntheticMessage on:
 *   - Session.BusyError (LLM is already running another turn — the
 *     existing turn will see the message on next iteration anyway)
 *   - any other failure (don't let a wake-up crash poison the run)
 */
async function promptOrWrite(
  sessionID: string,
  text: string,
  kind: string,
  modelInfo: { providerID: string; modelID: string },
): Promise<void> {
  try {
    await SessionPrompt.prompt({
      sessionID,
      model: modelInfo,
      parts: [{ type: "text", text }],
    })
  } catch (err) {
    log.warn("hackbrowser auto-prompt failed, falling back to synthetic message", {
      sessionID,
      kind,
      error: String(err),
    })
    await writeSyntheticMessage(sessionID, text, kind, modelInfo).catch((err2) =>
      log.error("hackbrowser fallback synthetic write failed", { sessionID, kind, error: String(err2) }),
    )
  }
}

async function writeFailureMessage(
  sessionID: string,
  errorMessage: string,
  modelInfo: { providerID: string; modelID: string },
): Promise<void> {
  // Failure path: surface the error AND explicitly instruct the LLM to
  // keep going. Without this guidance, weak models tend to interpret a
  // failed tool call as a stop signal and abandon the TODO list. The
  // promptOrWrite call drives a fresh LLM turn so the agent can react
  // (skip this target, fall back to manual recon, mark the TODO item
  // as blocked, etc.) instead of leaving the chat session idle.
  const text = [
    `❌ Hackbrowser crawl failed: ${errorMessage}`,
    ``,
    `IMPORTANT: This is a single sub-step failure, NOT a session-ending error.`,
    `Continue the TODO list:`,
    `- Mark the hackbrowser sub-step as failed/skipped if a TODO entry tracks it.`,
    `- Proceed immediately with the next TODO item that does not depend on the captured requests (recon, manual analysis, alternative tooling, etc.).`,
    `- Do NOT retry this exact hackbrowser call unless the user explicitly asks.`,
  ].join("\n")
  await promptOrWrite(sessionID, text, "hackbrowser-error", modelInfo)
}

// Diverges from HiveHack 1.1.12 §13.1 Karar 2 (which keeps successes
// sidebar-only). Operator feedback: an empty root chat next to a "子会话
// (N)" panel reads as "the crawl only created sub-sessions", so we surface
// a single start/finish breadcrumb pair on the root session. We still
// avoid per-event spam — only `start`, `completed`, `failed`, and `paused`
// transitions get a synthetic message. The LLM-polling concern that
// motivated HiveHack's choice doesn't apply to our desktop chat UI
// (no auto-prompt on user message arrival here).
function fmtList(items: string[] | undefined, max = 3): string {
  if (!items || items.length === 0) return "—"
  if (items.length <= max) return items.join(", ")
  return `${items.slice(0, max).join(", ")}, …(+${items.length - max})`
}

async function writeStartMessage(
  sessionID: string,
  opts: LauncherOptions,
  modelInfo: { providerID: string; modelID: string },
): Promise<void> {
  const lines = [
    `🕷️ Hackbrowser crawl started`,
    `- 目标: ${opts.target}`,
    `- 模式: ${opts.credentials && opts.credentials.length > 0 ? "凭证 (手动登录后接管)" : "无凭证 (匿名爬取)"}`,
    `- 无头: ${opts.headless ? "是" : "否"}`,
    `- 步数上限: ${opts.steps ?? "默认"}`,
    `- 作用域: ${fmtList(opts.scope)}`,
    `- 排除: ${fmtList(opts.exclude)}`,
    ``,
    `捕获的请求会作为子会话由 \`proxy-agent\` orchestrator 分发到 proxy-analyzer / proxy-tester-* subagent。运行进度见右上侧栏。`,
  ]
  await writeSyntheticMessage(sessionID, lines.join("\n"), "hackbrowser-start", modelInfo)
}

async function writeCompletedMessage(
  sessionID: string,
  summary: {
    targetUrl: string
    pagesExplored: number
    capturedEndpoints: number
    cost?: number
    elapsedMs?: number
  },
  modelInfo: { providerID: string; modelID: string },
): Promise<void> {
  const elapsed = summary.elapsedMs ? `${(summary.elapsedMs / 1000).toFixed(1)}s` : "—"
  const cost = summary.cost != null ? `$${summary.cost.toFixed(4)}` : "—"
  const lines = [
    `✅ Hackbrowser crawl completed`,
    `- 目标: ${summary.targetUrl}`,
    `- 已浏览页面: ${summary.pagesExplored}`,
    `- 已捕获端点: ${summary.capturedEndpoints}`,
    `- 用时: ${elapsed}`,
    `- 成本: ${cost}`,
  ]
  lines.push(
    ``,
    `请按 TODO 继续推进下一步：从 \`web_get_session_context\` 读取捕获的端点（若需要），或直接执行 TODO 中下一项。不要在此处停止。`,
  )
  await promptOrWrite(sessionID, lines.join("\n"), "hackbrowser-complete", modelInfo)
}

/**
 * Background fire-and-forget runner. Owns the full worker lifecycle:
 * reads IPC messages from worker stdout, relays log records and CSEvents,
 * transitions HackbrowserStatus on completion/failure, releases the
 * activeRuns slot, and surfaces failures via a synthetic session message.
 */
async function backgroundRun(
  sessionID: string,
  prepared: PreparedWorker,
  targetUrl: string,
  proc: WorkerHandle["proc"],
): Promise<void> {
  const { modelInfo } = prepared
  const decoder = new TextDecoder()
  let buffer = ""
  let receivedResult = false

  // If the worker stalls (e.g. Bun+Playwright CDP handshake hang, or
  // runCrawl never returns), reader.read() blocks forever and the user
  // sees "crawl started" with no follow-up.  Kill after timeout so the
  // slot is released and the UI gets a failure message.
  const STALL_TIMEOUT_MS = Flag.HIVEHACK_EXPERIMENTAL_HACKBROWSER_TIMEOUT_MS ?? 10 * 60 * 1000
  const stallTimeout = setTimeout(() => {
    if (receivedResult) return
    log.warn("hackbrowser worker stall timeout, forcing kill", { sessionID, timeoutMs: STALL_TIMEOUT_MS })
    proc.kill()
  }, STALL_TIMEOUT_MS)

  try {
    const reader = (proc.stdout as ReadableStream<Uint8Array>).getReader()

    outer: while (true) {
      const { done, value } = await reader.read()
      if (done) break outer
      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split("\n")
      buffer = lines.pop() ?? ""

      for (const line of lines) {
        const trimmed = line.trim()
        if (!trimmed) continue
        let msg: WorkerMessage
        try {
          msg = JSON.parse(trimmed) as WorkerMessage
        } catch {
          continue
        }

        switch (msg.type) {
          case "log": {
            const csLog = Log.create({ service: msg.service })
            csLog[msg.level](msg.message, msg.extra as Record<string, unknown> | undefined)
            break
          }
          case "event": {
            HackbrowserStatus.handle(sessionID, msg.event)
            break
          }
          case "paused": {
            // Worker entered the paused state 鈥?the chromium window is
            // still open, the worker process is alive, and we're waiting
            // for resume/kill from the UI. Update the sidebar so the
            // user sees the pause is acknowledged + reflect latest counts.
            log.info("hackbrowser run paused", {
              sessionID,
              pagesExplored: msg.pagesExplored,
              capturedEndpoints: msg.capturedEndpoints,
            })
            const prev = HackbrowserStatus.get(sessionID)
            HackbrowserStatus.set(sessionID, {
              sessionID,
              phase: "paused",
              targetUrl,
              pagesExplored: msg.pagesExplored,
              capturedEndpoints: msg.capturedEndpoints,
              currentPage: prev?.currentPage,
              errors: prev?.errors ?? [],
              startedAt: prev?.startedAt ?? Date.now(),
              // Intentionally clear finishedAt 鈥?the run hasn't ended.
            })
            break
          }
          case "resumed": {
            // Worker re-entered runCrawl with the saved pauseKey. Flip
            // the sidebar back to "crawling" so the agent's next event
            // (page-change 鈫?crawling phase) doesn't look like a state
            // regression.
            log.info("hackbrowser run resumed", { sessionID })
            const prev = HackbrowserStatus.get(sessionID)
            if (prev) {
              HackbrowserStatus.set(sessionID, { ...prev, phase: "crawling" })
            }
            break
          }
          case "result": {
            receivedResult = true
            const handle = activeRuns.get(sessionID)
            // If the user asked us to stop, or killHackbrowser already
            // finalised this run as completed, swallow the inevitable
            // "browser/context/page was closed" errors that playwright
            // emits as a direct consequence of our own teardown. If any
            // real errors survive the filter, keep them and let the run
            // resolve as failed — a genuine crash during shutdown
            // should still surface.
            const prev0 = HackbrowserStatus.get(sessionID)
            const userTerminated =
              handle?.terminated != null || prev0?.phase === "completed" || prev0?.phase === "paused"
            const residualErrors = userTerminated
              ? msg.errors.filter((e) => !isBrowserClosedError(e))
              : msg.errors

            if (residualErrors.length > 0) {
              const errMsg = residualErrors.join("; ")
              log.error("hackbrowser run finished with errors", { sessionID, message: errMsg, userTerminated })
              const prev = HackbrowserStatus.get(sessionID)
              HackbrowserStatus.set(sessionID, {
                sessionID,
                phase: "failed",
                targetUrl,
                pagesExplored: msg.pagesExplored,
                capturedEndpoints: msg.capturedEndpoints,
                currentPage: prev?.currentPage,
                errors: residualErrors,
                startedAt: prev?.startedAt ?? Date.now(),
                finishedAt: Date.now(),
              })
              await writeFailureMessage(sessionID, errMsg, modelInfo).catch((err) =>
                log.error("failed to write hackbrowser-error message", { sessionID, err: String(err) }),
              )
            } else {
              // Either a clean natural finish, OR a user-initiated stop
              // whose only errors were benign "browser closed" side effects.
              const terminatedSuffix = userTerminated && msg.errors.length > 0 ? " (user-terminated)" : ""
              log.info(`hackbrowser crawl complete${terminatedSuffix}`, {
                sessionID,
                capturedEndpoints: msg.capturedEndpoints,
                pagesExplored: msg.pagesExplored,
                usage: msg.usage,
                suppressedErrors: msg.errors.length,
              })

              let cost: number | undefined
              if (msg.usage) {
                try {
                  const modelDetails = await Provider.getModel(modelInfo.providerID, modelInfo.modelID)
                  const costInfo = modelDetails.cost
                  if (costInfo) {
                    cost =
                      (msg.usage.inputTokens * (costInfo.input ?? 0)) / 1_000_000 +
                      (msg.usage.outputTokens * (costInfo.output ?? 0)) / 1_000_000 +
                      (msg.usage.cacheReadTokens * (costInfo.cache?.read ?? 0)) / 1_000_000 +
                      (msg.usage.cacheWriteTokens * (costInfo.cache?.write ?? 0)) / 1_000_000
                  }
                } catch (err) {
                  log.warn("hackbrowser cost calculation failed", { sessionID, err: String(err) })
                }
              }
              log.info("hackbrowser cost calculated", { sessionID, cost })

              const prev = HackbrowserStatus.get(sessionID)
              const startedAt = prev?.startedAt ?? Date.now()
              const finishedAt = Date.now()
              HackbrowserStatus.set(sessionID, {
                sessionID,
                phase: "completed",
                targetUrl,
                pagesExplored: msg.pagesExplored,
                capturedEndpoints: msg.capturedEndpoints,
                currentPage: prev?.currentPage,
                errors: [],
                startedAt,
                finishedAt,
                cost,
              })
              // We diverge from HiveHack 搂13.1 Karar 2 here: a synthetic
              // completion message goes into the root chat so the operator
              // sees a start/finish breadcrumb pair instead of an empty
              // root chat next to a populated 鈥滃瓙浼氳瘽鈥?panel.
              await writeCompletedMessage(
                sessionID,
                {
                  targetUrl,
                  pagesExplored: msg.pagesExplored,
                  capturedEndpoints: msg.capturedEndpoints,
                  cost,
                  elapsedMs: finishedAt - startedAt,
                },
                modelInfo,
              ).catch((err) =>
                log.error("failed to write hackbrowser-complete message", { sessionID, err: String(err) }),
              )
            }
            break outer
          }
          case "error": {
            receivedResult = true
            const handle = activeRuns.get(sessionID)
            const prev = HackbrowserStatus.get(sessionID)
            const userTerminated =
              handle?.terminated != null || prev?.phase === "completed" || prev?.phase === "paused"
            // Same filter as the "result" path: drop the "browser closed"
            // family when the user was the one asking us to shut down.
            // Anything else (OOM, model failure, unexpected exception)
            // still surfaces as failed.
            if (userTerminated && isBrowserClosedError(msg.message)) {
              log.info("hackbrowser worker error swallowed (user-terminated)", {
                sessionID,
                message: msg.message,
              })
              if (prev && prev.phase !== "completed") {
                HackbrowserStatus.set(sessionID, {
                  ...prev,
                  phase: "completed",
                  finishedAt: Date.now(),
                })
              }
              break outer
            }
            log.error("hackbrowser worker reported error", { sessionID, message: msg.message })
            HackbrowserStatus.set(sessionID, {
              sessionID,
              phase: "failed",
              targetUrl,
              pagesExplored: prev?.pagesExplored ?? 0,
              capturedEndpoints: prev?.capturedEndpoints ?? 0,
              currentPage: prev?.currentPage,
              errors: [msg.message],
              startedAt: prev?.startedAt ?? Date.now(),
              finishedAt: Date.now(),
            })
            await writeFailureMessage(sessionID, msg.message, modelInfo).catch((err) =>
              log.error("failed to write hackbrowser-error message", { sessionID, err: String(err) }),
            )
            break outer
          }
        }
      }
    }

    // Worker exited without sending result/error — could be:
    //   (a) killHackbrowser eagerly finalised as completed, worker then
    //       exited cleanly (normal "结束" button flow)
    //   (b) stopHackbrowser sent abort, worker exited before emitting a
    //       final result/error line (clean "停止" flow)
    //   (c) user closed the chromium window manually → playwright throws,
    //       worker exits non-zero without a final IPC message
    //   (d) genuine worker crash (OOM, uncaught exception in setup, …)
    //
    // Case (a) is already safe (prev.phase === "completed"). Cases (b)
    // and (c) both have handle.terminated set OR manifest as an exit
    // right after the user did something — surface them as completed.
    // Case (d) is the only one that should stay "failed".
    if (!receivedResult) {
      const exitCode = await proc.exited.catch(() => -1)
      const prev = HackbrowserStatus.get(sessionID)
      const handleAtExit = activeRuns.get(sessionID)
      const userTerminated = handleAtExit?.terminated != null
      if (prev?.phase === "completed") {
        log.info("hackbrowser worker exited after kill", { sessionID, exitCode })
      } else if (userTerminated) {
        log.info("hackbrowser worker exited after user termination", {
          sessionID,
          exitCode,
          reason: handleAtExit?.terminated,
        })
        HackbrowserStatus.set(sessionID, {
          sessionID,
          phase: "completed",
          targetUrl,
          pagesExplored: prev?.pagesExplored ?? 0,
          capturedEndpoints: prev?.capturedEndpoints ?? 0,
          currentPage: prev?.currentPage,
          errors: [],
          startedAt: prev?.startedAt ?? Date.now(),
          finishedAt: Date.now(),
        })
      } else {
        const stderr = await Bun.readableStreamToText(proc.stderr as ReadableStream).catch(() => "")
        const rawMessage =
          `hackbrowser worker exited unexpectedly (code ${exitCode})` + (stderr.trim() ? `: ${stderr.trim()}` : "")
        // One more heuristic: if stderr is dominated by the playwright
        // "browser closed" family, this is almost certainly case (c) —
        // the user closed the chromium window — not a real crash. Treat
        // it as a completed run so the UI doesn't scream "失败" at the
        // operator for clicking X on the browser.
        if (isBrowserClosedError(stderr) || isBrowserClosedError(rawMessage)) {
          log.info("hackbrowser worker exit caused by browser close, treating as completed", {
            sessionID,
            exitCode,
          })
          HackbrowserStatus.set(sessionID, {
            sessionID,
            phase: "completed",
            targetUrl,
            pagesExplored: prev?.pagesExplored ?? 0,
            capturedEndpoints: prev?.capturedEndpoints ?? 0,
            currentPage: prev?.currentPage,
            errors: [],
            startedAt: prev?.startedAt ?? Date.now(),
            finishedAt: Date.now(),
          })
        } else {
          log.error("hackbrowser worker crashed", { sessionID, exitCode, stderr })
          HackbrowserStatus.set(sessionID, {
            sessionID,
            phase: "failed",
            targetUrl,
            pagesExplored: prev?.pagesExplored ?? 0,
            capturedEndpoints: prev?.capturedEndpoints ?? 0,
            currentPage: prev?.currentPage,
            errors: [rawMessage],
            startedAt: prev?.startedAt ?? Date.now(),
            finishedAt: Date.now(),
          })
          await writeFailureMessage(sessionID, rawMessage, modelInfo).catch((err) =>
            log.error("failed to write hackbrowser-error message", { sessionID, err: String(err) }),
          )
        }
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    const prev = HackbrowserStatus.get(sessionID)
    const handleAtCatch = activeRuns.get(sessionID)
    // If the user already clicked 结束 / 停止, or the reader error was
    // caused by our own teardown (stream closed, pipe broken, browser
    // closed…), treat it as a clean termination instead of surfacing
    // "失败" to the operator.
    const userTerminated = handleAtCatch?.terminated != null
    if (userTerminated || isBrowserClosedError(message)) {
      log.info("hackbrowser IPC reader exited (user-terminated or browser closed)", {
        sessionID,
        reason: handleAtCatch?.terminated,
        message,
      })
      if (prev && prev.phase !== "completed") {
        HackbrowserStatus.set(sessionID, {
          ...prev,
          phase: "completed",
          finishedAt: Date.now(),
        })
      }
    } else {
      log.error("hackbrowser IPC reader threw", { sessionID, error: message })
      HackbrowserStatus.set(sessionID, {
        sessionID,
        phase: "failed",
        targetUrl,
        pagesExplored: prev?.pagesExplored ?? 0,
        capturedEndpoints: prev?.capturedEndpoints ?? 0,
        currentPage: prev?.currentPage,
        errors: [message],
        startedAt: prev?.startedAt ?? Date.now(),
        finishedAt: Date.now(),
      })
      await writeFailureMessage(sessionID, message, modelInfo).catch((err2) =>
        log.error("failed to write hackbrowser-error message", { sessionID, err: String(err2) }),
      )
    }
  } finally {
    clearTimeout(stallTimeout)
    activeRuns.delete(sessionID)
    proc.kill()
  }
}

/**
 * Launch a hackbrowser crawl for a target URL within an existing
 * hivehack session. Returns immediately after kicking off the
 * background runner 鈥?tool framework unblocks the chat prompt loop so
 * proxy-analyzer ingest tasks can run in parallel (INTEGRATION.md 搂10.9).
 *
 * Throws on:
 *   - Re-entrance for an already-active session
 *   - Worker JS not found (re-install required)
 *   - Runtime not found (bun/node not on PATH)
 *   - Provider failure (no model configured)
 *   - Credential/headless mismatch
 *
 * Throws happen during sync prep before the slot is claimed, so failures
 * here don't poison subsequent invocations.
 */
export async function launchHackbrowser(opts: LauncherOptions): Promise<KickOffResult> {
  if (activeRuns.has(opts.sessionID)) {
    throw new Error(`hackbrowser already running for session ${opts.sessionID}`)
  }

  // Sync prep first 鈥?fail fast on any issue before claiming the slot.
  const prepared = await prepareCrawl(opts)

  // Spawn worker subprocess. stdin/stdout are pipes for JSON IPC.
  // Inherits full parent env so AWS/GCP/other provider credentials
  // (AWS_ACCESS_KEY_ID, GOOGLE_APPLICATION_CREDENTIALS, etc.) are
  // available to the worker without explicit forwarding.
  // NODE_PATH: tell Node.js where to find external modules (playwright etc.)
  // when the worker runs from inside an Electron .app bundle or other
  // locations that lack a node_modules tree. postinstall.mjs installs
  // playwright into Global.Path.data/node_modules — without this hint
  // Node's ESM resolver walks up from the worker's dir, hits the .app
  // root, and throws ERR_MODULE_NOT_FOUND.
  const nodePath = [path.join(Global.Path.data, "node_modules")]
  if (process.env.NODE_PATH) nodePath.push(process.env.NODE_PATH)

  // WebAuth gate: the worker sends captured requests to POST /session/ingest,
  // which is protected by Basic Auth when WebAuth is enabled (desktop default).
  // Reuse the credential managed by WebAuth (env var, or the local secret
  // written on first run / last password change) instead of a built-in default.
  const webAuth = await WebAuth.status()
  let serverUsername = process.env.HIVEHACK_SERVER_USERNAME
  let serverPassword = process.env.HIVEHACK_SERVER_PASSWORD
  if (webAuth.enabled && !serverPassword) {
    const local = await WebAuth.localPassword()
    if (local && (await WebAuth.verify(webAuth.username, local))) {
      serverUsername = webAuth.username
      serverPassword = local
      log.info("using local WebAuth credentials for hackbrowser worker", { username: webAuth.username })
    } else {
      throw new Error(
        "WebAuth is enabled but no local credential is available for the hackbrowser worker. " +
          "Set the HIVEHACK_SERVER_PASSWORD environment variable to the current WebAuth password and retry.",
      )
    }
  }

  const bundledBrowsers = path.join(path.dirname(prepared.workerPath), "node_modules", "playwright-core", ".local-browsers")
  const proc = Bun.spawn([prepared.runtime, prepared.workerPath], {
    stdin: "pipe",
    stdout: "pipe",
    stderr: "pipe",
    env: {
      ...process.env,
      NODE_PATH: nodePath.join(path.delimiter),
      ...(existsSync(bundledBrowsers) ? { PLAYWRIGHT_BROWSERS_PATH: "0" } : {}),
      ...(serverUsername ? { HIVEHACK_SERVER_USERNAME: serverUsername } : {}),
      ...(serverPassword ? { HIVEHACK_SERVER_PASSWORD: serverPassword } : {}),
    },
  })

  activeRuns.set(opts.sessionID, { proc, modelInfo: prepared.modelInfo })

  // Initial sidebar entry 鈥?phase="starting" so users see the run
  // appear instantly. CSEvents from the worker relay to HackbrowserStatus.handle
  // as page-changes arrive via the IPC reader loop.
  HackbrowserStatus.set(opts.sessionID, {
    sessionID: opts.sessionID,
    phase: "starting",
    targetUrl: opts.target,
    pagesExplored: 0,
    capturedEndpoints: 0,
    errors: [],
    startedAt: Date.now(),
  })

  // Bridge the chat track's ctx.abort (Esc) into an IPC abort message so
  // pressing Esc on the currently running chat turn also stops the crawl.
  // The reliable cancellation path is /hackbrowser-stop 鈫?stopHackbrowser().
  if (opts.signal) {
    opts.signal.addEventListener("abort", () => {
      log.info("ctx.abort received — forwarding to worker", { sessionID: opts.sessionID })
      // Mark terminated so the IPC reader doesn't report the subsequent
      // playwright "browser closed" exception as a failure.
      const h = activeRuns.get(opts.sessionID)
      if (h) h.terminated = "abort"
      void workerWrite(proc, JSON.stringify({ type: "abort" } satisfies ParentMessage) + "\n")
    })
  }

  // Send start message — worker begins crawl on receipt. We await the flush
  // so spawn ordering is deterministic; without this the start line could
  // race the parent putting `proc` into activeRuns and a subsequent fast
  // pause click could miss the worker entirely.
  await workerWrite(proc, JSON.stringify({ type: "start", options: prepared.workerOptions } satisfies ParentMessage) + "\n")

  // Surface a single 鈥渟tarted鈥?breadcrumb in the root chat. Without this,
  // a fast-failing crawl (e.g. worker crashes before sending any event)
  // leaves the operator staring at an empty chat with only a 鈥滃瓙浼氳瘽鈥?  // panel populated, which reads as 鈥渢he crawl only produced sub-sessions鈥?
  // The matching 鈥渃ompleted鈥?/ 鈥渇ailed鈥?message is written by
  // backgroundRun on result/error/exit.
  void writeStartMessage(opts.sessionID, opts, prepared.modelInfo).catch((err) =>
    log.error("failed to write hackbrowser-start message", { sessionID: opts.sessionID, err: String(err) }),
  )

  // Fire and forget 鈥?IPC reader runs concurrently. The chat session prompt
  // loop returns on tool completion, freeing the session for ingest queue
  // tasks to dispatch their own SessionPrompt.prompt() calls in parallel
  // (Faz B.0 / INTEGRATION.md 搂10.9).
  void backgroundRun(opts.sessionID, prepared, opts.target, proc)

  return {
    sessionID: opts.sessionID,
    started: true,
    message: `Hackbrowser crawl started for ${opts.target}. Captures will arrive in this session as the crawl progresses. Use /hackbrowser-stop to cancel before completion.`,
  }
}

/**
 * Cancel an in-flight hackbrowser run (legacy hard stop). Returns true if
 * a run was active (and therefore aborted), false if no run was found.
 *
 * Sends { type: "abort" } to the worker's stdin. The worker's
 * AbortController fires, the agent's BFS loop sees signal.aborted at the
 * next iteration boundary, finishes the current page's pending tasks,
 * closes the browser, and writes a final result message. HackbrowserStatus
 * transitions to completed (not failed) 鈥?cancellation is a normal
 * lifecycle exit.
 *
 * For UI-driven cancellation that should preserve the browser window so
 * the user can log in / interact manually, use pauseHackbrowser instead.
 */
export async function stopHackbrowser(sessionID: string): Promise<boolean> {
  const handle = activeRuns.get(sessionID)
  if (!handle) {
    log.warn("stopHackbrowser: no active run for session", {
      sessionID,
      activeKeys: Array.from(activeRuns.keys()),
    })
    return false
  }
  log.info("stopHackbrowser: sending abort to worker", { sessionID })
  // Mark BEFORE the message goes out so the IPC reader knows the
  // inevitable "browser closed" follow-up is our own doing.
  handle.terminated = "abort"
  const ok = await workerWrite(handle.proc, JSON.stringify({ type: "abort" } satisfies ParentMessage) + "\n")
  log.info("stopHackbrowser: write result", { sessionID, ok })
  return ok
}

/**
 * Pause an in-flight hackbrowser run. The agent finishes the current
 * page, then suspends 鈥?the chromium window is left open so the user can
 * manually log in or interact. The worker subprocess stays alive waiting
 * for resume / kill. UI flips to phase="paused" via the IPC reader's
 * "paused" handler.
 */
export async function pauseHackbrowser(sessionID: string): Promise<boolean> {
  const handle = activeRuns.get(sessionID)
  if (!handle) {
    log.warn("pauseHackbrowser: no active run for session", {
      sessionID,
      activeKeys: Array.from(activeRuns.keys()),
    })
    return false
  }
  log.info("pauseHackbrowser: sending pause to worker", { sessionID })
  const ok = await workerWrite(handle.proc, JSON.stringify({ type: "pause" } satisfies ParentMessage) + "\n")
  log.info("pauseHackbrowser: write result", { sessionID, ok })
  return ok
}

/**
 * Resume a paused hackbrowser run. Worker re-enters runCrawl with the
 * same pauseKey; the agent restores the saved browser/context/page +
 * BFS state and continues from where it stopped. UI flips back to
 * phase="crawling" via the "resumed" IPC handler.
 */
export async function resumeHackbrowser(sessionID: string): Promise<boolean> {
  const handle = activeRuns.get(sessionID)
  if (!handle) {
    log.warn("resumeHackbrowser: no active run for session", {
      sessionID,
      activeKeys: Array.from(activeRuns.keys()),
    })
    return false
  }
  log.info("resumeHackbrowser: sending resume to worker", { sessionID })
  const ok = await workerWrite(handle.proc, JSON.stringify({ type: "resume" } satisfies ParentMessage) + "\n")
  log.info("resumeHackbrowser: write result", { sessionID, ok })
  return ok
}

/**
 * Tear down a paused hackbrowser run. Worker closes the browser and
 * exits; the IPC reader sees the unexpected exit and finalises status
 * as failed (or completed if a result was already received). Used for
 * the UI "缁撴潫" button on a paused run.
 */
export async function killHackbrowser(sessionID: string): Promise<boolean> {
  const handle = activeRuns.get(sessionID)
  if (!handle) {
    log.warn("killHackbrowser: no active run for session", {
      sessionID,
      activeKeys: Array.from(activeRuns.keys()),
    })
    return false
  }
  log.info("killHackbrowser: sending kill to worker", { sessionID })
  // Mark BEFORE the message / proc.kill goes out so the IPC reader's
  // "result" / "error" / exit branches know this was user-initiated.
  handle.terminated = "kill"
  const ok = await workerWrite(handle.proc, JSON.stringify({ type: "kill" } satisfies ParentMessage) + "\n")
  log.info("killHackbrowser: write result", { sessionID, ok })
  // Eagerly mark the session as completed so the UI doesn't sit on
  // "paused" while the worker tears down the browser. If the IPC reader
  // later sees an error the status will flip to failed.
  const prev = HackbrowserStatus.get(sessionID)
  if (prev && (prev.phase === "paused" || prev.phase === "crawling" || prev.phase === "starting")) {
    HackbrowserStatus.set(sessionID, { ...prev, phase: "completed", finishedAt: Date.now() })
  }
  // Belt-and-suspenders: if the JSON line couldn't be flushed (e.g. the
  // worker's stdin pipe is already closed), force-kill the subprocess so
  // the operator's "结束" button can never sit forever on a zombie run.
  if (!ok) {
    log.warn("killHackbrowser: stdin write failed, force-killing worker", { sessionID })
    try {
      handle.proc.kill()
    } catch (e) {
      log.error("killHackbrowser: proc.kill threw", { sessionID, err: String(e) })
    }
    activeRuns.delete(sessionID)
  }
  return ok
}

/** Whether a hackbrowser run is active for the given session. */
export function isHackbrowserRunning(sessionID: string): boolean {
  return activeRuns.has(sessionID)
}
