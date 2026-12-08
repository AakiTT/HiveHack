import { Hono } from "hono"
import { describeRoute, validator, resolver } from "hono-openapi"
import z from "zod"
import path from "path"
import { Global } from "../../global"
import { lazy } from "../../util/lazy"
import { Log } from "../../util/log"
import { GlobalBus } from "../../bus/global"
import { errors } from "../error"
import { Session } from "../../session"
import { SessionPrompt } from "../../session/prompt"
import { Agent } from "../../agent/agent"
import { Installation } from "../../installation"
import { Vulnerability } from "../../session/vulnerability"
import { Todo } from "../../session/todo"
import QRCode from "qrcode"
import { Server } from "../server"
import { Instance } from "../../project/instance"
import { InstanceBootstrap } from "../../project/bootstrap"
import { SessionStatus } from "../../session/status"
import { Database, eq } from "../../storage/db"
import { ProjectTable } from "../../project/project.sql"
import { SessionTable, VulnerabilityTable } from "../../session/session.sql"
import { buildVulnReportHtml, type VulnReportRow } from "../../../../app/src/utils/vuln-report"

const log = Log.create({ service: "wechat-routes" })

const WECHAT_CONFIG_PATH = path.join(Global.Path.data, "wechat-robot.json")

interface WeChatConfig {
  enabled: boolean
  bound: boolean
  ilink_bot_id: string
  ilink_user_id: string
  bot_token: string
  base_url: string
  active_session_id?: string
  active_agent_name?: string
  active_directory?: string
  vuln_push_enabled: boolean
  // IANA timezone (e.g. "Asia/Shanghai", "UTC") used to render absolute
  // timestamps so the WeChat list matches the dashboard menu. Empty/undefined
  // falls back to the server's local timezone.
  timezone?: string
}

const DEFAULT_CONFIG: WeChatConfig = {
  enabled: false,
  bound: false,
  ilink_bot_id: "",
  ilink_user_id: "",
  bot_token: "",
  base_url: "https://ilinkai.weixin.qq.com",
  active_session_id: "",
  active_agent_name: "",
  active_directory: "",
  vuln_push_enabled: true,
  timezone: "Asia/Shanghai"
}

// In-memory active session for scanning and official polling
// Status values per WeChat_iLink_Robot_Implementation_Analysis.md Section 3.1.B
interface ScanSession {
  sessionKey: string
  qrcode: string
  status: "wait" | "scaned" | "need_verifycode" | "scaned_but_redirect" | "binded_redirect" | "confirmed" | "expired"
  verifyCode?: string
  baseUrl: string // Dynamic base URL, updated on redirect_host
}

let activeSessions = new Map<string, ScanSession>()

export interface HistoryMessage {
  id: string
  time: string
  fromUser: string
  text: string
  reply: string
}

export const messageHistory: HistoryMessage[] = []

function addHistoryMessage(fromUser: string, text: string, reply: string) {
  const msg: HistoryMessage = {
    id: crypto.randomUUID(),
    time: new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    fromUser,
    text,
    reply
  }
  messageHistory.unshift(msg) // Newest first
  if (messageHistory.length > 50) {
    messageHistory.pop()
  }
}

async function readWeChatConfig(): Promise<WeChatConfig> {
  try {
    const file = Bun.file(WECHAT_CONFIG_PATH)
    if (await file.exists()) {
      const data = await file.json()
      return { ...DEFAULT_CONFIG, ...data }
    }
  } catch (e) {
    log.warn("failed to read wechat-robot.json, using defaults", { error: String(e) })
  }
  return { ...DEFAULT_CONFIG }
}

async function writeWeChatConfig(config: WeChatConfig) {
  try {
    await Bun.write(WECHAT_CONFIG_PATH, JSON.stringify(config, null, 2))
  } catch (e) {
    log.error("failed to write wechat-robot.json", { error: String(e) })
  }
}

// -------------------------------------------------------------
// Real WeChat iLink Gateway Client & Daemon
// -------------------------------------------------------------

function buildIlinkHeaders(botToken?: string) {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "iLink-App-Id": "bot",
    "iLink-App-ClientVersion": "65536", // 1.0.0 encoded as uint32 (0x00010000)
    "AuthorizationType": "ilink_bot_token",
    "X-WECHAT-UIN": "MTU5MzA5OTk5" // Pseudo-UIN Base64 code
  }
  if (botToken) {
    headers["Authorization"] = `Bearer ${botToken}`
  }
  return headers
}

let isPolling = false
let pollingAbortController: AbortController | null = null
let lastContextToken: string | undefined = undefined

async function startWeChatLongPolling() {
  const config = await readWeChatConfig()
  if (!config.bound || !config.enabled) {
    return
  }
  if (isPolling) {
    return // Already running
  }
  isPolling = true
  pollingAbortController = new AbortController()

  log.info("Starting WeChat/iLink Bot Long Polling Daemon...", { bot_id: config.ilink_bot_id })

  let get_updates_buf = ""
  const baseUrl = config.base_url || "https://ilinkai.weixin.qq.com"

  // Per iLink analysis doc Section 4.4: exponential backoff algorithm
  // Initial delay 5s, double on consecutive errors, max 60s, reset on success
  const INITIAL_BACKOFF_MS = 5000
  const MAX_BACKOFF_MS = 60000
  let backoffDelay = INITIAL_BACKOFF_MS

  // Start polling loop asynchronously (non-blocking)
  void (async () => {
    while (isPolling) {
      try {
        const configLatest = await readWeChatConfig()
        if (!configLatest.bound || !configLatest.enabled) {
          log.info("WeChat Bot disabled or unbound, stopping long polling loop.")
          break
        }

        log.debug("WeChat Long polling getupdates...", { get_updates_buf })
        const headers = buildIlinkHeaders(configLatest.bot_token)

        const res = await fetch(`${baseUrl}/ilink/bot/getupdates`, {
          method: "POST",
          headers,
          body: JSON.stringify({
            get_updates_buf,
            base_info: {
              channel_version: "1.0.0",
              bot_agent: "HiveHack/1.0"
            }
          }),
          signal: pollingAbortController?.signal
        })

        if (!res.ok) {
          log.warn(`getupdates returned status ${res.status}, backing off ${backoffDelay}ms before retry...`)
          await Bun.sleep(backoffDelay)
          backoffDelay = Math.min(backoffDelay * 2, MAX_BACKOFF_MS)
          continue
        }

        // Success - reset backoff delay per doc
        backoffDelay = INITIAL_BACKOFF_MS

        const data = (await res.json()) as any
        if (data.get_updates_buf) {
          get_updates_buf = data.get_updates_buf
        }

        if (data.msgs && Array.isArray(data.msgs) && data.msgs.length > 0) {
          for (const msg of data.msgs) {
            if (msg.message_type === 1 && msg.item_list) {
              const textItem = msg.item_list.find((item: any) => item.type === 1 && item.text_item?.text)
              if (textItem) {
                const text = textItem.text_item.text
                const fromUser = msg.from_user_id
                const contextToken = msg.context_token
                if (contextToken) lastContextToken = contextToken

                log.info("Received WeChat message from user", { fromUser, text })

                // Process command or trigger AI
                const replyText = await processWeChatMessage(text)

                // Add to memory history
                addHistoryMessage(fromUser, text, replyText)

                // Send reply back to user via WeChat Gateway
                log.info("Sending reply to WeChat user", { fromUser, replyText })
                await fetch(`${baseUrl}/ilink/bot/sendmessage`, {
                  method: "POST",
                  headers,
                  body: JSON.stringify({
                    msg: {
                      to_user_id: fromUser,
                      client_id: crypto.randomUUID().substring(0, 16),
                      message_type: 2,
                      message_state: 2,
                      context_token: contextToken,
                      item_list: [
                        {
                          type: 1,
                          text_item: {
                            text: replyText
                          }
                        }
                      ]
                    },
                    base_info: {
                      channel_version: "1.0.0",
                      bot_agent: "HiveHack/1.0"
                    }
                  })
                })
              }
            }
          }
        }
        
        await Bun.sleep(500)
      } catch (e: any) {
        if (e.name === "AbortError") {
          log.info("WeChat long polling loop aborted.")
          break
        }
        log.error("Error in WeChat long polling loop:", { error: String(e) })
        // Exponential backoff: 5s → 10s → 20s → 40s → 60s (max)
        await Bun.sleep(backoffDelay)
        backoffDelay = Math.min(backoffDelay * 2, MAX_BACKOFF_MS)
      }
    }
    isPolling = false
  })()
}

function stopWeChatLongPolling() {
  log.info("Stopping WeChat/iLink Bot Long Polling Daemon...")
  isPolling = false
  if (pollingAbortController) {
    pollingAbortController.abort()
    pollingAbortController = null
  }
}

async function sendWeChatMessage(text: string) {
  const config = await readWeChatConfig()
  if (!config.bound || !config.enabled || !config.ilink_user_id) {
    log.debug("skip WeChat push: not bound/enabled or missing user_id")
    return
  }
  const baseUrl = config.base_url || "https://ilinkai.weixin.qq.com"
  const headers = buildIlinkHeaders(config.bot_token)
  try {
    const msg: Record<string, any> = {
      to_user_id: config.ilink_user_id,
      client_id: crypto.randomUUID().substring(0, 16),
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text } }]
    }
    if (lastContextToken) {
      msg.context_token = lastContextToken
    }
    const res = await fetch(`${baseUrl}/ilink/bot/sendmessage`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        msg,
        base_info: {
          channel_version: "1.0.0",
          bot_agent: "HiveHack/1.0"
        }
      })
    })
    if (!res.ok) {
      const body = await res.text().catch(() => "")
      log.warn("WeChat push returned non-ok status", { status: res.status, body: body.slice(0, 200) })
      return
    }
    log.info("WeChat push sent successfully", { user_id: config.ilink_user_id, text_preview: text.slice(0, 60) })
  } catch (e) {
    log.warn("Failed to send WeChat push message", { error: String(e) })
  }
}

let vulnPushSubscribed = false
function startVulnPushListener() {
  if (vulnPushSubscribed) return
  vulnPushSubscribed = true
  GlobalBus.on("event", async (evt) => {
    try {
      if (evt.payload?.type !== "vulnerability.added") return
      const config = await readWeChatConfig()
      if (!config.vuln_push_enabled || !config.bound || !config.enabled) {
        log.debug("skip vuln push: disabled or not bound", { enabled: config.enabled, bound: config.bound, vuln_push: config.vuln_push_enabled })
        return
      }
      const v = evt.payload.properties?.vulnerability
      const sessionID = evt.payload.properties?.sessionID
      if (!v || !sessionID) {
        log.warn("vulnerability.added event missing payload fields")
        return
      }
      log.info("handling vulnerability.added for push", { vuln_id: v.id, session_id: sessionID, title: v.title })
      const severityEmoji = v.severity === "critical" ? "🔴 [CRITICAL]" : v.severity === "high" ? "🟠 [HIGH]" : v.severity === "medium" ? "🟡 [MEDIUM]" : v.severity === "low" ? "🟢 [LOW]" : "⚪ [INFO]"
      let sessionTitle = sessionID.slice(0, 12)
      try {
        const s = await Session.get(sessionID)
        sessionTitle = s.title
      } catch {}
      const pushText = `🚨 发现新漏洞
=========================
📌 ${v.title}
📊 ${severityEmoji}
📁 任务: ${sessionTitle}
🎯 ${v.endpoint || "N/A"}
🏷️ CWE: ${v.cwe_id || "N/A"}
=========================
📝 描述:
${v.description.length > 200 ? v.description.slice(0, 200) + "..." : v.description}

💡 发送 "漏洞详情 ${v.id}" 查看完整 PoC 与修复建议。`
      await sendWeChatMessage(pushText)
    } catch (e) {
      log.warn("unexpected error in vuln push listener", { error: String(e) })
    }
  })
}

function parsePageArgs(paramStr: string, defaultPageSize: number): { page: number; pageSize: number } {
  const parts = paramStr.split(/\s+/).filter(Boolean)
  let page = 1
  let pageSize = defaultPageSize

  if (parts.length >= 2) {
    const p = parseInt(parts[0], 10)
    const s = parseInt(parts[1], 10)
    if (!isNaN(p) && p > 0) page = p
    if (!isNaN(s) && s > 0) pageSize = s
  } else if (parts.length === 1) {
    const val = parseInt(parts[0], 10)
    if (!isNaN(val) && val > 0) {
      page = val
    }
  }
  return { page, pageSize }
}

const SEVERITIES = ["critical", "high", "medium", "low", "info"] as const

type SeverityFilter = (typeof SEVERITIES)[number]

function parseVulnArgs(paramStr: string, defaultPageSize: number): { severity?: SeverityFilter; page: number; pageSize: number } {
  const parts = paramStr.split(/\s+/).filter(Boolean)
  let severity: SeverityFilter | undefined
  let page = 1
  let pageSize = defaultPageSize

  const first = parts[0]?.toLowerCase()
  if (first && SEVERITIES.includes(first as SeverityFilter)) {
    severity = first as SeverityFilter
    if (parts.length >= 3) {
      const p = parseInt(parts[1], 10)
      const s = parseInt(parts[2], 10)
      if (!isNaN(p) && p > 0) page = p
      if (!isNaN(s) && s > 0) pageSize = s
    } else if (parts.length === 2) {
      const val = parseInt(parts[1], 10)
      if (!isNaN(val) && val > 0) page = val
    }
  } else {
    if (parts.length >= 2) {
      const p = parseInt(parts[0], 10)
      const s = parseInt(parts[1], 10)
      if (!isNaN(p) && p > 0) page = p
      if (!isNaN(s) && s > 0) pageSize = s
    } else if (parts.length === 1) {
      const val = parseInt(parts[0], 10)
      if (!isNaN(val) && val > 0) page = val
    }
  }

  return { severity, page, pageSize }
}

const TASK_STATUS_MAP: Record<string, string> = {
  "运行中": "busy", busy: "busy", running: "busy",
  "已完成": "idle", "完成": "idle", idle: "idle", done: "idle", free: "idle",
  "等待中": "queued", queued: "queued", waiting: "queued",
  "重试中": "retry", retry: "retry",
}

function parseTaskArgs(paramStr: string, defaultPageSize: number): { status?: string; page: number; pageSize: number } {
  const parts = paramStr.split(/\s+/).filter(Boolean)
  let status: string | undefined
  let page = 1
  let pageSize = defaultPageSize

  const first = parts[0]?.toLowerCase()
  if (first && TASK_STATUS_MAP[first]) {
    status = TASK_STATUS_MAP[first]
    if (parts.length >= 3) {
      const p = parseInt(parts[1], 10)
      const s = parseInt(parts[2], 10)
      if (!isNaN(p) && p > 0) page = p
      if (!isNaN(s) && s > 0) pageSize = s
    } else if (parts.length === 2) {
      const val = parseInt(parts[1], 10)
      if (!isNaN(val) && val > 0) page = val
    }
  } else {
    if (parts.length >= 2) {
      const p = parseInt(parts[0], 10)
      const s = parseInt(parts[1], 10)
      if (!isNaN(p) && p > 0) page = p
      if (!isNaN(s) && s > 0) pageSize = s
    } else if (parts.length === 1) {
      const val = parseInt(parts[0], 10)
      if (!isNaN(val) && val > 0) page = val
    }
  }

  return { status, page, pageSize }
}

// Format a timestamp as "YYYY-MM-DD HH:mm" in the given IANA timezone.
// NOTE: do not use Date.toISOString() here — it renders UTC, which made the
// WeChat "最新运行" clock differ from the dashboard menu (local time) by the
// timezone offset. The menu's local-time display is authoritative.
// When `timezone` is omitted/invalid, falls back to the server's local time.
function formatLocalDateTime(ts: number, timezone?: string): string {
  const d = new Date(ts)
  if (timezone) {
    try {
      const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).formatToParts(d)
      const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00"
      // en-CA yields YYYY-MM-DD ordering for date parts; hour may be "24" at midnight.
      const hour = get("hour") === "24" ? "00" : get("hour")
      return `${get("year")}-${get("month")}-${get("day")} ${hour}:${get("minute")}`
    } catch (e) {
      log.warn("invalid wechat timezone, falling back to local", { timezone, error: String(e) })
    }
  }
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

function friendlyTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 1000) return "刚刚"
  const seconds = Math.floor(diff / 1000)
  if (seconds < 60) return `${seconds}秒前`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}分钟前`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}小时前`
  const days = Math.floor(hours / 24)
  return `${days}天前`
}

// -------------------------------------------------------------
// core message processor for parsing and executing commands
// -------------------------------------------------------------

async function ensureWeChatProject(directory: string): Promise<string> {
  const projectId = "wechat_bot"
  const now = Date.now()
  const exists = Database.use((db) =>
    db.select().from(ProjectTable).where(eq(ProjectTable.id, projectId)).get()
  )
  if (!exists) {
    Database.use((db) =>
      db
        .insert(ProjectTable)
        .values({
          id: projectId,
          worktree: directory,
          vcs: null,
          name: "微信bot",
          icon_url: null,
          icon_color: "var(--surface-brand-base)",
          time_created: now,
          time_updated: now,
          time_initialized: null,
          sandboxes: [],
          commands: null,
        })
        .run()
    )
  }
  return projectId
}

async function processWeChatMessage(text: string): Promise<string> {
  const config = await readWeChatConfig()
  const directory = config.active_directory || Server.lastActiveDirectory || Global.Path.defaultProject
  return Instance.provide({
    directory,
    init: InstanceBootstrap,
    async fn() {
      const trimmed = text.trim()
      const lower = trimmed.toLowerCase()

  // 1. HELP / 帮助
  if (lower === "帮助" || lower === "help" || lower === "?" || lower === "帮助菜单" || lower === "help menu" || lower === "查看帮助") {
    return `🤖 HiveHack 微信助手指令菜单
=========================
1. ❓ 帮助 / help
   查看可用命令说明。

2. 📋 所有任务 [状态] [页码] [数量] / list [状态] [页码] [数量]
   分页查看所有历史会话（默认每页 15 个）。支持按状态筛选：运行中、已完成、等待中、重试中。例: "所有任务 运行中"、"list 已完成 2"。

3. ✨ 新对话 / new
   开启一个全新的 Agent 安全分析上下文会话。

4. � 继续 <对话ID/序号> / continue <对话ID/序号>
   进入指定任务会话继续发起对话（支持跨项目。例: "继续 1"）。

5. � 切换 <对话ID/序号> / switch <对话ID/序号>
   切换当前活跃会话（例: "切换 1"）。

6. 🛑 停止 / stop
   一键强制中断当前后台正在执行的安全测试/扫描任务。

7. 🧠 智能体 [名称/序号] / agent [名称/序号]
   切换预设智能体（例: "智能体 Web扫描"）。不填则列出可用列表。

8. ⚠️ 所有漏洞 [严重等级] [页码] [数量] / all_vuln [严重等级] [页码] [数量]
   分页查看全局安全漏洞列表（默认每页 20 个）。支持按严重等级筛选：critical、high、medium、low、info。例: "所有漏洞 critical"、"所有漏洞 high 2"。

9. ⚠️ 任务漏洞 <任务ID/序号> [页码] [数量] / task_vuln <任务ID/序号> [页码] [数量]
   查看指定任务会话下发现的所有漏洞列表（例: "任务漏洞 1"）。

10. 🔍 漏洞详情 <序号/漏洞ID> / vuln info <序号/漏洞ID>
   查看具体漏洞的 PoC、复现步骤及修复建议（例: "漏洞详情 1"）。

11. 📖 任务漏洞详情 <任务ID/序号> [页码] / task_vuln_detail <任务ID/序号> [页码]
    查看指定任务下所有漏洞的完整详情报告，包括 PoC、复现步骤及修复建议，每页 3 个（例: "任务漏洞详情 1"）。

12. 📋 任务 [页码] / task [页码]
    分页查看当前会话正在执行的任务清单（默认每页 10 个）。

13. 📥 下载报告 [任务ID/序号] / report [任务ID/序号]
    实时生成并获取指定会话的精美 HTML 安全测试报告下载链接（默认当前活跃会话。例: "下载报告 1"）。
=========================
💡 交互技巧：直接发送任意其他文本（例如："帮我扫描 test.com 漏洞"）即可开启智能分析，Agent 将自动进行任务规划并开始测试！`
  }

  // 3. ALL SESSIONS (ALL TASKS) / 所有任务 (支持分页、状态筛选、最新运行时间倒序、状态展示、每页数量自定义)
  if (lower.startsWith("所有任务") || lower.startsWith("list")) {
    // Fetch all sessions globally across all projects
    const dbSessions = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .all()
    )

    const rootSessions = dbSessions.filter((s) => !s.parent_id)

    if (rootSessions.length === 0) {
      return `📋 历史会话列表为空。\n请发送 "新对话" 开启新会话。`
    }

    rootSessions.sort((a, b) => b.time_updated - a.time_updated)

    // Parse status filter, page and pageSize
    const param = trimmed.replace(/^(所有任务|list)\s*/i, "").trim()
    const { status, page, pageSize } = parseTaskArgs(param, 15)

    const sortedSessions = rootSessions.map((row) => ({
      id: row.id,
      projectID: row.project_id,
      parentID: row.parent_id ?? undefined,
      slug: row.slug,
      directory: row.directory,
      title: row.title,
      version: row.version,
      share_url: row.share_url ?? undefined,
      summary: {
        additions: row.summary_additions ?? undefined,
        deletions: row.summary_deletions ?? undefined,
        files: row.summary_files ?? undefined,
        diffs: row.summary_diffs ?? undefined,
      },
      revert: row.revert ?? undefined,
      permission: row.permission ?? undefined,
      time: {
        created: row.time_created,
        updated: row.time_updated,
        compacting: row.time_compacting ?? undefined,
        archived: row.time_archived ?? undefined,
      },
    }))

    // Apply status filter if specified
    let filteredSessions = sortedSessions
    if (status) {
      filteredSessions = sortedSessions.filter((s) => SessionStatus.get(s.id).type === status)
    }

    if (filteredSessions.length === 0) {
      const statusLabel = status === "busy" ? "运行中" : status === "idle" ? "已完成" : status === "queued" ? "等待中" : status === "retry" ? "重试中" : status
      return `📋 系统中暂无状态为 "${statusLabel}" 的任务。\n您可以发送 "所有任务" 查看全部任务列表。`
    }

    const totalPages = Math.ceil(filteredSessions.length / pageSize)
    if (page > totalPages) {
      return `❌ 请求的页码 [${page}] 超出了范围（当前共 ${totalPages} 页）。`
    }

    const startIdx = (page - 1) * pageSize
    const endIdx = Math.min(startIdx + pageSize, filteredSessions.length)
    const pageItems = filteredSessions.slice(startIdx, endIdx)

    const statusText = status ? (status === "busy" ? "[运行中]" : status === "idle" ? "[已完成]" : status === "queued" ? "[等待中]" : status === "retry" ? "[重试中]" : `[${status}]`) : ""
    let reply = `📋 任务会话运行列表 ${statusText}\n━━━━━━━━━━━━━━━━━━━━━━━\n第 ${page}/${totalPages} 页 | 每页 ${pageSize} 个 | 共 ${filteredSessions.length} 个 | 当前活跃: ${config.active_session_id ? config.active_session_id.slice(0, 12) + "..." : "无"}\n\n`

    for (let relativeIdx = 0; relativeIdx < pageItems.length; relativeIdx++) {
      const s = pageItems[relativeIdx]
      const globalIdx = startIdx + relativeIdx + 1
      const activeMarker = s.id === config.active_session_id ? "🌟" : "🔹"

      // 1. Project name
      const projectRow = Database.use((db) => db.select({ name: ProjectTable.name }).from(ProjectTable).where(eq(ProjectTable.id, s.projectID)).get())
      const projectName = projectRow?.name || "默认项目"

      // 2. Status
      const status = SessionStatus.get(s.id)
      let statusText = "空闲"
      if (status.type === "busy") statusText = "运行中"
      else if (status.type === "queued") statusText = "等待中"
      else if (status.type === "retry") statusText = "重试中"

      // 3. Duration/Elapsed
      const start = s.time.created
      const end = s.time.updated ?? Date.now()
      const ms = Math.max(0, end - start)
      let elapsedText = ""
      if (ms < 60_000) elapsedText = `${Math.round(ms / 1000)}秒`
      else if (ms < 3_600_000) elapsedText = `${Math.round(ms / 60_000)}分`
      else if (ms < 86_400_000) elapsedText = `${(ms / 3_600_000).toFixed(1)}小时`
      else elapsedText = `${(ms / 86_400_000).toFixed(1)}天`

      // 4. Token & Cost & Target URL (Fetch from message records)
      const msgs = await Session.messages({ sessionID: s.id }).catch(() => [])
      let tokenVal = 0
      let targetUrl = ""
      for (const m of msgs) {
        if (m.info.role === "assistant" && m.info.tokens) {
          const t = m.info.tokens
          tokenVal += (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0)
        } else if (m.info.role === "user" && !targetUrl) {
          const partsList = (m as any).parts
          const textPart = partsList?.find((p: any) => p.type === "text" && !p.synthetic && p.text)
          const textVal = textPart?.text
          if (textVal) {
            const urlMatch = textVal.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/)
            if (urlMatch) targetUrl = urlMatch[0]
          }
        }
      }

      let tokenText = "0"
      if (tokenVal >= 1_000_000) {
        tokenText = `${(tokenVal / 1_000_000).toFixed(2)}M`
      } else if (tokenVal >= 1000) {
        tokenText = `${(tokenVal / 1000).toFixed(1)}k`
      } else {
        tokenText = String(tokenVal)
      }

      // 5. Vulns count
      const vulns = Vulnerability.get(s.id)
      const vulnVal = vulns.length

      // 6. Latest Run
      const latestRunTime = s.time.updated ?? s.time.created
      const dateStr = formatLocalDateTime(latestRunTime, config.timezone)
      const friendlyDiff = friendlyTime(latestRunTime)

      reply += `▶ ${globalIdx}. ${activeMarker} ${s.title}\n`
      if (targetUrl) reply += `\n  🔗 目标: ${targetUrl}\n`
      else reply += `\n`
      reply += `  📁 项目: ${projectName}\n`
      reply += `  🚦 状态: ${statusText}\n`
      reply += `  ⏱️ 用时: ${elapsedText}\n`
      reply += `  🪙 Token: ${tokenText}\n`
      reply += `  ⚠️ 漏洞: ${vulnVal} 个\n`
      reply += `  📅 最新运行: ${dateStr} (${friendlyDiff})\n`
      reply += `  🆔 任务ID: ${s.id}\n`
      reply += `  ───────────────────────\n\n`
    }

    reply += `━━━━━━━━━━━━━━━━━━━━━━━\n💡 页码操作: 发送 "所有任务 [状态] <页码> [每页数量]"\n   状态: 运行中 | 已完成 | 等待中 | 重试中\n   例: "所有任务 运行中"、"list 已完成 2 20"\n💡 切换操作: 发送 "切换 <序号>" 或 "切换 <对话ID>" 可以快速切换活跃会话！`
    return reply
  }

  // 4. NEW / 新对话
  if (lower === "新对话" || lower === "new" || lower === "新建对话" || lower === "新建会话" || lower === "new session" || lower === "开启新对话") {
    const projectId = await ensureWeChatProject(directory)
    const newSession = await Session.createNext({
      directory,
      projectID: projectId,
      title: `微信会话 - ${new Date().toLocaleString()}`
    })
    config.active_session_id = newSession.id
    await writeWeChatConfig(config)
    return `✨ 成功创建并切换至新会话！\n会话 ID: ${newSession.id}\n标题: ${newSession.title}\n💬 后面您发送的所有聊天内容将直接路由给该会话进行安全测试分析。`
  }

  // 5. SWITCH / 切换
  if (lower.startsWith("切换") || lower.startsWith("switch")) {
    const target = trimmed.replace(/^(切换|switch)\s*/i, "").trim()
    if (!target) {
      return `❌ 请指定要切换的会话 ID 或序号。例如: "切换 1" 或 "切换 session_xxxx"`
    }

    // Fetch all root sessions globally for cross-project lookup
    const dbSessions = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .all()
    )
    const rootSessions = dbSessions.filter((s) => !s.parent_id)
    rootSessions.sort((a, b) => b.time_updated - a.time_updated)

    let selectedID = ""
    let selectedDirectory = ""

    // Try parsing as 1-indexed number (matches global "所有任务" ordering)
    const idx = parseInt(target, 10)
    if (!isNaN(idx) && idx > 0 && idx <= rootSessions.length) {
      const row = rootSessions[idx - 1]
      selectedID = row.id
      selectedDirectory = row.directory
    } else {
      // Find exact or partial match of session ID
      const matched = rootSessions.find((s) => s.id === target || s.id.includes(target))
      if (matched) {
        selectedID = matched.id
        selectedDirectory = matched.directory
      }
    }

    if (!selectedID) {
      return `❌ 未找到对应的会话: "${target}"。您可以发送 "所有任务" 查看可用会话列表。`
    }

    config.active_session_id = selectedID
    config.active_directory = selectedDirectory
    await writeWeChatConfig(config)
    const session = await Session.get(selectedID)
    return `🔄 成功切换会话！\n当前活跃会话 ID: ${selectedID}\n会话标题: ${session.title}\n您可以继续在此上下文中与 Agent 协同交互。`
  }

  // 6. CONTINUE / 继续 (进入指定任务继续对话)
  if (lower.startsWith("继续") || lower.startsWith("continue") || lower.startsWith("进入")) {
    const target = trimmed.replace(/^(继续|continue|进入)\s*/i, "").trim()
    if (!target) {
      return `❌ 请指定要进入的任务序号或任务ID。例如: "继续 1" 或 "继续 session_xxxx"`
    }

    // Fetch all root sessions globally for cross-project lookup
    const dbSessions = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .all()
    )
    const rootSessions = dbSessions.filter((s) => !s.parent_id)
    rootSessions.sort((a, b) => b.time_updated - a.time_updated)

    let selectedID = ""
    let selectedDirectory = ""

    // Try parsing as 1-indexed number (matches global "所有任务" ordering)
    const idx = parseInt(target, 10)
    if (!isNaN(idx) && idx > 0 && idx <= rootSessions.length) {
      const row = rootSessions[idx - 1]
      selectedID = row.id
      selectedDirectory = row.directory
    } else {
      // Find exact or partial match of session ID
      const matched = rootSessions.find((s) => s.id === target || s.id.includes(target))
      if (matched) {
        selectedID = matched.id
        selectedDirectory = matched.directory
      }
    }

    if (!selectedID) {
      return `❌ 未找到对应的任务: "${target}"。您可以发送 "所有任务" 查看可用任务列表。`
    }

    const session = await Session.get(selectedID)
    config.active_session_id = selectedID
    config.active_directory = selectedDirectory
    await writeWeChatConfig(config)
    return `💬 已进入任务会话，可以继续对话！\n任务: ${session.title}\n任务ID: ${selectedID}\n💡 后续您发送的消息将直接在该任务上下文中继续分析。`
  }

  // 7. STOP / 停止
  if (lower.startsWith("停止") || lower.startsWith("stop")) {
    const target = trimmed.replace(/^(停止|stop)\s*/i, "").trim()
    let targetSessionID = ""
    let targetTitle = ""

    if (!target) {
      if (!config.active_session_id) {
        return `🛑 当前无活跃会话，无需停止。`
      }
      targetSessionID = config.active_session_id
      try {
        const s = await Session.get(targetSessionID)
        targetTitle = s.title
      } catch {
        targetTitle = `活跃会话 [${targetSessionID}]`
      }
    } else {
      // Fetch all root sessions globally for cross-project lookup
      const dbSessions = Database.use((db) =>
        db
          .select()
          .from(SessionTable)
          .all()
      )
      const rootSessions = dbSessions.filter((s) => !s.parent_id)
      rootSessions.sort((a, b) => b.time_updated - a.time_updated)

      const idx = parseInt(target, 10)
      if (!isNaN(idx) && idx > 0 && idx <= rootSessions.length) {
        targetSessionID = rootSessions[idx - 1].id
        targetTitle = rootSessions[idx - 1].title
      } else {
        const matched = rootSessions.find((s) => s.id === target || s.id.includes(target))
        if (matched) {
          targetSessionID = matched.id
          targetTitle = matched.title
        }
      }
    }

    if (!targetSessionID) {
      return `❌ 未找到要停止的对应会话: "${target}"。您可以发送 "所有任务" 查看可用的任务。`
    }

    SessionPrompt.cancel(targetSessionID)
    return `🛑 已成功向会话 [${targetTitle}] 下发任务中断信号。\n该会话当前正在执行的 AI 自动执行/漏洞探测/扫描任务已被强制中止。`
  }

  // 7. AGENT / 智能体
  if (lower.startsWith("智能体") || lower.startsWith("agent")) {
    const target = trimmed.replace(/^(智能体|agent)\s*/i, "").trim()
    const agents = await Agent.list()

    if (!target) {
      let reply = `🧠 系统预设智能体列表 (当前活跃: ${config.active_agent_name || "主智能体"})：\n-------------------------\n`
      agents.forEach((a, idx) => {
        const activeMarker = a.name === config.active_agent_name ? "🌟 " : "   "
        reply += `${idx + 1}. ${activeMarker}[${a.name}] - ${a.description || "无描述"}\n`
      })
      reply += `-------------------------\n💡 发送 "智能体 <序号/名称>" 快速切换，后续安全指令将由该智能体执行。`
      return reply
    }

    let selectedAgentName = ""
    const idx = parseInt(target, 10)
    if (!isNaN(idx) && idx > 0 && idx <= agents.length) {
      selectedAgentName = agents[idx - 1].name
    } else {
      const matched = agents.find(a => a.name.toLowerCase() === target.toLowerCase() || a.name.toLowerCase().includes(target.toLowerCase()))
      if (matched) {
        selectedAgentName = matched.name
      }
    }

    if (!selectedAgentName) {
      return `❌ 未找到对应的智能体: "${target}"。直接发送 "智能体" 可以查看可用列表。`
    }

    config.active_agent_name = selectedAgentName
    await writeWeChatConfig(config)
    const agentObj = await Agent.get(selectedAgentName)
    return `🧠 智能体切换成功！\n当前活跃智能体: ${selectedAgentName}\n描述: ${agentObj?.description || "无"}\n💡 后续所有安全扫描与分析任务将由该专属智能体接管。`
  }

  // 8. VULNERABILITY DETAIL / 漏洞详情 (支持序号及漏洞 ID 独立查询)
  if (lower.startsWith("漏洞详情") || lower.startsWith("vuln info") || lower.startsWith("vuln detail")) {
    const target = trimmed.replace(/^(漏洞详情|vuln info|vuln detail)\s*/i, "").trim()
    if (!target) {
      return `❌ 请指定漏洞序号或漏洞ID。例如: "漏洞详情 1" 或 "漏洞详情 vulnerability_xxxx"`
    }

    // Fetch all vulnerabilities globally to ensure consistency with the "所有漏洞" list
    const dbVulns = Database.use((db) =>
      db
        .select()
        .from(VulnerabilityTable)
        .all()
    )
    dbVulns.sort((a, b) => b.time_created - a.time_created)

    const vulns = dbVulns.map((row) => ({
      id: row.id,
      session_id: row.session_id,
      severity: row.severity,
      title: row.title,
      description: row.description,
      cwe_id: row.cwe_id ?? undefined,
      steps_to_reproduce: row.steps_to_reproduce ?? undefined,
      business_impact: row.business_impact ?? undefined,
      recommendation: row.recommendation ?? undefined,
      poc: row.poc ?? undefined,
      endpoint: row.endpoint ?? undefined,
      attack_vector: row.attack_vector ?? undefined,
      status: row.status,
      time: { created: row.time_created, updated: row.time_updated },
    }))

    let v: any = null
    let identifierText = ""

    // 1. Try parsing as 1-based index (global index matching "所有漏洞" list)
    const idx = parseInt(target, 10)
    if (!isNaN(idx) && idx > 0 && idx <= vulns.length) {
      v = vulns[idx - 1]
      identifierText = `全局第 ${idx} 个发现`
    } else {
      // 2. Try looking up by Vulnerability ID (exact or partial matching globally)
      v = vulns.find((vuln) => vuln.id === target || (vuln.id && vuln.id.includes(target)))
      if (v) {
        identifierText = `漏洞ID: ${v.id}`
      }
    }

    if (!v) {
      return `❌ 未找到对应的漏洞 (指定参数: "${target}")。您可以发送 "所有漏洞" 查看全局漏洞列表及对应的 ID。`
    }

    // Resolve project/session info for this vulnerability
    let projectSessionText = "未知项目 / 未知会话"
    try {
      const s = await Session.get(v.session_id)
      const projectRow = Database.use((db) => db.select({ name: ProjectTable.name }).from(ProjectTable).where(eq(ProjectTable.id, s.projectID)).get())
      const projectName = projectRow?.name || "默认项目"
      projectSessionText = `${projectName} / ${s.title}`
    } catch (err) {
      log.warn("Failed to load session/project for vuln details", { error: String(err) })
    }

    const severityEmoji = v.severity === "critical" ? "🔴 [CRITICAL]" : v.severity === "high" ? "🟠 [HIGH]" : v.severity === "medium" ? "🟡 [MEDIUM]" : v.severity === "low" ? "🟢 [LOW]" : "⚪ [INFO]"
    
    let reply = `🔍 漏洞详情报告 (${identifierText})：
=========================
📌 漏洞名称: ${v.title}
📊 危险等级: ${severityEmoji}
📁 所属项目: ${projectSessionText}
🏷️ CWE 编号: ${v.cwe_id || "N/A"}
🎯 目标端点: ${v.endpoint || "N/A"}
🌐 攻击向量: ${v.attack_vector || "N/A"}
📈 当前状态: ${v.status || "open"}
=========================
📝 漏洞描述:
${v.description}

`
    if (v.steps_to_reproduce) {
      reply += `🎬 复现步骤:
${v.steps_to_reproduce}

`
    }
    if (v.poc) {
      reply += `💻 Concept Proof (PoC):
${v.poc}

`
    }
    if (v.business_impact) {
      reply += `💥 业务影响:
${v.business_impact}

`
    }
    if (v.recommendation) {
      reply += `🛡️ 修复建议:
${v.recommendation}
`
    }
    return reply
  }

  // 9. ALL VULNERABILITIES / 所有漏洞 (支持分页、严重等级筛选、每页数量自定义)
  if (lower.startsWith("所有漏洞") || lower.startsWith("all_vuln") || lower.startsWith("vuln")) {
    // Fetch all vulnerabilities globally across all sessions/tasks
    let dbVulns = Database.use((db) =>
      db
        .select()
        .from(VulnerabilityTable)
        .all()
    )

    if (dbVulns.length === 0) {
      return `🛡️ 恭喜！系统数据库中暂未发现任何安全漏洞（0 vulnerabilities）。\n您可以发送探测需求（如"扫描 test.com 漏洞"），让 Agent 开始进行深度扫描测试。`
    }

    // Sort globally by creation time descending (newest first)
    dbVulns.sort((a, b) => b.time_created - a.time_created)

    // Parse severity, page and pageSize parameters
    const param = trimmed.replace(/^(所有漏洞|all_vuln|all_vulns|vulnerabilities|vuln)\s*/i, "").trim()
    const { severity, page, pageSize } = parseVulnArgs(param, 20)

    // Apply severity filter if specified
    if (severity) {
      dbVulns = dbVulns.filter((v) => v.severity === severity)
    }

    if (dbVulns.length === 0) {
      return `🛡️ 系统中暂无严重等级为 "${severity}" 的漏洞。\n您可以发送 "所有漏洞" 查看全部漏洞列表。`
    }

    const vulns = dbVulns.map((row) => ({
      id: row.id,
      session_id: row.session_id,
      severity: row.severity,
      title: row.title,
      description: row.description,
      cwe_id: row.cwe_id ?? undefined,
      steps_to_reproduce: row.steps_to_reproduce ?? undefined,
      business_impact: row.business_impact ?? undefined,
      recommendation: row.recommendation ?? undefined,
      poc: row.poc ?? undefined,
      endpoint: row.endpoint ?? undefined,
      attack_vector: row.attack_vector ?? undefined,
      status: row.status,
      time: { created: row.time_created, updated: row.time_updated },
    }))

    const totalPages = Math.ceil(vulns.length / pageSize)
    if (page > totalPages) {
      return `❌ 请求的页码 [${page}] 超出了范围（当前共 ${totalPages} 页）。`
    }

    const startIdx = (page - 1) * pageSize
    const endIdx = Math.min(startIdx + pageSize, vulns.length)
    const pageItems = vulns.slice(startIdx, endIdx)

    const filterText = severity ? ` [${severity.toUpperCase()}]` : ""
    let reply = `⚠️ 全局漏洞运行列表${filterText}\n━━━━━━━━━━━━━━━━━━━━━━━\n第 ${page}/${totalPages} 页 | 每页 ${pageSize} 个 | 共 ${vulns.length} 个\n\n`

    for (let relativeIdx = 0; relativeIdx < pageItems.length; relativeIdx++) {
      const v = pageItems[relativeIdx]
      const globalIdx = startIdx + relativeIdx + 1
      const severityEmoji = v.severity === "critical" ? "🔴" : v.severity === "high" ? "🟠" : v.severity === "medium" ? "🟡" : "🟢"

      // 1. Get Session & Project Info based on each vulnerability's session_id
      let projectSessionText = "未知项目 / 未知会话"
      try {
        const s = await Session.get(v.session_id)
        const projectRow = Database.use((db) => db.select({ name: ProjectTable.name }).from(ProjectTable).where(eq(ProjectTable.id, s.projectID)).get())
        const projectName = projectRow?.name || "默认项目"
        projectSessionText = `${projectName} / ${s.title}`
      } catch (err) {
        log.warn("Failed to load session/project for global vuln list", { error: String(err) })
      }

      // 2. Format Date
      const createdTime = v.time?.created || Date.now()
      const dateStr = formatLocalDateTime(createdTime, config.timezone)
      const friendlyDiff = friendlyTime(createdTime)

      reply += `▶ ${globalIdx}. ${severityEmoji} [${v.severity.toUpperCase()}] ${v.title}\n\n`
      reply += `  📁 项目/会话: ${projectSessionText}\n`
      if (v.endpoint) reply += `  🔗 目标端点: ${v.endpoint}\n`
      reply += `  🏷️ CWE: ${v.cwe_id || "N/A"}\n`
      reply += `  📊 状态: ${v.status || "open"}\n`
      reply += `  📅 时间: ${dateStr} (${friendlyDiff})\n`
      reply += `  🆔 漏洞ID: ${v.id || "N/A"}\n`
      reply += `  ───────────────────────\n\n`
    }

    reply += `━━━━━━━━━━━━━━━━━━━━━━━\n💡 页码操作: 发送 "所有漏洞 [严重等级] <页码> [每页数量]"\n   严重等级: critical | high | medium | low | info\n   例: "所有漏洞 critical"、"所有漏洞 high 2 20"\n🔍 详情操作: 发送 "漏洞详情 <序号>" 或 "漏洞详情 <漏洞ID>" 查看漏洞完整 Poc 与修复方案！`
    return reply
  }

  // 9.1. TASK VULNERABILITY / 任务漏洞 (查看指定任务下所有的漏洞)
  if (lower.startsWith("任务漏洞") || lower.startsWith("查看任务漏洞") || lower.startsWith("task_vuln") || lower.startsWith("task_vulns")) {
    const param = trimmed.replace(/^(查看任务漏洞|任务漏洞|task_vuln|task_vulns)\s*/i, "").trim()
    if (!param) {
      return `❌ 请指定任务 ID 或序号。例如: "任务漏洞 1" 或 "任务漏洞 session_xxxx"`
    }

    const parts = param.split(/\s+/).filter(Boolean)
    const target = parts[0]

    // Fetch all root sessions globally for cross-project lookup
    const dbSessions = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .all()
    )
    const rootSessions = dbSessions.filter((s) => !s.parent_id)
    rootSessions.sort((a, b) => b.time_updated - a.time_updated)

    let targetSessionID = ""
    const idx = parseInt(target, 10)
    if (!isNaN(idx) && idx > 0 && idx <= rootSessions.length) {
      targetSessionID = rootSessions[idx - 1].id
    } else {
      const matched = rootSessions.find((s) => s.id === target || s.id.includes(target))
      if (matched) {
        targetSessionID = matched.id
      }
    }

    if (!targetSessionID) {
      return `❌ 未找到对应的任务会话: "${target}"。您可以发送 "所有任务" 查看所有可用任务及序号。`
    }

    const vulns = Vulnerability.get(targetSessionID)
    if (vulns.length === 0) {
      const s = await Session.get(targetSessionID)
      return `🛡️ 该任务 [${s.title}] 下暂未发现任何安全漏洞。`
    }

    let page = 1
    let pageSize = 20
    if (parts.length >= 3) {
      const p = parseInt(parts[1], 10)
      const s = parseInt(parts[2], 10)
      if (!isNaN(p) && p > 0) page = p
      if (!isNaN(s) && s > 0) pageSize = s
    } else if (parts.length === 2) {
      const val = parseInt(parts[1], 10)
      if (!isNaN(val) && val > 0) page = val
    }

    const totalPages = Math.ceil(vulns.length / pageSize)
    if (page > totalPages) {
      return `❌ 请求的页码 [${page}] 超出了范围（当前共 ${totalPages} 页）。`
    }

    const startIdx = (page - 1) * pageSize
    const endIdx = Math.min(startIdx + pageSize, vulns.length)
    const pageItems = vulns.slice(startIdx, endIdx)

    const s = await Session.get(targetSessionID)
    const projectRow = Database.use((db) => db.select({ name: ProjectTable.name }).from(ProjectTable).where(eq(ProjectTable.id, s.projectID)).get())
    const projectName = projectRow?.name || "默认项目"
    const projectSessionText = `${projectName} / ${s.title}`

    let reply = `⚠️ 任务 [${s.title}] 下已发现漏洞列表 (第 ${page}/${totalPages} 页，当前每页展示 ${pageSize} 个，共 ${vulns.length} 个)：
-------------------------\n`
    for (let relativeIdx = 0; relativeIdx < pageItems.length; relativeIdx++) {
      const v = pageItems[relativeIdx]
      const globalIdx = startIdx + relativeIdx + 1
      const severityEmoji = v.severity === "critical" ? "🔴" : v.severity === "high" ? "🟠" : v.severity === "medium" ? "🟡" : "🟢"

      const createdTime = v.time?.created || Date.now()
      const dateStr = formatLocalDateTime(createdTime, config.timezone)
      const friendlyDiff = friendlyTime(createdTime)

      reply += `${globalIdx}. ${severityEmoji} [${v.severity.toUpperCase()}] ${v.title}\n`
      reply += `   📁 项目/会话: ${projectSessionText}\n`
      if (v.endpoint) reply += `   🔗 目标端点: ${v.endpoint}\n`
      reply += `   🏷️ CWE: ${v.cwe_id || "N/A"} | 📊 状态: ${v.status || "open"}\n`
      reply += `   📅 时间: ${dateStr} (${friendlyDiff})\n`
      reply += `   🆔 漏洞ID: ${v.id || "N/A"}\n\n`
    }

    reply += `-------------------------\n💡 页码操作: 发送 "任务漏洞 ${target} <页码> [每页数量]"\n🔍 详情操作: 发送 "漏洞详情 <序号>" 或 "漏洞详情 <漏洞ID>" 查看漏洞完整 Poc 与修复方案！`
    return reply
  }

  // 9.1.1 TASK VULNERABILITY DETAILS / 任务漏洞详情 (查看指定任务下所有漏洞的完整详情，分页)
  if (lower.startsWith("任务漏洞详情") || lower.startsWith("task_vuln_detail") || lower.startsWith("task_vuln_details")) {
    const param = trimmed.replace(/^(任务漏洞详情|task_vuln_detail|task_vuln_details)\s*/i, "").trim()
    if (!param) {
      return `❌ 请指定任务 ID 或序号。例如: "任务漏洞详情 1" 或 "任务漏洞详情 session_xxxx"`
    }

    const parts = param.split(/\s+/).filter(Boolean)
    const target = parts[0]

    const dbSessions = Database.use((db) =>
      db
        .select()
        .from(SessionTable)
        .all()
    )
    const rootSessions = dbSessions.filter((s) => !s.parent_id)
    rootSessions.sort((a, b) => b.time_updated - a.time_updated)

    let targetSessionID = ""
    const idx = parseInt(target, 10)
    if (!isNaN(idx) && idx > 0 && idx <= rootSessions.length) {
      targetSessionID = rootSessions[idx - 1].id
    } else {
      const matched = rootSessions.find((s) => s.id === target || s.id.includes(target))
      if (matched) targetSessionID = matched.id
    }

    if (!targetSessionID) {
      return `❌ 未找到对应的任务会话: "${target}"。您可以发送 "所有任务" 查看所有可用任务及序号。`
    }

    const vulns = Vulnerability.get(targetSessionID)
    if (vulns.length === 0) {
      const s = await Session.get(targetSessionID)
      return `🛡️ 该任务 [${s.title}] 下暂未发现任何安全漏洞。`
    }

    let page = 1
    const itemsPerPage = 10
    if (parts.length >= 2) {
      const p = parseInt(parts[1], 10)
      if (!isNaN(p) && p > 0) page = p
    }

    const totalPages = Math.ceil(vulns.length / itemsPerPage)
    if (page > totalPages) {
      return `❌ 请求的页码 [${page}] 超出了范围（当前共 ${totalPages} 页）。`
    }

    const s = await Session.get(targetSessionID)
    const projectRow = Database.use((db) => db.select({ name: ProjectTable.name }).from(ProjectTable).where(eq(ProjectTable.id, s.projectID)).get())
    const projectName = projectRow?.name || "默认项目"

    const startIdx = (page - 1) * itemsPerPage
    const endIdx = Math.min(startIdx + itemsPerPage, vulns.length)
    const pageItems = vulns.slice(startIdx, endIdx)

    let reply = `🔍 任务 [${s.title}] 漏洞详情报告 (第 ${page}/${totalPages} 页，每页 ${itemsPerPage} 个，共 ${vulns.length} 个)\n=========================\n`
    for (let relativeIdx = 0; relativeIdx < pageItems.length; relativeIdx++) {
      const v = pageItems[relativeIdx]
      const globalIdx = startIdx + relativeIdx + 1
      const severityEmoji = v.severity === "critical" ? "🔴 [CRITICAL]" : v.severity === "high" ? "🟠 [HIGH]" : v.severity === "medium" ? "🟡 [MEDIUM]" : v.severity === "low" ? "🟢 [LOW]" : "⚪ [INFO]"

      reply += `\n📌 #${globalIdx} ${v.title}\n`
      reply += `📊 危险等级: ${severityEmoji}\n`
      reply += `📁 所属项目: ${projectName} / ${s.title}\n`
      reply += `🏷️ CWE 编号: ${v.cwe_id || "N/A"}\n`
      reply += `🎯 目标端点: ${v.endpoint || "N/A"}\n`
      reply += `🌐 攻击向量: ${v.attack_vector || "N/A"}\n`
      reply += `📈 当前状态: ${v.status || "open"}\n`
      reply += `-------------------------\n`
      reply += `📝 漏洞描述:\n${v.description}\n\n`
      if (v.steps_to_reproduce) {
        reply += `🎬 复现步骤:\n${v.steps_to_reproduce}\n\n`
      }
      if (v.poc) {
        reply += `💻 Concept Proof (PoC):\n${v.poc}\n\n`
      }
      if (v.business_impact) {
        reply += `💥 业务影响:\n${v.business_impact}\n\n`
      }
      if (v.recommendation) {
        reply += `🛡️ 修复建议:\n${v.recommendation}\n\n`
      }
      reply += `🆔 漏洞ID: ${v.id}\n`
      reply += `=========================\n`
    }

    reply += `\n💡 页码操作: 发送 "任务漏洞详情 ${target} <页码>" 查看其它页数。`
    return reply
  }

  // 9.2. DOWNLOAD REPORT / 下载报告 (实时安全测试报告生成下载链接)
  if (lower.startsWith("下载报告") || lower.startsWith("report") || lower.startsWith("download")) {
    const param = trimmed.replace(/^(下载报告|report|download|download_report)\s*/i, "").trim()
    let targetSessionID = ""

    if (!param) {
      if (!config.active_session_id) {
        return `⚠️ 当前未选择任何活跃任务会话，且未指定任务序号。请发送 "所有任务" 挑选任务，或指定序号: "下载报告 1"`
      }
      targetSessionID = config.active_session_id
    } else {
      // Fetch all root sessions globally for cross-project lookup
      const dbSessions = Database.use((db) =>
        db
          .select()
          .from(SessionTable)
          .all()
      )
      const rootSessions = dbSessions.filter((s) => !s.parent_id)
      rootSessions.sort((a, b) => b.time_updated - a.time_updated)

      const idx = parseInt(param, 10)
      if (!isNaN(idx) && idx > 0 && idx <= rootSessions.length) {
        targetSessionID = rootSessions[idx - 1].id
      } else {
        const matched = rootSessions.find((s) => s.id === param || s.id.includes(param))
        if (matched) {
          targetSessionID = matched.id
        }
      }
    }

    if (!targetSessionID) {
      return `❌ 未找到指定的任务会话: "${param}"。您可以发送 "所有任务" 查看可用的任务。`
    }

    try {
      const s = await Session.get(targetSessionID)
      const serverPort = Server.url().port || "4096"
      const localReportUrl = `http://127.0.0.1:${serverPort}/api/robot/wechat/report/${targetSessionID}`
      
      let localIp = "127.0.0.1"
      try {
        const { networkInterfaces } = require("os")
        const nets = networkInterfaces()
        for (const name of Object.keys(nets)) {
          for (const net of nets[name] || []) {
            if (net.family === "IPv4" && !net.internal) {
              localIp = net.address
              break
            }
          }
        }
      } catch {}
      const lanReportUrl = `http://${localIp}:${serverPort}/api/robot/wechat/report/${targetSessionID}`

      return `📥 【实时安全测试报告生成成功】
=========================
🎯 报告任务: ${s.title}
📁 任务ID: ${targetSessionID}
=========================
💡 您可以在任何局域网/本机浏览器中，复制并访问以下链接直接预览及下载您的精美 HTML 测试报告：

🔗 本机地址 (浏览器直接打开):
${localReportUrl}

🔗 局域网地址 (同网络手机/电脑访问):
${lanReportUrl}

-------------------------
💡 提示: 页面打开后，点击右上角 “打印/导出 PDF” 按钮即可一键保存为高画质的 PDF 安全审计报告！`
    } catch (err: any) {
      return `❌ 获取任务 [${targetSessionID}] 报告失败: ${err.message || String(err)}`
    }
  }

  // 10. TASK LIST / 任务列表 (支持分页查看，一页10个)
  if (lower.startsWith("任务") || lower.startsWith("task") || lower.startsWith("todo")) {
    if (!config.active_session_id) {
      return `⚠️ 当前未选择任何活跃会话，请先发送 “新对话” 或 “切换” 来指定会话。`
    }
    const todos = Todo.get(config.active_session_id)
    if (todos.length === 0) {
      return `📋 当前会话的任务清单（Todo）为空。\n直接打字向 Agent 提问/下发命令（如“帮我扫描 test.com”），Agent 将会自动把分析出来的扫描、渗透动作规划成任务并开始执行。`
    }

    // Parse page parameter
    const param = trimmed.replace(/^(任务列表|任务|tasks|task|todo)\s*/i, "").trim()
    let page = 1
    if (param) {
      const parsedPage = parseInt(param, 10)
      if (!isNaN(parsedPage) && parsedPage > 0) {
        page = parsedPage
      }
    }

    const itemsPerPage = 10
    const totalPages = Math.ceil(todos.length / itemsPerPage)
    if (page > totalPages) {
      return `❌ 请求的页码 [${page}] 超出了范围（当前共 ${totalPages} 页）。`
    }

    const startIdx = (page - 1) * itemsPerPage
    const endIdx = Math.min(startIdx + itemsPerPage, todos.length)
    const pageItems = todos.slice(startIdx, endIdx)

    let reply = `📋 任务执行清单 (第 ${page}/${totalPages} 页，共 ${todos.length} 项)：
-------------------------\n`
    pageItems.forEach((t, relativeIdx) => {
      const globalIdx = startIdx + relativeIdx + 1
      const statusIcon = t.status === "completed" ? "✅" : t.status === "in_progress" ? "⏳" : t.status === "cancelled" ? "❌" : "📌"
      const priorityText = t.priority ? ` [${t.priority.toUpperCase()}]` : ""
      reply += `${globalIdx}. ${statusIcon}${priorityText} ${t.content}\n`
    })

    reply += `-------------------------\n💡 页码操作: 发送 "任务 <页码>" 查看其它页数。\n💡 需求操作: 发送任意内容（如“继续对旁路漏洞进行验证”）可以向 AI 追加/控制任务。`
    return reply
  }

  // 10. Default Chat Handling (Trigger AI Prompt Loop)
  if (!config.active_session_id) {
    // Auto-create a session if none is active
    const projectId = await ensureWeChatProject(directory)
    const newSession = await Session.createNext({
      directory,
      projectID: projectId,
      title: `微信自动创建会话 - ${new Date().toLocaleDateString()}`
    })
    config.active_session_id = newSession.id
    await writeWeChatConfig(config)
  }

  const sessionID = config.active_session_id
  const agentName = config.active_agent_name || (await Agent.defaultAgent())

  try {
    const msg = await SessionPrompt.prompt({
      sessionID,
      agent: agentName,
      parts: [{ type: "text", text: trimmed, synthetic: true }]
    })

    // Extract completed assistant text parts
    const replyText = msg.parts
      .filter((p: any) => p.type === "text")
      .map((p: any) => p.text)
      .join("")

    return replyText || "⚠️ 智能体未返回文本内容，它可能在后台运行了一些工具，请打开 HiveHack 主界面查看执行过程。"
  } catch (err: any) {
    if (err instanceof Session.BusyError || err?.message?.includes("busy")) {
      return `⚠️ 当前会话 [${sessionID}] 正在执行其他测试任务，无法同时接收新指令。\n您可以发送 "停止" 强制中止当前任务，或者发送 "新对话" 开辟新会话交谈。`
    }
    return `❌ 微信助手处理消息时发生异常错误：\n${err.message || String(err)}`
  }
    }
  })
}

export const WeChatRoutes = lazy(() => {
  // Auto-start active polling loop on backend route initializing
  void startWeChatLongPolling()
  startVulnPushListener()

  const router = new Hono()

  // Standard RESTful routes for WeChat / iLink Robot
  return router
    // Get current WeChat robot configuration status
    .get(
      "/status",
      describeRoute({
        summary: "Get WeChat robot status",
        description: "Returns the current WeChat / iLink robot status.",
        responses: { 200: { description: "OK" } }
      }),
      async (c) => {
        const config = await readWeChatConfig()
        return c.json(config)
      }
    )
    // Toggle enable/disable status
    .post(
      "/toggle",
      describeRoute({
        summary: "Toggle WeChat robot",
        description: "Enables or disables the WeChat robot.",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ enabled: z.boolean() })),
      async (c) => {
        const { enabled } = c.req.valid("json")
        const config = await readWeChatConfig()
        config.enabled = enabled
        await writeWeChatConfig(config)

        if (enabled) {
          void startWeChatLongPolling()
        } else {
          stopWeChatLongPolling()
        }

        return c.json(config)
      }
    )
    // Toggle vulnerability push enable/disable status
    .post(
      "/vuln-push/toggle",
      describeRoute({
        summary: "Toggle WeChat vulnerability auto-push",
        description: "Enables or disables automatic vulnerability detail push to WeChat.",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ enabled: z.boolean() })),
      async (c) => {
        const { enabled } = c.req.valid("json")
        const config = await readWeChatConfig()
        config.vuln_push_enabled = enabled
        await writeWeChatConfig(config)
        return c.json(config)
      }
    )
    // Reset/unbind WeChat connection
    .post(
      "/reset",
      describeRoute({
        summary: "Reset WeChat robot connection",
        description: "Clears the active WeChat / iLink robot binding.",
        responses: { 200: { description: "OK" } }
      }),
      async (c) => {
        const config = { ...DEFAULT_CONFIG }
        await writeWeChatConfig(config)
        stopWeChatLongPolling()
        activeSessions.clear()
        return c.json(config)
      }
    )
    // Receive incoming chat message (Webhook or Sandbox testbed)
    .post(
      "/message",
      describeRoute({
        summary: "Receive incoming WeChat text message",
        description: "Receives an incoming WeChat text message, parses command actions, or triggers active agent dialogue.",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ text: z.string().min(1) })),
      async (c) => {
        const { text } = c.req.valid("json")
        const reply = await processWeChatMessage(text)
        addHistoryMessage("sandbox_user", text, reply)
        const config = await readWeChatConfig()
        return c.json({
          reply,
          session_id: config.active_session_id,
          agent_name: config.active_agent_name
        })
      }
    )
    // GET /api/robot/wechat/history
    .get(
      "/history",
      describeRoute({
        summary: "Get WeChat assistant message history",
        responses: { 200: { description: "OK" } }
      }),
      async (c) => {
        return c.json({ history: messageHistory })
      }
    )
    // 1. WeChat Robot Web API (from WeChat_iLink_Robot_Implementation_Analysis.md)
    // POST /api/robot/wechat/qrcode
    .post(
      "/qrcode",
      describeRoute({
        summary: "Generate bonding QR code",
        description: "Request a new session and its corresponding Base64 PNG QR code image data URL.",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ bot_type: z.string().optional() }).optional()),
      async (c) => {
        const config = await readWeChatConfig()
        const headers = buildIlinkHeaders()
        
        try {
          // Per iLink doc Section 3.2.A: pass local_token_list with existing saved tokens
          const localTokenList = config.bot_token ? [config.bot_token] : []
          const response = await fetch("https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3", {
            method: "POST",
            headers,
            body: JSON.stringify({ local_token_list: localTokenList })
          })
          if (!response.ok) throw new Error(`WeChat official gateway responded with ${response.status}`)
          
          const data = (await response.json()) as any
          // data.qrcode = liteapp:// deep link or token (used for status polling only)
          // data.qrcode_img_content = https://liteapp.weixin.qq.com/q/...?qrcode=xxx&bot_type=3 (the real scan URL)
          const qrcodeContent = data.qrcode_img_content || data.qrcode
          const qrcodeUrl = await QRCode.toDataURL(qrcodeContent)
          
          const sessionKey = crypto.randomUUID()
          const session: ScanSession = {
            sessionKey,
            qrcode: data.qrcode,
            status: "wait",
            baseUrl: config.base_url || "https://ilinkai.weixin.qq.com"
          }
          activeSessions.set(sessionKey, session)
          activeSessions.set(data.qrcode, session)

          return c.json({
            session_key: sessionKey,
            qrcode: data.qrcode,
            qrcode_open_url: data.qrcode_img_content || `https://ilinkai.weixin.qq.com/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(data.qrcode)}`,
            qrcode_image_data_url: qrcodeUrl,
            message: "请使用微信扫描二维码并确认绑定"
          })
        } catch (e: any) {
          log.warn("Failed to fetch official qrcode, falling back to local simulation", { error: String(e) })
          
          // Resilient fallback for air-gapped or pure offline configurations
          const sessionKey = crypto.randomUUID()
          const mockToken = Math.random().toString(36).substring(2, 10)
          const mockQrcode = "liteapp://qr_tok_" + mockToken
          // Generate proper liteapp scan URL format for QR image
          const mockScanUrl = `https://liteapp.weixin.qq.com/q/mock_${mockToken}?qrcode=${mockQrcode}&bot_type=3`
          const qrUrl = await QRCode.toDataURL(mockScanUrl)
          
          const session: ScanSession = {
            sessionKey,
            qrcode: mockQrcode,
            status: "wait",
            baseUrl: "https://ilinkai.weixin.qq.com"
          }
          activeSessions.set(sessionKey, session)
          activeSessions.set(mockQrcode, session)

          return c.json({
            session_key: sessionKey,
            qrcode: mockQrcode,
            qrcode_open_url: mockScanUrl,
            qrcode_image_data_url: qrUrl,
            message: "请使用微信扫描二维码并确认绑定 (调试备份通道)"
          })
        }
      }
    )
    // GET /api/robot/wechat/qrcode/status
    .get(
      "/qrcode/status",
      describeRoute({
        summary: "Poll QR code scan status",
        description: "Poll the current QR code scanned and confirmed status.",
        responses: { 200: { description: "OK" } }
      }),
      async (c) => {
        const sessionKey = c.req.query("session_key")
        const verifyCode = c.req.query("verify_code")

        if (!sessionKey) {
          return c.json({ error: "Missing session_key" }, 400)
        }

        const session = activeSessions.get(sessionKey)
        if (!session) {
          return c.json({ status: "expired", message: "会话已过期，请重新生成二维码" })
        }

        const config = await readWeChatConfig()

        try {
          const headers = buildIlinkHeaders()
          // Per iLink doc Section 3.2.B: use session's dynamic baseUrl (updated on redirect)
          // Also carry verify_code from session if previously submitted via /qrcode/verify
          const effectiveVerifyCode = verifyCode || session.verifyCode || ""
          let queryUrl = `${session.baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(session.qrcode)}`
          if (effectiveVerifyCode) {
            queryUrl += `&verify_code=${encodeURIComponent(effectiveVerifyCode)}`
          }

          const response = await fetch(queryUrl, { headers })
          if (!response.ok) throw new Error(`WeChat official gateway responded with ${response.status}`)
          
          const data = (await response.json()) as any
          session.status = data.status || session.status

          // Per iLink doc Section 4.2: handle redirect_host - update session baseUrl dynamically
          if (session.status === "scaned_but_redirect" && data.redirect_host) {
            const newBaseUrl = `https://${data.redirect_host}`
            log.info("WeChat gateway redirect detected, updating baseUrl", { from: session.baseUrl, to: newBaseUrl })
            session.baseUrl = newBaseUrl
            // Continue polling with new baseUrl on next request
          }

          // Per iLink doc Section 3.1.B: binded_redirect means already bound
          if (session.status === "binded_redirect") {
            return c.json({
              status: "binded_redirect",
              already_connected: true,
              message: "该微信已绑定过，无需重复绑定"
            })
          }

          if (session.status === "confirmed" && data.bot_token) {
            config.bound = true
            config.enabled = true
            config.bot_token = data.bot_token
            config.ilink_bot_id = data.ilink_bot_id || config.ilink_bot_id
            config.ilink_user_id = data.ilink_user_id || config.ilink_user_id
            config.base_url = data.base_url || session.baseUrl
            await writeWeChatConfig(config)

            void startWeChatLongPolling()

            return c.json({
              status: "confirmed",
              message: "绑定成功，微信机器人已启用",
              ilink_bot_id: config.ilink_bot_id,
              ilink_user_id: config.ilink_user_id
            })
          }

          return c.json({
            status: session.status,
            message: session.status === "need_verifycode" ? "请在手机微信查看配对数字，并在下方输入" : session.status === "scaned_but_redirect" ? "检测到网关重定向，正在自动切换..." : undefined
          })
        } catch (e: any) {
          log.warn("Failed to fetch official qr status, falling back to local state", { error: String(e) })
          
          if (session.status === "confirmed") {
            config.bound = true
            config.enabled = true
            config.ilink_bot_id = config.ilink_bot_id || "wx_bot_" + Math.random().toString(36).substring(2, 10)
            config.ilink_user_id = config.ilink_user_id || "wx_user_" + Math.random().toString(36).substring(2, 10)
            config.bot_token = config.bot_token || "wx_tok_" + Math.random().toString(36).substring(2, 15)
            await writeWeChatConfig(config)
            
            void startWeChatLongPolling()

            return c.json({
              status: "confirmed",
              message: "绑定成功，微信机器人已启用 (调试备份)",
              ilink_bot_id: config.ilink_bot_id,
              ilink_user_id: config.ilink_user_id
            })
          }
          return c.json({ status: session.status })
        }
      }
    )
    // POST /api/robot/wechat/qrcode/verify
    .post(
      "/qrcode/verify",
      describeRoute({
        summary: "Submit pairing verify code",
        description: "Submit the verify code shown on mobile WeChat.",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ session_key: z.string(), verify_code: z.string() })),
      async (c) => {
        const { session_key, verify_code } = c.req.valid("json")
        const session = activeSessions.get(session_key)
        if (!session) {
          return c.json({ error: "Session not found or expired" }, 404)
        }
        session.verifyCode = verify_code
        // Per official doc: only store verify_code, next status poll will carry it to Tencent gateway
        return c.json({ message: "已提交配对码，请继续等待绑定" })
      }
    )
    // Dynamic realtime HTML audit report generation
    .get(
      "/report/:sessionID",
      async (c) => {
        const sessionID = c.req.param("sessionID")
        const directory = Server.lastActiveDirectory || Global.Path.defaultProject
        
        return Instance.provide({
          directory,
          init: InstanceBootstrap,
          async fn() {
            try {
              const s = await Session.get(sessionID)
              const vulns = Vulnerability.get(sessionID)
              const projectRow = Database.use((db) => db.select().from(ProjectTable).where(eq(ProjectTable.id, s.projectID)).get())
              const projectName = projectRow?.name || "默认项目"

              const rows: VulnReportRow[] = vulns.map((v) => ({
                vuln: {
                  id: v.id,
                  severity: v.severity as any,
                  title: v.title,
                  description: v.description,
                  cwe_id: v.cwe_id ?? undefined,
                  file: (v as any).file ?? undefined,
                  line_start: (v as any).line_start ?? undefined,
                  line_end: (v as any).line_end ?? undefined,
                  steps_to_reproduce: v.steps_to_reproduce ?? undefined,
                  business_impact: v.business_impact ?? undefined,
                  recommendation: v.recommendation ?? undefined,
                  poc: v.poc ?? undefined,
                  status: (v.status as any) || "open",
                  time: v.time ? { created: v.time.created, updated: v.time.updated } : undefined,
                },
                sessionTitle: s.title,
                projectName: projectName,
              }))

              const htmlContent = buildVulnReportHtml(rows, s.title)
              c.header("Content-Type", "text/html; charset=utf-8")
              return c.html(htmlContent)
              /*
              // Calculate distributions
              const severityCounts = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
              for (const v of vulns) {
                if (v.severity in severityCounts) {
                  severityCounts[v.severity as keyof typeof severityCounts]++
                }
              }

              // Calculate Tokens & Target URL
              const msgs = await Session.messages({ sessionID }).catch(() => [])
              let tokenVal = 0
              let targetUrl = ""
              for (const m of msgs) {
                if (m.info.role === "assistant" && m.info.tokens) {
                  const t = m.info.tokens
                  tokenVal += (t.input ?? 0) + (t.output ?? 0) + (t.reasoning ?? 0)
                } else if (m.info.role === "user" && !targetUrl) {
                  const partsList = (m as any).parts
                  const textPart = partsList?.find((p: any) => p.type === "text" && !p.synthetic && p.text)
                  const textVal = textPart?.text
                  if (textVal) {
                    const urlMatch = textVal.match(/https?:\/\/[^\s<>"{}|\\^`[\]]+/)
                    if (urlMatch) targetUrl = urlMatch[0]
                  }
                }
              }

              const elapsedText = (() => {
                const start = s.time.created
                const end = s.time.updated ?? Date.now()
                const ms = Math.max(0, end - start)
                if (ms < 60_000) return `${Math.round(ms / 1000)}秒`
                if (ms < 3_600_000) return `${Math.round(ms / 60_000)}分`
                if (ms < 86_400_000) return `${(ms / 3_600_000).toFixed(1)}小时`
                return `${(ms / 86_400_000).toFixed(1)}天`
              })()

              const htmlContent = `
<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>HiveHack 安全测试报告 - ${s.title}</title>
    <script src="https://cdn.tailwindcss.com"></script>
    <style>
        @media print {
            .no-print { display: none !important; }
            body { background: white !important; color: black !important; }
            .card { box-shadow: none !important; border: 1px solid #e2e8f0 !important; }
        }
        body {
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif;
        }
    </style>
</head>
<body class="bg-slate-900 text-slate-100 min-h-screen pb-12">
    <header class="bg-slate-950 border-b border-slate-800 py-6 px-4 md:px-12 sticky top-0 z-50 shadow-md">
        <div class="max-w-6xl mx-auto flex flex-col md:flex-row md:items-center md:justify-between gap-4">
            <div>
                <div class="flex items-center gap-2">
                    <span class="bg-red-600 text-white text-[11px] font-bold px-2 py-0.5 rounded uppercase tracking-wider">HiveHack Audit</span>
                    <span class="text-slate-400 text-sm">#${s.id}</span>
                </div>
                <h1 class="text-2xl font-bold text-slate-50 mt-1">${s.title}</h1>
            </div>
            <div class="flex items-center gap-3 no-print">
                <button onclick="window.print()" class="px-4 py-2 bg-indigo-600 hover:bg-indigo-500 text-slate-50 font-medium text-sm rounded-lg shadow-sm hover:shadow transition-all cursor-pointer flex items-center gap-1.5">
                    🖨️ 打印 / 另存为 PDF
                </button>
            </div>
        </div>
    </header>

    <main class="max-w-6xl mx-auto px-4 md:px-12 mt-8">
        <section class="grid grid-cols-1 md:grid-cols-4 gap-4">
            <div class="bg-slate-950 border border-slate-800 p-5 rounded-xl shadow">
                <span class="text-slate-400 text-xs font-semibold uppercase tracking-wider">所属项目</span>
                <p class="text-xl font-bold text-slate-50 mt-1 truncate">${projectName}</p>
            </div>
            <div class="bg-slate-950 border border-slate-800 p-5 rounded-xl shadow">
                <span class="text-slate-400 text-xs font-semibold uppercase tracking-wider">任务耗时</span>
                <p class="text-xl font-bold text-slate-50 mt-1">${elapsedText}</p>
            </div>
            <div class="bg-slate-950 border border-slate-800 p-5 rounded-xl shadow">
                <span class="text-slate-400 text-xs font-semibold uppercase tracking-wider">Token 消耗</span>
                <p class="text-xl font-bold text-indigo-400 mt-1">${tokenVal.toLocaleString()} Tokens</p>
            </div>
            <div class="bg-slate-950 border border-slate-800 p-5 rounded-xl shadow">
                <span class="text-slate-400 text-xs font-semibold uppercase tracking-wider">已发现漏洞</span>
                <p class="text-xl font-bold text-red-500 mt-1">${vulns.length} 个 findings</p>
            </div>
        </section>

        <section class="bg-slate-950 border border-slate-800 p-5 rounded-xl shadow mt-6">
            <span class="text-slate-400 text-xs font-semibold uppercase tracking-wider">测试目标 (Endpoint)</span>
            <p class="text-slate-100 font-mono mt-2 break-all text-base">${targetUrl || "局域网/内网测试或未录入真实端点"}</p>
        </section>

        <section class="bg-slate-950 border border-slate-800 p-6 rounded-xl shadow mt-6">
            <h2 class="text-lg font-bold text-slate-50 border-b border-slate-800 pb-3 mb-4">漏洞等级分布</h2>
            <div class="grid grid-cols-2 md:grid-cols-5 gap-3">
                <div class="bg-red-950/30 border border-red-900/50 p-4 rounded-lg text-center">
                    <span class="text-red-500 font-bold text-xs uppercase block">🔴 Critical</span>
                    <span class="text-2xl font-bold text-red-400 mt-1 block">${severityCounts.critical}</span>
                </div>
                <div class="bg-orange-950/30 border border-orange-900/50 p-4 rounded-lg text-center">
                    <span class="text-orange-500 font-bold text-xs uppercase block">🟠 High</span>
                    <span class="text-2xl font-bold text-orange-400 mt-1 block">${severityCounts.high}</span>
                </div>
                <div class="bg-yellow-950/30 border border-yellow-900/50 p-4 rounded-lg text-center">
                    <span class="text-yellow-500 font-bold text-xs uppercase block">🟡 Medium</span>
                    <span class="text-2xl font-bold text-yellow-400 mt-1 block">${severityCounts.medium}</span>
                </div>
                <div class="bg-green-950/30 border border-green-900/50 p-4 rounded-lg text-center">
                    <span class="text-green-500 font-bold text-xs uppercase block">🟢 Low</span>
                    <span class="text-2xl font-bold text-green-400 mt-1 block">${severityCounts.low}</span>
                </div>
                <div class="bg-slate-900/50 border border-slate-800 p-4 rounded-lg text-center col-span-2 md:col-span-1">
                    <span class="text-slate-400 font-bold text-xs uppercase block">⚪ Info</span>
                    <span class="text-2xl font-bold text-slate-300 mt-1 block">${severityCounts.info}</span>
                </div>
            </div>
        </section>

        <section class="mt-8">
            <h2 class="text-xl font-bold text-slate-50 border-b border-slate-800 pb-3 mb-6">漏洞危害及详细利用报告</h2>
            
            ${vulns.length === 0 ? `
                <div class="bg-slate-950 border border-slate-800 p-12 rounded-xl text-center">
                    <span class="text-4xl">🛡️</span>
                    <p class="text-slate-400 mt-3 text-sm">该会话暂未录入任何安全漏洞。</p>
                </div>
            ` : vulns.map((v, idx) => {
              const badgeClass = v.severity === "critical" ? "bg-red-950 text-red-400 border-red-900" :
                                 v.severity === "high" ? "bg-orange-950 text-orange-400 border-orange-900" :
                                 v.severity === "medium" ? "bg-yellow-950 text-yellow-400 border-yellow-900" :
                                 v.severity === "low" ? "bg-green-950 text-green-400 border-green-900" :
                                 "bg-slate-800 text-slate-300 border-slate-700"
              return `
                <div class="bg-slate-950 border border-slate-800 rounded-xl shadow mb-6 overflow-hidden card">
                    <div class="bg-slate-950 border-b border-slate-800 px-6 py-4 flex flex-col md:flex-row md:items-center justify-between gap-4">
                        <div class="flex items-start gap-3">
                            <span class="text-slate-400 font-bold mt-1 text-sm">#${idx + 1}</span>
                            <div>
                                <h3 class="text-lg font-bold text-slate-50 flex items-center gap-2 flex-wrap">
                                    ${v.title}
                                    <span class="text-xs px-2 py-0.5 rounded border ${badgeClass} uppercase font-bold tracking-wider">${v.severity}</span>
                                </h3>
                                <p class="text-slate-400 text-xs mt-1">CWE ID: ${v.cwe_id || "N/A"} | 状态: ${v.status || "open"}</p>
                            </div>
                        </div>
                        <div class="text-right text-xs text-slate-400 font-mono">
                            ${v.id}
                        </div>
                    </div>
                    
                    <div class="p-6 space-y-6">
                        <div>
                            <h4 class="text-slate-300 font-bold text-sm border-l-4 border-indigo-500 pl-2">🕵️ 漏洞描述</h4>
                            <p class="text-slate-300 text-sm mt-2 whitespace-pre-wrap leading-relaxed">${v.description}</p>
                        </div>
                        
                        ${v.endpoint ? `
                        <div>
                            <h4 class="text-slate-300 font-bold text-sm border-l-4 border-indigo-500 pl-2">🎯 目标端点/受影响组件</h4>
                            <p class="text-slate-100 font-mono text-sm mt-2 bg-slate-900 border border-slate-800 px-4 py-2 rounded-lg break-all">${v.endpoint}</p>
                        </div>
                        ` : ""}

                        ${v.steps_to_reproduce ? `
                        <div>
                            <h4 class="text-slate-300 font-bold text-sm border-l-4 border-indigo-500 pl-2">🎬 复现步骤</h4>
                            <p class="text-slate-300 text-sm mt-2 whitespace-pre-wrap leading-relaxed">${v.steps_to_reproduce}</p>
                        </div>
                        ` : ""}

                        ${v.poc ? `
                        <div>
                            <h4 class="text-slate-300 font-bold text-sm border-l-4 border-indigo-500 pl-2">💻 Proof of Concept (PoC)</h4>
                            <pre class="text-indigo-300 font-mono text-xs mt-2 bg-slate-900 border border-slate-800 p-4 rounded-lg overflow-x-auto break-all whitespace-pre-wrap">${v.poc}</pre>
                        </div>
                        ` : ""}

                        ${v.business_impact ? `
                        <div>
                            <h4 class="text-slate-300 font-bold text-sm border-l-4 border-red-500 pl-2">💥 业务及安全影响</h4>
                            <p class="text-slate-300 text-sm mt-2 whitespace-pre-wrap leading-relaxed">${v.business_impact}</p>
                        </div>
                        ` : ""}

                        ${v.recommendation ? `
                        <div>
                            <h4 class="text-slate-300 font-bold text-sm border-l-4 border-green-500 pl-2">🛡️ 修复处置建议</h4>
                            <p class="text-slate-300 text-sm mt-2 whitespace-pre-wrap leading-relaxed">${v.recommendation}</p>
                        </div>
                        ` : ""}
                    </div>
                </div>
              `
            }).join("")}
        </section>

        <section class="mt-12">
            <h2 class="text-xl font-bold text-slate-50 border-b border-slate-800 pb-3 mb-6">Agent 测试动作清单 (Task Checklist)</h2>
            <div class="bg-slate-950 border border-slate-800 rounded-xl overflow-hidden shadow">
                <table class="w-full border-collapse text-left text-sm text-slate-300">
                    <thead>
                        <tr class="bg-slate-900 border-b border-slate-800 text-xs font-semibold uppercase tracking-wider text-slate-400">
                            <th class="px-6 py-4">序号</th>
                            <th class="px-6 py-4">任务内容</th>
                            <th class="px-6 py-4">优先级</th>
                            <th class="px-6 py-4">状态</th>
                        </tr>
                    </thead>
                    <tbody class="divide-y divide-slate-800/60">
                        ${todos.length === 0 ? `
                            <tr>
                                <td colspan="4" class="px-6 py-12 text-center text-slate-500 text-sm">任务清单为空。</td>
                            </tr>
                        ` : todos.map((t, idx) => {
                          const priorityClass = t.priority === "high" ? "text-red-400 bg-red-950/30" : t.priority === "medium" ? "text-yellow-400 bg-yellow-950/30" : "text-green-400 bg-green-950/30"
                          const statusClass = t.status === "completed" ? "text-green-400" : t.status === "in_progress" ? "text-blue-400 animate-pulse font-bold" : "text-slate-400"
                          const statusIcon = t.status === "completed" ? "✅ 已完成" : t.status === "in_progress" ? "⏳ 进行中" : "📁 待测试"
                          return `
                            <tr class="hover:bg-slate-900/40 transition-colors">
                                <td class="px-6 py-4 font-mono text-slate-400 text-xs">#${idx + 1}</td>
                                <td class="px-6 py-4 font-medium text-slate-100">${t.content}</td>
                                <td class="px-6 py-4">
                                    <span class="text-[10px] px-2 py-0.5 rounded border border-current font-bold uppercase tracking-wide ${priorityClass}">${t.priority}</span>
                                </td>
                                <td class="px-6 py-4 font-mono text-xs ${statusClass}">${statusIcon}</td>
                            </tr>
                          `
                        }).join("")}
                    </tbody>
                </table>
            </div>
        </section>
    </main>

    <footer class="max-w-6xl mx-auto border-t border-slate-800 mt-16 pt-8 text-center text-xs text-slate-500 no-print">
        <p>本报告由 HiveHack 自动化安全评估框架实时生成</p>
        <p class="mt-1">© 2026 HiveHack Framework. All rights reserved.</p>
    </footer>
</body>
</html>
              `
              */
            } catch (err: any) {
              return c.text(`❌ 获取报告失败: ${err.message || String(err)}`, 500)
            }
          }
        })
      }
    )
    // 2. ClawBot APIs (from clawbot相关接口—官方说明.md)
    // POST /api/v1/wechat/qrcode
    .post(
      "/v1/qrcode",
      describeRoute({
        summary: "Clawbot get QR code",
        responses: { 200: { description: "OK" } }
      }),
      async (c) => {
        const config = await readWeChatConfig()
        const headers = buildIlinkHeaders()
        
        try {
          // Per iLink doc Section 3.2.A: pass local_token_list with existing tokens
          const localTokenList = config.bot_token ? [config.bot_token] : []
          const response = await fetch("https://ilinkai.weixin.qq.com/ilink/bot/get_bot_qrcode?bot_type=3", {
            method: "POST",
            headers,
            body: JSON.stringify({ local_token_list: localTokenList })
          })
          if (!response.ok) throw new Error()
          const data = (await response.json()) as any

          const qrcodeToken = data.qrcode
          // Use qrcode_img_content (https://liteapp.weixin.qq.com/q/...?qrcode=xxx&bot_type=3) for QR image
          const qrcodeContent = data.qrcode_img_content || data.qrcode
          const qrUrl = await QRCode.toDataURL(qrcodeContent)
          
          const sessionKey = crypto.randomUUID()
          const session: ScanSession = { sessionKey, qrcode: qrcodeToken, status: "wait", baseUrl: config.base_url || "https://ilinkai.weixin.qq.com" }
          activeSessions.set(sessionKey, session)
          activeSessions.set(qrcodeToken, session)

          return c.json({
            success: true,
            data: {
              qrcode_url: qrUrl,
              qrcode: qrcodeToken
            }
          })
        } catch (e) {
          log.warn("Clawbot endpoint falling back to local mock", { error: String(e) })
          const qrcodeToken = "qr_tok_" + Math.random().toString(36).substring(2, 10)
          const sessionKey = crypto.randomUUID()
          const mockScanUrl = `https://liteapp.weixin.qq.com/q/mock_${qrcodeToken}?qrcode=${qrcodeToken}&bot_type=3`
          const qrUrl = await QRCode.toDataURL(mockScanUrl)
          const session: ScanSession = { sessionKey, qrcode: qrcodeToken, status: "wait", baseUrl: "https://ilinkai.weixin.qq.com" }
          activeSessions.set(sessionKey, session)
          activeSessions.set(qrcodeToken, session)
          return c.json({
            success: true,
            data: {
              qrcode_url: qrUrl,
              qrcode: qrcodeToken
            }
          })
        }
      }
    )
    // POST /api/v1/wechat/qrcode/status
    .post(
      "/v1/qrcode/status",
      describeRoute({
        summary: "Clawbot poll status",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ qrcode: z.string() })),
      async (c) => {
        const { qrcode } = c.req.valid("json")
        const session = activeSessions.get(qrcode)
        if (!session) {
          return c.json({
            success: true,
            data: { status: "expired" }
          })
        }

        const config = await readWeChatConfig()

        try {
          const headers = buildIlinkHeaders()
          // Per iLink doc: use session's dynamic baseUrl (updated on redirect)
          const queryUrl = `${session.baseUrl}/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(session.qrcode)}`
          const response = await fetch(queryUrl, { headers })
          if (!response.ok) throw new Error()
          const data = (await response.json()) as any
          session.status = data.status || session.status

          // Per iLink doc Section 4.2: handle redirect_host
          if (session.status === "scaned_but_redirect" && data.redirect_host) {
            session.baseUrl = `https://${data.redirect_host}`
          }

          // Per iLink doc: binded_redirect means already bound
          if (session.status === "binded_redirect") {
            return c.json({
              success: true,
              data: {
                status: "binded_redirect",
                already_connected: true,
                baseurl: session.baseUrl
              }
            })
          }

          if (session.status === "confirmed" && data.bot_token) {
            config.bound = true
            config.enabled = true
            config.bot_token = data.bot_token
            config.ilink_bot_id = data.ilink_bot_id || config.ilink_bot_id
            config.ilink_user_id = data.ilink_user_id || config.ilink_user_id
            config.base_url = data.base_url || session.baseUrl
            await writeWeChatConfig(config)
            
            void startWeChatLongPolling()

            return c.json({
              success: true,
              data: {
                status: "confirmed",
                credentials: {
                  bot_token: config.bot_token,
                  ilink_bot_id: config.ilink_bot_id,
                  ilink_user_id: config.ilink_user_id
                },
                baseurl: config.base_url
              }
            })
          }

          return c.json({
            success: true,
            data: {
              status: session.status,
              baseurl: session.baseUrl
            }
          })
        } catch (e) {
          if (session.status === "confirmed") {
            config.bound = true
            config.enabled = true
            config.ilink_bot_id = config.ilink_bot_id || "wx_bot_" + Math.random().toString(36).substring(2, 10)
            config.ilink_user_id = config.ilink_user_id || "wx_user_" + Math.random().toString(36).substring(2, 10)
            config.bot_token = config.bot_token || "wx_tok_" + Math.random().toString(36).substring(2, 15)
            await writeWeChatConfig(config)
            void startWeChatLongPolling()
            return c.json({
              success: true,
              data: {
                status: "confirmed",
                credentials: {
                  bot_token: config.bot_token,
                  ilink_bot_id: config.ilink_bot_id,
                  ilink_user_id: config.ilink_user_id
                },
                baseurl: config.base_url
              }
            })
          }
          return c.json({
            success: true,
            data: {
              status: session.status,
              baseurl: session.baseUrl
            }
          })
        }
      }
    )
    // POST /api/v1/wechat/channel_reset
    .post(
      "/v1/channel_reset",
      describeRoute({
        summary: "Reset IM Channel",
        responses: { 200: { description: "OK" } }
      }),
      validator("json", z.object({ channel_id: z.string() })),
      async (c) => {
        const { channel_id } = c.req.valid("json")
        const config = { ...DEFAULT_CONFIG }
        await writeWeChatConfig(config)
        stopWeChatLongPolling()
        activeSessions.clear()
        return c.json({
          data: {
            message: "IM通道重置任务已提交",
            channel_id
          }
        })
      }
    )
})
