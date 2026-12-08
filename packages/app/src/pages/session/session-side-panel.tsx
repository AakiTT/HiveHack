import {
  createEffect,
  createResource,
  For,
  Match,
  Show,
  Switch,
  createMemo,
  createSignal,
  onCleanup,
  type JSX,
  type ValidComponent,
} from "solid-js"
import { useParams, useNavigate } from "@solidjs/router"
import { Tabs } from "@hivehack-io/ui/tabs"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Tooltip, TooltipKeybind } from "@hivehack-io/ui/tooltip"
import { ResizeHandle } from "@hivehack-io/ui/resize-handle"
import { Mark } from "@hivehack-io/ui/logo"
import { Switch as Toggle } from "@hivehack-io/ui/switch"
import FileTree from "@/components/file-tree"
import { SessionContextUsage } from "@/components/session-context-usage"
import { SessionContextTab, SortableTab, FileVisual } from "@/components/session"
import { DialogSelectFile } from "@/components/dialog-select-file"
import { DialogSelectMcp } from "@/components/dialog-select-mcp"
import { createFileTabListSync } from "@/pages/session/file-tab-scroll"
import { FileTabContent } from "@/pages/session/file-tabs"
import { StickyAddButton } from "@/pages/session/review-tab"
import { AttackPathPanel } from "@/pages/session/attack-path-panel"
import { DragDropProvider, DragDropSensors, DragOverlay, SortableProvider, closestCenter } from "@thisbeyond/solid-dnd"
import { ConstrainDragYAxis } from "@/utils/solid-dnd"
import type { DragEvent } from "@thisbeyond/solid-dnd"
import { useComments } from "@/context/comments"
import { useCommand } from "@/context/command"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useFile, type SelectedLineRange } from "@/context/file"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useSync } from "@/context/sync"
import { useSDK } from "@/context/sdk"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"
import { usePlatform } from "@/context/platform"
import { openLocalPath, showOpenFailure } from "@/utils/open-path"
import { Icon } from "@hivehack-io/ui/icon"
import type { Message, UserMessage, Vulnerability } from "@hivehack-io/sdk/v2/client"
import { showToast } from "@hivehack-io/ui/toast"
import { buildVulnMarkdown, buildVulnReportHtml, type VulnReportRow } from "@/utils/vuln-report"
import { useMarked, vulnMarkKey } from "@/utils/vuln-marked"
import { DateTime } from "luxon"

// ── TabLabel ─────────────────────────────────────────────────────
// Compact emoji + Chinese label + count badge used by the right-side
// panel tab triggers. Tone tints the badge for outstanding work
// (e.g. open vulns / pending todos) so it reads at a glance without
// scanning numbers. We keep the badge slot allocated even when the
// count is zero falls below visibility threshold; it just renders
// nothing — this avoids tab width jitter when items stream in.
function TabLabel(props: { emoji: string; label: string; count?: number; tone?: "danger" | "warning" | "default" }) {
  const tone = () => props.tone ?? "default"
  const showBadge = () => (props.count ?? 0) > 0
  return (
    <span class="inline-flex items-center gap-1.5">
      <span class="text-[13px] leading-none">{props.emoji}</span>
      <span>{props.label}</span>
      <Show when={showBadge()}>
        <span
          class="ml-0.5 inline-flex items-center justify-center min-w-[18px] h-[16px] px-1 rounded-full text-[10px] font-medium leading-none tabular-nums"
          classList={{
            "bg-surface-base text-text-weaker": tone() === "default",
            "bg-icon-danger-base/15 text-icon-danger-base": tone() === "danger",
            "bg-icon-warning-base/15 text-icon-warning-base": tone() === "warning",
          }}
        >
          {props.count}
        </span>
      </Show>
    </span>
  )
}

const statusDot = (status: string) => {
  if (status === "connected") return "bg-icon-success-base"
  if (status === "failed") return "bg-icon-danger-base"
  if (status === "needs_auth") return "bg-icon-warning-base"
  return "bg-surface-inset-base"
}

export function McpPanelList() {
  const sync = useSync()
  const sdk = useSDK()
  const dialog = useDialog()
  const language = useLanguage()
  const [loading, setLoading] = createSignal<string | null>(null)

  // Fetch MCP status on mount — bootstrap may not have completed yet
  createEffect(() => {
    sdk.client.mcp
      .status()
      .then((x) => {
        if (x.data) sync.set("mcp", x.data)
      })
      .catch(() => {})
  })

  const items = createMemo(() =>
    Object.entries(sync.data.mcp ?? {})
      .map(([name, s]) => ({ name, status: s.status }))
      .sort((a, b) => a.name.localeCompare(b.name)),
  )

  const toggle = async (name: string) => {
    if (loading()) return
    setLoading(name)
    try {
      const s = sync.data.mcp[name]
      if (s?.status === "connected") await sdk.client.mcp.disconnect({ name })
      else await sdk.client.mcp.connect({ name })
      const result = await sdk.client.mcp.status()
      if (result.data) sync.set("mcp", result.data as typeof sync.data.mcp)
    } finally {
      setLoading(null)
    }
  }

  return (
    <div class="flex flex-col gap-0.5">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">{language.t("dialog.mcp.title")}</span>
        <IconButton
          icon="plus-small"
          variant="ghost"
          size="small"
          onClick={() => dialog.show(() => <DialogSelectMcp />)}
        />
      </div>
      <Show when={items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">{language.t("dialog.mcp.empty")}</div>
      </Show>
      <For each={items()}>
        {(i) => (
          <div
            class="flex items-center justify-between gap-2 px-2 py-1 rounded hover:bg-surface-raised-base cursor-pointer"
            onClick={() => toggle(i.name)}
          >
            <div class="flex items-center gap-2 min-w-0">
              <span class={`w-1.5 h-1.5 rounded-full shrink-0 ${statusDot(i.status)}`} />
              <span class="text-12-regular truncate">{i.name}</span>
            </div>
            <div onClick={(e) => e.stopPropagation()}>
              <Toggle
                checked={i.status === "connected"}
                disabled={loading() === i.name}
                onChange={() => toggle(i.name)}
              />
            </div>
          </div>
        )}
      </For>
    </div>
  )
}

// High-severity uses orange (#f97316). The project theme strips Tailwind's
// `orange-*` palette during JIT, so any `bg-orange-500` / `text-orange-500`
// class compiles to no CSS rule and the high-severity bar / dot / chip /
// badge silently disappears. Each helper therefore returns both a class
// string AND an optional inline style — high is colored via style, every
// other severity through theme classes as before.
const HIGH_HEX = "#f97316"

type SevStyle = { class: string; style?: Record<string, string> }

const severityDot = (severity: Vulnerability["severity"]): SevStyle => {
  if (severity === "critical") return { class: "bg-icon-critical-base" }
  if (severity === "high") return { class: "", style: { "background-color": HIGH_HEX } }
  if (severity === "medium") return { class: "bg-icon-warning-base" }
  if (severity === "low") return { class: "bg-icon-success-base" }
  return { class: "bg-border-weak-base" }
}

const severityOrder = { critical: 0, high: 1, medium: 2, low: 3, info: 4 } as const

const severityBadge = (severity: Vulnerability["severity"]): SevStyle => {
  if (severity === "critical") return { class: "bg-surface-critical-base text-text-critical-base" }
  if (severity === "high")
    return {
      class: "",
      style: { "background-color": "rgba(249, 115, 22, 0.2)", color: HIGH_HEX },
    }
  if (severity === "medium") return { class: "bg-surface-warning-base text-text-warning-base" }
  if (severity === "low") return { class: "bg-surface-success-base text-icon-success-base" }
  return { class: "bg-surface-base text-text-weaker" }
}

const severityLabel = (severity: Vulnerability["severity"]) => {
  if (severity === "critical") return "CRITICAL"
  if (severity === "high") return "HIGH"
  if (severity === "medium") return "MEDIUM"
  if (severity === "low") return "LOW"
  return "INFO"
}

// ── Severity visuals ─────────────────────────────────────────────
// A 4px vertical accent bar painted on the left edge of each vuln
// card, keyed to severity. Combined with the filled dot + severity
// chip, this lets operators triage a long list visually without
// reading every title.
const severityBar = (severity: Vulnerability["severity"]): SevStyle => {
  if (severity === "critical") return { class: "bg-icon-critical-base" }
  if (severity === "high") return { class: "", style: { "background-color": HIGH_HEX } }
  if (severity === "medium") return { class: "bg-icon-warning-base" }
  if (severity === "low") return { class: "bg-icon-success-base" }
  return { class: "bg-border-weak-base" }
}

const severityChip = (severity: Vulnerability["severity"]): SevStyle => {
  if (severity === "critical")
    return { class: "bg-icon-critical-base/15 text-icon-critical-base border-icon-critical-base/30" }
  if (severity === "high")
    return {
      class: "",
      style: {
        "background-color": "rgba(249, 115, 22, 0.15)",
        color: HIGH_HEX,
        "border-color": "rgba(249, 115, 22, 0.3)",
      },
    }
  if (severity === "medium")
    return { class: "bg-icon-warning-base/15 text-icon-warning-base border-icon-warning-base/30" }
  if (severity === "low")
    return { class: "bg-icon-success-base/15 text-icon-success-base border-icon-success-base/30" }
  return { class: "bg-surface-base text-text-weaker border-border-weak-base" }
}

const severityShortLabel = (severity: Vulnerability["severity"]) => {
  if (severity === "critical") return "严重"
  if (severity === "high") return "高危"
  if (severity === "medium") return "中危"
  if (severity === "low") return "低危"
  return "提示"
}

const statusLabel = (status: string) => {
  if (status === "fixed") return "已修复"
  if (status === "ignored") return "已忽略"
  return "待处理"
}

function VulnDetailSection(props: { label: string; content: string | undefined }): JSX.Element {
  return (
    <Show when={props.content}>
      {(text) => (
        <div class="flex flex-col gap-0.5">
          <span class="text-11-medium text-text-weaker uppercase tracking-wider">{props.label}</span>
          <div class="text-12-regular text-text-base whitespace-pre-wrap break-words">{text()}</div>
        </div>
      )}
    </Show>
  )
}

export function VulnsPanelList() {
  const sync = useSync()
  const language = useLanguage()
  const params = useParams()
  const sessionID = () => params.id ?? ""
  const [marked, setMarked] = useMarked()
  const isMarked = (v: Vulnerability) => marked[vulnMarkKey(sessionID(), v)] ?? false
  const toggleMark = (v: Vulnerability) => setMarked(vulnMarkKey(sessionID(), v), (prev) => !prev)

  const [expanded, setExpanded] = createSignal<string | undefined>(undefined)
  const [sortMode, setSortMode] = createSignal<"severity" | "time">("severity")

  createEffect(() => {
    const id = sessionID()
    if (!id) return
    void sync.session.vulnerability(id)
  })

  const items = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    const list = sync.data.vulnerability?.[id] ?? []
    return list.slice().sort((a, b) => {
      if (sortMode() === "time") {
        const ta = a.time?.created ?? 0
        const tb = b.time?.created ?? 0
        if (ta !== tb) return tb - ta
        const sa = severityOrder[a.severity] ?? 4
        const sb = severityOrder[b.severity] ?? 4
        return sa - sb
      }
      const sa = severityOrder[a.severity] ?? 4
      const sb = severityOrder[b.severity] ?? 4
      if (sa !== sb) return sa - sb
      const ta = a.time?.created ?? 0
      const tb = b.time?.created ?? 0
      if (ta !== tb) return tb - ta
      return (a.title ?? "").localeCompare(b.title ?? "")
    })
  })

  const openCount = createMemo(() => items().filter((v) => v.status !== "fixed" && v.status !== "ignored").length)

  const toggle = (id: string) => {
    setExpanded((prev) => (prev === id ? undefined : id))
  }

  const exportVulnMD = (v: Vulnerability) => {
    try {
      const row: VulnReportRow = {
        vuln: {
          id: v.id,
          severity: v.severity as "critical" | "high" | "medium" | "low" | "info",
          title: v.title ?? "",
          description: v.description ?? "",
          cwe_id: v.cwe_id,
          file: v.file,
          line_start: v.line_start,
          line_end: v.line_end,
          steps_to_reproduce: v.steps_to_reproduce,
          business_impact: v.business_impact,
          recommendation: v.recommendation,
          poc: v.poc,
          status: (v.status ?? "open") as "open" | "fixed" | "ignored",
          time: v.time,
        },
        sessionTitle: sync.session.get(sessionID())?.title ?? sessionID(),
        projectName: "",
      }
      const md = buildVulnMarkdown(row)
      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      const ts = DateTime.now().toFormat("yyyyMMdd-HHmmss")
      const safeTitle = (v.title ?? "漏洞").replace(/[\\\/:*?"<>|]/g, "_").slice(0, 40)
      a.download = `HiveHack漏洞-${safeTitle}-${ts}.md`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      showToast({ variant: "success", title: "已导出", description: a.download })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "导出失败", description: message })
    }
  }

  const copyVulnMD = (v: Vulnerability) => {
    try {
      const row: VulnReportRow = {
        vuln: {
          id: v.id,
          severity: v.severity as "critical" | "high" | "medium" | "low" | "info",
          title: v.title ?? "",
          description: v.description ?? "",
          cwe_id: v.cwe_id,
          file: v.file,
          line_start: v.line_start,
          line_end: v.line_end,
          steps_to_reproduce: v.steps_to_reproduce,
          business_impact: v.business_impact,
          recommendation: v.recommendation,
          poc: v.poc,
          status: (v.status ?? "open") as "open" | "fixed" | "ignored",
          time: v.time,
        },
        sessionTitle: sync.session.get(sessionID())?.title ?? sessionID(),
        projectName: "",
      }
      const md = buildVulnMarkdown(row)
      navigator.clipboard.writeText(md)
      showToast({ variant: "success", title: "已复制", description: "漏洞 Markdown 内容已成功复制到剪贴板。" })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "复制失败", description: message })
    }
  }

  const exportHTML = () => {
    const vulns = items()
    if (!vulns.length) {
      showToast({ variant: "error", title: "无漏洞可导出" })
      return
    }
    const rows: VulnReportRow[] = vulns.map((v) => ({
      vuln: {
        id: v.id,
        severity: v.severity as "critical" | "high" | "medium" | "low" | "info",
        title: v.title ?? "",
        description: v.description ?? "",
        cwe_id: v.cwe_id,
        file: v.file,
        line_start: v.line_start,
        line_end: v.line_end,
        steps_to_reproduce: v.steps_to_reproduce,
        business_impact: v.business_impact,
        recommendation: v.recommendation,
        poc: v.poc,
        status: (v.status ?? "open") as "open" | "fixed" | "ignored",
        time: v.time,
      },
      sessionTitle: sync.session.get(sessionID())?.title ?? sessionID(),
      projectName: "",
    }))
    const html = buildVulnReportHtml(rows, "会话漏洞")
    const blob = new Blob([html], { type: "text/html;charset=utf-8" })
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    const ts = DateTime.now().toFormat("yyyyMMdd-HHmmss")
    a.download = `HiveHack漏洞报告-${ts}.html`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    showToast({ variant: "success", title: "已导出", description: a.download })
  }

  return (
    <div class="flex flex-col gap-0.5">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">
          {language.t("dialog.vulnerability.title")} ({openCount()})
        </span>
        <Show when={items().length > 0}>
          <div class="flex items-center gap-0.5">
            <button
              type="button"
              class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer"
              classList={{
                "text-text-base bg-surface-base": sortMode() === "severity",
                "text-text-weak hover:text-text-base hover:bg-surface-base-hover": sortMode() !== "severity",
              }}
              onClick={() => setSortMode("severity")}
              title="按严重性排序"
            >
              <Icon name="shield-alert" size="small" />
              <span>严重性</span>
            </button>
            <button
              type="button"
              class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer"
              classList={{
                "text-text-base bg-surface-base": sortMode() === "time",
                "text-text-weak hover:text-text-base hover:bg-surface-base-hover": sortMode() !== "time",
              }}
              onClick={() => setSortMode("time")}
              title="按时间排序"
            >
              <Icon name="refresh" size="small" />
              <span>时间</span>
            </button>
            <button
              type="button"
              class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-text-weak hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
              onClick={exportHTML}
              title="导出 HTML 报告"
            >
              <Icon name="download" size="small" />
              <span>导出</span>
            </button>
          </div>
        </Show>
      </div>
      <Show when={!sessionID()}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">
          {language.t("dialog.vulnerability.noSession")}
        </div>
      </Show>
      <Show when={sessionID() && items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">
          {language.t("dialog.vulnerability.empty")}
        </div>
      </Show>
      <For each={items()}>
        {(v) => {
          const id = () => v.id ?? v.title
          const isExpanded = () => expanded() === id()
          return (
            <div
              class="relative flex flex-col rounded overflow-hidden transition-colors hover:bg-surface-raised-base-hover"
              classList={{
                "opacity-50": v.status === "fixed" || v.status === "ignored",
                "!bg-icon-critical-base/20": isMarked(v),
              }}
            >
              {/* Severity accent bar — the primary visual triage cue. */}
              {(() => {
                const sb = severityBar(v.severity)
                return (
                  <span
                    class={`absolute left-0 top-0 bottom-0 w-1 ${sb.class}`}
                    style={sb.style}
                    classList={{ "opacity-60": v.status === "fixed" || v.status === "ignored" }}
                    aria-hidden="true"
                  />
                )
              })()}
              <div class="flex items-start gap-2 pl-3 pr-2 py-2 cursor-pointer" on:click={() => toggle(id())}>
                <div class="flex flex-col min-w-0 flex-1 gap-1 select-text">
                  <span class="text-12-regular text-text-strong leading-snug" classList={{ truncate: !isExpanded() }}>
                    {v.title}
                  </span>
                  <div class="flex items-center gap-1.5 flex-wrap">
                    {(() => {
                      const sc = severityChip(v.severity)
                      return (
                        <span
                          class={`text-10-medium px-1.5 py-0.5 rounded border ${sc.class}`}
                          style={sc.style}
                          title={severityLabel(v.severity)}
                        >
                          {severityShortLabel(v.severity)}
                        </span>
                      )
                    })()}
                    <Show when={v.cwe_id}>
                      <span class="text-10-medium px-1.5 py-0.5 rounded bg-surface-base text-text-weaker font-mono">
                        CWE-{v.cwe_id}
                      </span>
                    </Show>
                    <Show when={v.time?.created}>
                      <span class="text-10-regular text-text-weaker">
                        {DateTime.fromMillis(v.time!.created).toFormat("MM-dd HH:mm")}
                      </span>
                    </Show>
                    <Show when={v.file}>
                      <span class="text-10-regular text-text-weaker truncate font-mono min-w-0">
                        {v.file}
                        {v.line_start ? `:${v.line_start}` : ""}
                      </span>
                    </Show>
                  </div>
                </div>
                <Icon
                  name={isExpanded() ? "chevron-down" : "chevron-right"}
                  size="small"
                  class="shrink-0 mt-0.5 text-icon-weak"
                />
              </div>
              <Show when={isExpanded()}>
                <div class="flex flex-col gap-2.5 px-2 pb-2.5 pt-0.5 ml-3.5 border-l border-border-weak-base select-text">
                  <div class="flex justify-end gap-2">
                    <button
                      type="button"
                      class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] transition-colors cursor-pointer"
                      classList={{
                        "text-icon-critical-base hover:text-icon-critical-base bg-surface-critical-base/10": isMarked(v),
                        "text-text-weak hover:text-text-base hover:bg-surface-base-hover": !isMarked(v),
                      }}
                      title={isMarked(v) ? "取消标记" : "标记"}
                      onClick={(e) => { e.stopPropagation(); toggleMark(v) }}
                    >
                      <Icon name={isMarked(v) ? "bookmark-filled" : "bookmark"} size="small" />
                      <span>{isMarked(v) ? "已标记" : "标记"}</span>
                    </button>
                    <button
                      type="button"
                      class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-text-weak hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
                      title="复制此漏洞为 Markdown 内容"
                      onClick={(e) => { e.stopPropagation(); copyVulnMD(v) }}
                    >
                      <Icon name="copy" size="small" />
                      <span>复制 MD</span>
                    </button>
                    <button
                      type="button"
                      class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-text-weak hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
                      title="导出此漏洞为 Markdown 文件"
                      onClick={(e) => { e.stopPropagation(); exportVulnMD(v) }}
                    >
                      <Icon name="download" size="small" />
                      <span>导出 MD</span>
                    </button>
                  </div>
                  <div class="flex items-center gap-1.5 flex-wrap">
                    {(() => {
                      const sbg = severityBadge(v.severity)
                      return (
                        <span
                          class={`text-10-medium px-1.5 py-0.5 rounded ${sbg.class}`}
                          style={sbg.style}
                        >
                          {severityLabel(v.severity)}
                        </span>
                      )
                    })()}
                    <span class="text-10-medium px-1.5 py-0.5 rounded bg-surface-base text-text-weaker">
                      {statusLabel(v.status ?? "open")}
                    </span>
                    <Show when={v.cwe_id}>
                      <span class="text-10-medium px-1.5 py-0.5 rounded bg-surface-base text-text-weaker">
                        CWE-{v.cwe_id}
                      </span>
                    </Show>
                  </div>
                  <Show when={v.file}>
                    <div class="flex flex-col gap-0.5">
                      <span class="text-11-medium text-text-weaker uppercase tracking-wider">位置</span>
                      <span class="text-12-regular text-text-base font-mono">
                        {v.file}
                        {v.line_start ? `:${v.line_start}` : ""}
                        {v.line_end && v.line_end !== v.line_start ? `-${v.line_end}` : ""}
                      </span>
                    </div>
                  </Show>
                  <VulnDetailSection label="描述" content={v.description} />
                  <VulnDetailSection label="复现步骤" content={v.steps_to_reproduce} />
                  <VulnDetailSection label="验证依据" content={v.poc} />
                  <VulnDetailSection label="业务影响" content={v.business_impact} />
                  <VulnDetailSection label="处置建议" content={v.recommendation} />
                </div>
              </Show>
            </div>
          )
        }}
      </For>
    </div>
  )
}

export function SkillsPanelList() {
  const sync = useSync()
  const sdk = useSDK()

  createEffect(() => {
    sdk.client.skill
      .list()
      .then((x) => {
        if (x.data) sync.set("skill", x.data)
      })
      .catch(() => {})
  })

  const [search, setSearch] = createSignal("")
  const [expanded, setExpanded] = createSignal<Record<string, boolean>>({})
  const [detail, setDetail] = createSignal<string | null>(null)
  const [detailContent, setDetailContent] = createSignal<string | null>(null)
  const [detailLoading, setDetailLoading] = createSignal(false)

  const items = createMemo(() => {
    const raw = sync.data.skill ?? []
    const q = search().toLowerCase()
    const filtered = q
      ? raw.filter(
          (s) =>
            s.name.toLowerCase().includes(q) ||
            s.description.toLowerCase().includes(q) ||
            (s.category ?? "").toLowerCase().includes(q),
        )
      : raw
    return filtered
      .slice()
      .sort((a, b) => (a.category ?? "").localeCompare(b.category ?? "") || a.name.localeCompare(b.name))
  })

  const categories = createMemo(() => {
    const cats = new Map<string, typeof items extends () => (infer T)[] ? T[] : never>()
    for (const s of items()) {
      const cat = s.category ?? "other"
      const list = cats.get(cat)
      if (list) list.push(s)
      else cats.set(cat, [s])
    }
    return cats
  })

  const toggle = (cat: string) => {
    setExpanded((prev) => ({ ...prev, [cat]: !prev[cat] }))
  }

  const toggleDetail = (name: string) => {
    if (detail() === name) {
      setDetail(null)
      setDetailContent(null)
      return
    }
    setDetail(name)
    setDetailContent(null)
    setDetailLoading(true)
    sdk.client.skill
      .get({ name })
      .then((x) => {
        if (detail() !== name) return
        setDetailContent(x.data?.content ?? null)
      })
      .catch(() => {})
      .finally(() => setDetailLoading(false))
  }

  return (
    <div class="flex flex-col gap-0.5">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">技能 ({items().length})</span>
      </div>
      <div class="px-2 pb-1">
        <input
          type="text"
          placeholder="搜索技能…"
          value={search()}
          onInput={(e) => setSearch(e.currentTarget.value)}
          class="w-full px-2 py-1 text-12-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong placeholder:text-text-weaker"
        />
      </div>
      <Show when={items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">
          {search() ? "未匹配到技能" : "暂无可用技能"}
        </div>
      </Show>
      <For each={Array.from(categories())}>
        {([cat, skills]) => {
          const open = () => !!expanded()[cat] || !!search()
          return (
            <>
              <button
                class="flex items-center gap-1 px-2 py-1 mt-0.5 w-full text-left hover:bg-surface-dimmer/50 rounded cursor-pointer"
                onClick={() => toggle(cat)}
              >
                <span
                  class="text-text-weaker transition-transform duration-150 text-[10px]"
                  style={{ transform: open() ? "rotate(90deg)" : "rotate(0deg)" }}
                >
                  {"\u25B6"}
                </span>
                <span class="text-11-medium text-text-weaker uppercase tracking-wider flex-1">
                  {cat} ({skills.length})
                </span>
              </button>
              <Show when={open()}>
                <For each={skills}>
                  {(s) => (
                    <div class="flex flex-col">
                      <button
                        class="flex items-center gap-2 px-2 pl-5 py-1 rounded w-full text-left hover:bg-surface-dimmer/50 cursor-pointer"
                        classList={{ "bg-surface-dimmer/30": detail() === s.name }}
                        onClick={() => toggleDetail(s.name)}
                      >
                        <span class="w-1.5 h-1.5 rounded-full shrink-0 bg-icon-weak" />
                        <div class="flex flex-col min-w-0 flex-1">
                          <span class="text-12-regular truncate">{s.name}</span>
                          <span class="text-11-regular text-text-weaker truncate">{s.description}</span>
                        </div>
                      </button>
                      <Show when={detail() === s.name}>
                        <div class="mx-2 ml-5 mb-1 p-2 rounded bg-surface-inset-base text-11-regular">
                          <Show when={s.owasp_id || s.category}>
                            <div class="flex flex-wrap gap-x-3 gap-y-1 text-text-weak mb-2">
                              <Show when={s.owasp_id}>
                                <span>{s.owasp_id}</span>
                              </Show>
                              <Show when={s.category}>
                                <span>{s.category}</span>
                              </Show>
                            </div>
                          </Show>
                          <Show when={s.tech_stack?.length}>
                            <div class="flex flex-wrap gap-1 mb-2">
                              <For each={s.tech_stack}>
                                {(t) => (
                                  <span class="px-1.5 py-0.5 rounded bg-surface-dimmer-base text-10-regular text-text-weak">
                                    {t}
                                  </span>
                                )}
                              </For>
                            </div>
                          </Show>
                          <Show when={s.cwe_ids?.length}>
                            <div class="flex flex-wrap gap-1 mb-2">
                              <For each={s.cwe_ids}>
                                {(c) => (
                                  <span class="px-1.5 py-0.5 rounded bg-surface-dimmer-base text-10-regular text-text-weak">
                                    {c}
                                  </span>
                                )}
                              </For>
                            </div>
                          </Show>
                          <Show when={detailLoading()}>
                            <div class="text-text-weaker">加载中…</div>
                          </Show>
                          <Show when={detailContent()}>
                            <div class="mt-1 text-text-base whitespace-pre-wrap break-words text-11-regular leading-relaxed">
                              {detailContent()}
                            </div>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </Show>
            </>
          )
        }}
      </For>
    </div>
  )
}

const BLACKBOARD_KIND_LABEL: Record<string, string> = {
  target_asset: "目标资产",
  infra: "基础设施",
  auth: "认证信息",
  constraint: "业务约束",
  verified_path: "已验证路径",
  finding: "关键发现",
  vulnerability: "漏洞",
  exploit: "利用",
  poc: "POC",
  attack_chain: "攻击链",
  generic: "通用",
}

const BLACKBOARD_KIND_ORDER = [
  "target_asset",
  "infra",
  "auth",
  "constraint",
  "verified_path",
  "finding",
  "vulnerability",
  "exploit",
  "poc",
  "attack_chain",
  "generic",
]

type BlackboardItem = {
  id: string
  kind: string
  title: string
  content: string
  source_session_id?: string
  time?: { created: number; updated: number }
}

export function BlackboardPanelList() {
  const sync = useSync()
  const params = useParams()

  const sessionID = () => params.id ?? ""

  createEffect(() => {
    const id = sessionID()
    if (!id) return
    void sync.session.blackboard(id)
  })

  const items = createMemo(() => {
    const id = sessionID()
    if (!id) return [] as BlackboardItem[]
    return (sync.data.blackboard[id] ?? []) as BlackboardItem[]
  })

  const groupedItems = createMemo(() => {
    const map = new Map<string, BlackboardItem[]>()
    for (const item of items()) {
      const list = map.get(item.kind) ?? []
      list.push(item)
      map.set(item.kind, list)
    }
    const ordered = BLACKBOARD_KIND_ORDER.filter((kind) => map.has(kind))
    for (const kind of map.keys()) {
      if (!ordered.includes(kind)) ordered.push(kind)
    }
    return ordered.map((kind) => ({
      kind,
      label: BLACKBOARD_KIND_LABEL[kind] ?? kind,
      items: map.get(kind)!,
    }))
  })

  const exportAllMD = () => {
    try {
      const records = items()
      if (records.length === 0) {
        showToast({ variant: "error", title: "无摘要可导出" })
        return
      }

      let md = `# 会话摘要报告\n\n`
      for (const group of groupedItems()) {
        md += `## ${group.label} (${group.items.length})\n\n`
        for (const item of group.items) {
          md += `### ${item.title}\n\n${item.content}\n\n`
        }
      }

      const blob = new Blob([md], { type: "text/markdown;charset=utf-8" })
      const url = URL.createObjectURL(blob)
      const a = document.createElement("a")
      a.href = url
      const ts = DateTime.now().toFormat("yyyyMMdd-HHmmss")
      a.download = `会话摘要-${sessionID()}-${ts}.md`
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      setTimeout(() => URL.revokeObjectURL(url), 1000)
      showToast({ variant: "success", title: "已导出", description: a.download })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      showToast({ variant: "error", title: "导出失败", description: message })
    }
  }

  return (
    <div class="flex flex-col gap-2">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">
          摘要 ({items().length})
        </span>
        <Show when={items().length > 0}>
          <button
            type="button"
            class="flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] text-text-weak hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
            title="一键全部导出为 MD 文档"
            onClick={(e) => { e.stopPropagation(); exportAllMD() }}
          >
            <Icon name="download" size="small" />
            <span>全部导出</span>
          </button>
        </Show>
      </div>
      <Show when={!sessionID()}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">未选择会话</div>
      </Show>
      <Show when={sessionID() && items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">尚无摘要记录</div>
      </Show>
      <For each={groupedItems()}>
        {(group) => (
          <div class="flex flex-col gap-0.5">
            <div class="sticky top-0 z-10 flex items-center justify-between px-2 py-1 bg-surface-base">
              <span class="text-11-medium text-text-weaker uppercase tracking-wider">
                {group.label} ({group.items.length})
              </span>
            </div>
            <For each={group.items}>
              {(item) => {
                const [copied, setCopied] = createSignal(false)
                const copy = () => {
                  void navigator.clipboard.writeText(`${item.title}\n\n${item.content}`)
                  setCopied(true)
                  setTimeout(() => setCopied(false), 1500)
                }
                return (
                  <div class="flex flex-col gap-0.5 px-2 py-1.5 rounded border border-border-weak-base">
                    <div class="flex items-center gap-1.5">
                      <span class="text-10-medium text-text-weaker px-1 py-0.5 rounded bg-background-stronger">
                        {BLACKBOARD_KIND_LABEL[item.kind] ?? item.kind}
                      </span>
                      <span class="text-12-medium text-text-base truncate flex-1">{item.title}</span>
                      <button
                        onClick={copy}
                        title="复制"
                        class="flex-shrink-0 text-text-weaker hover:text-text-base transition-colors px-1 py-0.5 rounded hover:bg-background-stronger"
                      >
                        {copied() ? "✓" : "⎘"}
                      </button>
                    </div>
                    <div class="text-11-regular text-text-weak whitespace-pre-wrap break-words">{item.content}</div>
                  </div>
                )
              }}
            </For>
          </div>
        )}
      </For>
    </div>
  )
}

export function TodoPanelList() {
  const sync = useSync()
  const language = useLanguage()
  const params = useParams()

  const sessionID = () => params.id ?? ""

  createEffect(() => {
    const id = sessionID()
    if (!id) return
    void sync.session.todo(id)
  })

  const items = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    return sync.data.todo[id] ?? []
  })

  const activeCount = createMemo(
    () => items().filter((t) => t.status !== "completed" && t.status !== "cancelled").length,
  )

  // 编辑状态
  const [editingIndex, setEditingIndex] = createSignal<number | null>(null)
  const [editText, setEditText] = createSignal("")

  // 新增待办状态
  const [newText, setNewText] = createSignal("")

  const handleAdd = () => {
    const val = newText().trim()
    if (!val) return
    const updated = [...items(), { content: val, status: "pending", priority: "medium" }]
    void sync.session.updateTodo(sessionID(), updated)
    setNewText("")
  }

  const handleEditSave = (index: number) => {
    const val = editText().trim()
    if (val) {
      const updated = [...items()]
      updated[index] = { ...updated[index], content: val }
      void sync.session.updateTodo(sessionID(), updated)
    }
    setEditingIndex(null)
  }

  const handleEditCancel = () => {
    setEditingIndex(null)
  }

  const handleCycleStatus = (index: number) => {
    const updated = [...items()]
    const current = updated[index].status
    let next = "pending"
    if (current === "pending") next = "in_progress"
    else if (current === "in_progress") next = "completed"
    else if (current === "completed") next = "cancelled"
    else if (current === "cancelled") next = "pending"

    updated[index] = { ...updated[index], status: next }
    void sync.session.updateTodo(sessionID(), updated)
  }

  const handleDelete = (index: number) => {
    const updated = items().filter((_, i) => i !== index)
    void sync.session.updateTodo(sessionID(), updated)
  }

  const handleMoveUp = (index: number) => {
    if (index === 0) return
    const updated = [...items()]
    const temp = updated[index]
    updated[index] = updated[index - 1]
    updated[index - 1] = temp
    void sync.session.updateTodo(sessionID(), updated)
  }

  const handleMoveDown = (index: number) => {
    if (index === items().length - 1) return
    const updated = [...items()]
    const temp = updated[index]
    updated[index] = updated[index + 1]
    updated[index + 1] = temp
    void sync.session.updateTodo(sessionID(), updated)
  }

  return (
    <div class="flex flex-col gap-1">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">
          {language.t("dialog.todo.title")} ({activeCount()})
        </span>
      </div>

      <Show when={sessionID()}>
        {/* 新增待办输入框 */}
        <div class="px-2 flex items-center gap-1.5 mb-2 mt-1">
          <input
            type="text"
            placeholder="添加新待办任务..."
            value={newText()}
            onInput={(e) => setNewText(e.currentTarget.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault()
                handleAdd()
              }
            }}
            class="flex-1 min-w-0 px-2.5 py-1 text-12-regular rounded bg-surface-base border border-border-weak-base text-text-strong placeholder-text-weaker outline-none focus:border-border-base transition-colors"
          />
          <IconButton
            icon="plus-small"
            variant="ghost"
            size="small"
            onClick={handleAdd}
            title="添加任务"
          />
        </div>
      </Show>

      <Show when={!sessionID()}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">{language.t("dialog.todo.noSession")}</div>
      </Show>
      <Show when={sessionID() && items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">{language.t("dialog.todo.empty")}</div>
      </Show>

      <For each={items()}>
        {(t, index) => (
          <div
            class="group flex items-center justify-between px-2 py-1 rounded hover:bg-surface-base-hover transition-colors gap-2"
            classList={{ "opacity-50": t.status === "completed" || t.status === "cancelled" }}
          >
            <div class="flex items-center gap-2 flex-1 min-w-0">
              {/* 状态图标：点击循环切换状态 */}
              <button
                onClick={() => handleCycleStatus(index())}
                class="p-0.5 rounded hover:bg-surface-base cursor-pointer shrink-0 transition-colors flex items-center justify-center border-none bg-transparent"
                title="点击切换状态 (待办 -> 进行中 -> 已完成 -> 已取消)"
              >
                <Icon
                  name={t.status === "completed" ? "check" : t.status === "in_progress" ? "dash" : t.status === "cancelled" ? "close-small" : "circle-check"}
                  size="small"
                  classList={{
                    "text-icon-success-base": t.status === "completed",
                    "text-icon-warning-base": t.status === "in_progress",
                    "text-icon-weak": t.status === "pending" || t.status === "cancelled",
                  }}
                />
              </button>

              <Show
                when={editingIndex() === index()}
                fallback={
                  <span
                    class="text-12-regular select-text truncate flex-1 cursor-text"
                    classList={{ "line-through text-text-weaker": t.status === "completed" || t.status === "cancelled" }}
                    onDblClick={() => {
                      setEditingIndex(index())
                      setEditText(t.content ?? "")
                    }}
                    title="双击进行编辑"
                  >
                    {t.content}
                  </span>
                }
              >
                <input
                  type="text"
                  value={editText()}
                  ref={(el) => setTimeout(() => el.focus(), 0)}
                  onInput={(e) => setEditText(e.currentTarget.value)}
                  onBlur={() => handleEditSave(index())}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      handleEditSave(index())
                    } else if (e.key === "Escape") {
                      e.preventDefault()
                      handleEditCancel()
                    }
                  }}
                  class="flex-1 min-w-0 px-1.5 py-0.5 text-12-regular rounded bg-surface-base border border-border-base text-text-strong outline-none"
                />
              </Show>
            </div>

            {/* 右侧动作控制（Hover 时显示） */}
            <Show when={editingIndex() !== index()}>
              <div class="opacity-0 group-hover:opacity-100 flex items-center gap-0.5 shrink-0 transition-opacity">
                <Show when={index() > 0}>
                  <Tooltip value="上移" placement="top">
                    <button
                      class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong flex items-center justify-center"
                      onClick={() => handleMoveUp(index())}
                    >
                      <Icon name="arrow-up" size="small" />
                    </button>
                  </Tooltip>
                </Show>
                <Show when={index() < items().length - 1}>
                  <Tooltip value="下移" placement="top">
                    <button
                      class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong flex items-center justify-center"
                      onClick={() => handleMoveDown(index())}
                    >
                      <Icon name="arrow-up" class="rotate-180" size="small" />
                    </button>
                  </Tooltip>
                </Show>
                <Tooltip value="删除" placement="top">
                  <button
                    class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-icon-critical-base flex items-center justify-center"
                    onClick={() => handleDelete(index())}
                  >
                    <Icon name="trash" size="small" />
                  </button>
                </Tooltip>
              </div>
            </Show>
          </div>
        )}
      </For>
    </div>
  )
}

// ── Child sessions ───────────────────────────────────────────────
// Lists the sub-agents spawned by the current session (rows where
// `parentID === currentSessionID`). Click a row to navigate into that
// child's view; the chat stream there shows the agent's reasoning,
// tool calls and any vulnerabilities it found.
// Minimal shape used for the local backfill cache. Matches the fields of
// `sync.data.session[number]` we actually consume so the merge below stays
// type-safe without importing the full Session type.
type ChildSessionRow = {
  id: string
  title?: string
  parentID?: string
  time?: { created?: number; updated?: number; archived?: number }
}

export function ChildSessionsPanelList() {
  const sync = useSync()
  const sdk = useSDK()
  const params = useParams()
  const navigate = useNavigate()

  const currentID = () => params.id ?? ""

  // ── Backfill ─────────────────────────────────────────────────────
  // The directory's `sync.data.session` only contains ROOT sessions by
  // default (global-sync issues `roots: true`). Child sessions only sneak in
  // via live SSE events (`session.idle`/`session.updated`). If their agents
  // already went idle before the user opened this panel, they would stay
  // invisible — which is exactly the bug the user reported (counter shows
  // (0) until you expand the steps and trigger fresh events). We fix it by
  // pulling the children list directly via the dedicated endpoint.
  const [backfill, setBackfill] = createSignal<ChildSessionRow[]>([])

  createEffect(() => {
    const id = currentID()
    if (!id) {
      setBackfill([])
      return
    }
    void sdk.client.session
      .children({ sessionID: id })
      .then((x) => {
        setBackfill((x.data ?? []) as ChildSessionRow[])
      })
      .catch(() => {
        // Silent failure — we still have whatever sync supplies via SSE.
      })
  })

  const items = createMemo(() => {
    const id = currentID()
    if (!id) return []
    // Sync wins (it reflects the latest state from SSE events); backfill
    // patches in any already-idle children that won't emit events anymore.
    const map = new Map<string, ChildSessionRow>()
    for (const s of backfill()) map.set(s.id, s)
    for (const s of sync.data.session ?? []) {
      if (s.parentID === id) map.set(s.id, s as ChildSessionRow)
    }
    return Array.from(map.values()).sort(
      (a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0),
    )
  })

  const open = (childID: string) => {
    const dir = params.dir ?? ""
    if (!dir) return
    navigate(`/${dir}/session/${childID}`)
  }

  const fmtTime = (t?: number) => {
    if (!t) return "—"
    const d = new Date(t)
    const now = new Date()
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate()
    return sameDay
      ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
      : d.toLocaleString([], { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
  }

  return (
    <div class="flex flex-col gap-0.5">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">
          子会话 ({items().length})
        </span>
      </div>
      <Show when={!currentID()}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">无活动会话</div>
      </Show>
      <Show when={currentID() && items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">当前任务未产生子智能体</div>
      </Show>
      <For each={items()}>
        {(s) => {
          const archived = !!s.time?.archived
          const status = () => sync.data.session_status[s.id]
          const statusType = () => status()?.type ?? "idle"
          const statusLabel = () => {
            if (archived) return "已归档"
            const t = statusType()
            if (t === "busy") return "运行中"
            if (t === "retry") return "异常重试"
            if (t === "queued") return "等待中"
            return "已完成"
          }
          return (
            <button
              type="button"
              class="flex items-start gap-2 px-2 py-1.5 rounded hover:bg-surface-raised-base cursor-pointer text-left w-full"
              classList={{ "opacity-60": archived }}
              onClick={() => open(s.id)}
              title={s.title || s.id}
            >
              <span
                class="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5"
                classList={{
                  "bg-icon-weak": archived,
                  "bg-icon-success-base": !archived && statusType() === "idle",
                  "bg-icon-warning-base animate-pulse": !archived && statusType() === "busy",
                  "bg-icon-critical-base": !archived && statusType() === "retry",
                  "bg-text-weaker animate-pulse": !archived && statusType() === "queued",
                }}
              />
              <div class="flex flex-col min-w-0 flex-1">
                <span class="text-12-regular text-text-strong truncate">
                  {s.title || "(未命名子会话)"}
                </span>
                <span class="text-11-regular text-text-weaker truncate">
                  {fmtTime(s.time?.created)}
                  {" · "}
                  {statusLabel()}
                </span>
              </div>
              <Icon
                name="chevron-right"
                size="small"
                class="shrink-0 mt-1 text-icon-weak"
              />
            </button>
          )
        }}
      </For>
    </div>
  )
}

export function FilesPanelList(props: {
  openTab: (value: string) => void
  file: ReturnType<typeof useFile>
}) {
  const sync = useSync()
  const language = useLanguage()
  const platform = usePlatform()
  const sdk = useSDK()
  const [filter, setFilter] = createSignal("")

  // Resolve current project info from sync. The directory header is set per
  // request; sync.data.project here is the *active* project info loaded by the
  // child store for this session's worktree.
  const project = createMemo(() => sync.data.project)
  const projectName = createMemo(() => {
    const meta = sync.data.projectMeta
    if (meta?.name) return meta.name
    const id = project()
    if (!id) return language.t("session.tab.files")
    return id
  })

  // Pull a flat list of files (all of them, gitignore-aware) once so we can do
  // an instant search filter; FileTree handles the lazy-load tree view.
  const [allPaths] = createResource(
    () => sync.data.path.directory,
    async (dir) => {
      if (!dir) return [] as string[]
      const paths: string[] = []
      const walk = async (currentDir: string) => {
        const nodes = await sdk.client.file.list({ path: currentDir }).then((x) => x.data ?? [])
        for (const node of nodes) {
          if (node.type === "file") paths.push(node.path)
          else if (node.type === "directory") await walk(node.path)
        }
      }
      await walk("")
      return paths
    },
  )

  const allowed = createMemo(() => {
    const f = filter().trim().toLowerCase()
    if (!f) return undefined
    const paths = allPaths()
    if (!paths) return undefined
    return paths.filter((p) => p.toLowerCase().includes(f))
  })

  return (
    <div class="flex flex-col h-full min-h-0 gap-1">
      <div class="flex flex-col gap-1 px-2 pt-2 pb-1 border-b border-border-weak-base shrink-0">
        <div class="flex items-center justify-between gap-2">
          <span class="text-11-medium text-text-weaker uppercase tracking-wider truncate">
            {language.t("session.tab.files")}
          </span>
          <div class="flex items-center gap-1">
            <Show when={sync.data.path.directory}>
              <button
                type="button"
                class="flex items-center justify-center size-5 rounded text-text-weak hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
                onClick={() => props.file.tree.refresh("")}
                title="刷新文件列表"
              >
                <Icon name="refresh" size="small" />
              </button>
              <button
                type="button"
                class="flex items-center gap-1 px-2 py-0.5 rounded text-[11px] text-text-weak hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
                onClick={() => {
                  const dir = sync.data.path.directory
                  if (!dir) return
                  void openLocalPath(dir, platform.openPath).then((result) => {
                    if (!result.ok) showOpenFailure(language, result)
                  })
                }}
                title="在文件管理器中打开"
              >
                <Icon name="folder" size="small" />
                <span>打开</span>
              </button>
            </Show>
            <span class="text-10-medium px-1.5 py-0.5 rounded bg-surface-base text-text-weaker shrink-0 font-mono">
              {project() || "—"}
            </span>
          </div>
        </div>
        <div class="text-12-regular text-text-strong truncate">{projectName()}</div>
        <div class="text-11-regular text-text-weaker truncate font-mono" title={sync.data.path.directory}>
          {sync.data.path.directory || "—"}
        </div>
        <input
          type="text"
          placeholder={language.t("session.files.searchPlaceholder")}
          value={filter()}
          onInput={(e) => setFilter(e.currentTarget.value)}
          class="mt-1 w-full px-2 py-1 text-12-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong placeholder:text-text-weaker"
        />
      </div>
      <div class="flex-1 min-h-0 overflow-y-auto px-3 py-1">
        <FileTree
          path=""
          allowed={allowed()}
          onFileClick={(node) => props.openTab(props.file.tab(node.path))}
        />
      </div>
    </div>
  )
}

type WebSection = "endpoints" | "roles" | "credentials" | "objects" | "functions" | "sensitives" | "subdomains"

const webSections: { id: WebSection; label: string }[] = [
  { id: "endpoints", label: "接口" },
  { id: "roles", label: "角色" },
  { id: "credentials", label: "凭据" },
  { id: "objects", label: "对象" },
  { id: "functions", label: "功能" },
  { id: "sensitives", label: "敏感信息" },
  { id: "subdomains", label: "子域名" },
]

const endpointStatusColor = (status: string) => {
  if (status === "processed") return "bg-icon-success-base"
  if (status === "processing") return "bg-icon-warning-base"
  return "bg-surface-inset-base"
}

const endpointStatusLabel = (status: string) => {
  if (status === "processed") return "已分析"
  if (status === "processing") return "分析中"
  return "待分析"
}

const endpointStatusTextColor = (status: string) => {
  if (status === "processed") return "text-icon-success-base"
  if (status === "processing") return "text-icon-warning-base"
  return "text-text-weaker"
}

const functionActionColor = (action: string) => {
  if (action === "create") return "text-icon-success-base"
  if (action === "read") return "text-icon-interactive-base"
  if (action === "update") return "text-icon-warning-base"
  if (action === "delete") return "text-icon-critical-base"
  return "text-text-weak"
}

type DedupeCfg = { dedupeEnabled: boolean }

export function WebContextPanelList(props: {
  dedupeCfg: () => DedupeCfg | undefined
  dedupeLoading: () => boolean
  toggleDedupe: (next: boolean) => void
}) {
  const sync = useSync()
  const sdk = useSDK()
  const server = useServer()
  const language = useLanguage()
  const params = useParams()
  const [section, setSection] = createSignal<WebSection>("endpoints")
  const [hovered, setHovered] = createSignal<string | null>(null)
  const [search, setSearch] = createSignal("")
  const [filter, setFilter] = createSignal<string>("")
  const [revealed, setRevealed] = createSignal<Record<string, boolean>>({})

  // Reset section-scoped UI state when switching sections.
  createEffect(() => {
    section()
    setSearch("")
    setFilter("")
  })

  const sessionID = () => params.id ?? ""

  // Fetch web context for active session
  createEffect(() => {
    const id = sessionID()
    if (!id) return
    void sync.session.request(id)
    void sync.session.webCredentials(id)
    void sync.session.webRoles(id)
    void sync.session.webObjects(id)
    void sync.session.webFunctions(id)
    void sync.session.webSensitives(id)
    void sync.session.webSubdomains(id)
  })

  // Endpoint count by hostname — surfaced as a secondary label on subdomain rows
  // so the operator can immediately see which subdomains have observed traffic.
  const endpointsByHost = createMemo(() => {
    const id = sessionID()
    if (!id) return new Map<string, number>()
    const list = (sync.data.request[id] ?? []) as Array<Record<string, unknown>>
    const map = new Map<string, number>()
    for (const r of list) {
      // Try to extract host from normalized_path (rarely set) or raw_request.
      const raw = (r.raw_request as string) ?? ""
      const m = raw.match(/host:\s*([^\s\r\n]+)/i)
      const host = m ? m[1].toLowerCase().split(":")[0] : null
      if (!host) continue
      map.set(host, (map.get(host) ?? 0) + 1)
    }
    return map
  })

  const items = createMemo(() => {
    const id = sessionID()
    if (!id) return []
    const s = section()
    const raw = (() => {
      if (s === "endpoints") return sync.data.request[id] ?? []
      if (s === "roles") return sync.data.web_role[id] ?? []
      if (s === "credentials") return sync.data.web_credential[id] ?? []
      if (s === "objects") return sync.data.web_object[id] ?? []
      if (s === "functions") return sync.data.web_function[id] ?? []
      if (s === "sensitives") return sync.data.web_sensitive[id] ?? []
      if (s === "subdomains") return sync.data.web_subdomain[id] ?? []
      return []
    })() as Array<Record<string, unknown>>

    const q = search().trim().toLowerCase()
    const f = filter()
    const filtered = raw.filter((it) => {
      // Section-specific filter chips
      if (f) {
        if (s === "sensitives" && (it.type as string) !== f) return false
        if (s === "subdomains" && (it.status as string ?? "unknown") !== f) return false
      }
      if (!q) return true
      // Cheap multi-field substring search
      const hay = [
        it.name,
        it.label,
        it.normalized_path,
        it.hostname,
        it.ip,
        it.value,
        it.type,
        it.source,
      ]
        .filter((v) => typeof v === "string")
        .join(" ")
        .toLowerCase()
      return hay.includes(q)
    })

    // Pinned items float to the top across all sections that support pinning.
    return [...filtered].sort((a, b) => {
      const ap = a.pinned ? 1 : 0
      const bp = b.pinned ? 1 : 0
      return bp - ap
    })
  })

  // Filter chip options per section (empty = no chip bar).
  const filterChips = createMemo<Array<{ id: string; label: string }>>(() => {
    const id = sessionID()
    if (!id) return []
    const s = section()
    if (s === "sensitives") {
      const list = (sync.data.web_sensitive[id] ?? []) as Array<Record<string, unknown>>
      const types = new Set<string>()
      for (const it of list) if (typeof it.type === "string") types.add(it.type)
      return [...types].sort().map((t) => ({ id: t, label: t }))
    }
    if (s === "subdomains") {
      return [
        { id: "alive", label: "alive" },
        { id: "dead", label: "dead" },
        { id: "unknown", label: "unknown" },
      ]
    }
    return []
  })

  const totalCount = createMemo(() => {
    const id = sessionID()
    if (!id) return 0
    return (
      (sync.data.request[id]?.length ?? 0) +
      (sync.data.web_role[id]?.length ?? 0) +
      (sync.data.web_credential[id]?.length ?? 0) +
      (sync.data.web_object[id]?.length ?? 0) +
      (sync.data.web_function[id]?.length ?? 0) +
      (sync.data.web_sensitive[id]?.length ?? 0) +
      (sync.data.web_subdomain[id]?.length ?? 0)
    )
  })

  const removeRequest = async (requestID: string) => {
    const id = sessionID()
    if (!id) return
    await fetch(`${sdk.url}/session/${id}/request/${requestID}`, {
      method: "DELETE",
      headers: authHeaders(server),
    }).catch(() => {})
    void sync.session.request(id)
  }

  const pinRequest = async (requestID: string, pinned: boolean) => {
    const id = sessionID()
    if (!id) return
    await fetch(`${sdk.url}/session/${id}/request/${requestID}/pin`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({ pinned }),
    }).catch(() => {})
    void sync.session.request(id)
  }

  // Generic delete/pin used by sensitives + subdomains. The backend exposes
  // the same shape for both resources so a single helper keeps the UI lean.
  const removeWeb = async (kind: "sensitives" | "subdomains", itemID: string) => {
    const id = sessionID()
    if (!id) return
    await fetch(`${sdk.url}/session/${id}/web/${kind}/${itemID}`, {
      method: "DELETE",
      headers: authHeaders(server),
    }).catch(() => {})
    // Optimistic refresh — SSE will reconcile shortly anyway.
    if (kind === "sensitives") void sync.session.webSensitives(id)
    else void sync.session.webSubdomains(id)
  }
  const pinWeb = async (kind: "sensitives" | "subdomains", itemID: string, pinned: boolean) => {
    const id = sessionID()
    if (!id) return
    await fetch(`${sdk.url}/session/${id}/web/${kind}/${itemID}/pin`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({ pinned }),
    }).catch(() => {})
    if (kind === "sensitives") void sync.session.webSensitives(id)
    else void sync.session.webSubdomains(id)
  }

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text)
      showToast({ title: "已复制", variant: "success" })
    } catch {
      showToast({ title: "复制失败", variant: "error" })
    }
  }

  // Jump from a sensitive hit to its originating request: switch to the
  // endpoints tab and briefly highlight the row via the hovered() signal.
  const jumpToRequest = (requestID: string) => {
    setSection("endpoints")
    setHovered(requestID)
    setTimeout(() => {
      const el = document.querySelector(`[data-row-id="${requestID}"]`) as HTMLElement | null
      el?.scrollIntoView({ block: "center", behavior: "smooth" })
    }, 50)
  }

  // Export current section view (post search/filter) as JSON or CSV.
  const exportData = (format: "json" | "csv") => {
    const rows = items()
    if (rows.length === 0) {
      showToast({ title: "无数据可导出" })
      return
    }
    const s = section()
    const ts = new Date().toISOString().replace(/[:.]/g, "-")
    const filename = `${s}-${ts}.${format}`
    let blob: Blob
    if (format === "json") {
      blob = new Blob([JSON.stringify(rows, null, 2)], { type: "application/json" })
    } else {
      const cols = Array.from(
        rows.reduce<Set<string>>((acc, r) => {
          for (const k of Object.keys(r)) if (typeof r[k] !== "object") acc.add(k)
          return acc
        }, new Set()),
      )
      const esc = (v: unknown) => {
        const s = v == null ? "" : String(v)
        return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
      }
      const lines = [cols.join(","), ...rows.map((r) => cols.map((c) => esc((r as Record<string, unknown>)[c])).join(","))]
      blob = new Blob([lines.join("\n")], { type: "text/csv" })
    }
    const url = URL.createObjectURL(blob)
    const a = document.createElement("a")
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  // Per-section empty-state copy for friendlier UX.
  const emptyLabel = createMemo(() => {
    const s = section()
    if (s === "endpoints") return "暂无接口"
    if (s === "roles") return "暂无角色"
    if (s === "credentials") return "暂无凭据"
    if (s === "objects") return "暂无对象"
    if (s === "functions") return "暂无功能"
    if (s === "sensitives") return "暂无敏感信息"
    if (s === "subdomains") return "暂无子域名"
    return language.t("dialog.web.empty")
  })

  // Mask sensitive values by default; click eye icon to reveal.
  const maskValue = (v: string) => {
    if (!v) return ""
    if (v.length <= 8) return "•".repeat(v.length)
    return v.slice(0, 4) + "••••" + v.slice(-4)
  }

  return (
    <div class="flex flex-col gap-0.5">
      <div class="flex items-center justify-between px-2 py-1">
        <span class="text-11-medium text-text-weaker uppercase tracking-wider">
          {language.t("dialog.web.title")} ({totalCount()})
        </span>
        {/* Export menu — pure download, no permission needed */}
        <Show when={sessionID() && items().length > 0}>
          <div class="flex items-center gap-0.5">
            <Tooltip value="导出 JSON" placement="top">
              <button
                class="p-0.5 rounded cursor-pointer border-none bg-transparent text-text-weak hover:text-text-strong hover:bg-surface-base"
                onClick={() => exportData("json")}
              >
                <Icon name="download" size="small" />
              </button>
            </Tooltip>
            <Tooltip value="导出 CSV" placement="top">
              <button
                class="px-1 py-0.5 rounded text-10-medium cursor-pointer border-none bg-transparent text-text-weak hover:text-text-strong hover:bg-surface-base"
                onClick={() => exportData("csv")}
              >
                CSV
              </button>
            </Tooltip>
          </div>
        </Show>
      </div>

      {/* Section pills */}
      <div class="flex items-center gap-1 px-2 py-1 flex-wrap">
        <For each={webSections}>
          {(s) => (
            <button
              class="px-2 py-0.5 rounded text-11-medium cursor-pointer border-none"
              classList={{
                "bg-surface-base text-text-strong": s.id === section(),
                "bg-transparent text-text-weak hover:text-text-base": s.id !== section(),
              }}
              onClick={() => setSection(s.id)}
            >
              {s.label}
            </button>
          )}
        </For>
      </div>

      {/* Search box — present for every section once a session is loaded */}
      <Show when={sessionID()}>
        <div class="px-2 py-1">
          <input
            type="text"
            placeholder="搜索..."
            value={search()}
            onInput={(e) => setSearch(e.currentTarget.value)}
            class="w-full px-2 py-1 text-12-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong placeholder:text-text-weaker"
          />
        </div>
      </Show>

      {/* Filter chips — section-aware (sensitive types, subdomain status) */}
      <Show when={filterChips().length > 0}>
        <div class="flex items-center gap-1 px-2 py-1 flex-wrap">
          <button
            class="px-1.5 py-0.5 rounded text-10-medium cursor-pointer border-none"
            classList={{
              "bg-surface-base text-text-strong": filter() === "",
              "bg-transparent text-text-weak hover:text-text-base": filter() !== "",
            }}
            onClick={() => setFilter("")}
          >
            全部
          </button>
          <For each={filterChips()}>
            {(c) => (
              <button
                class="px-1.5 py-0.5 rounded text-10-medium cursor-pointer border-none uppercase"
                classList={{
                  "bg-surface-base text-text-strong": filter() === c.id,
                  "bg-transparent text-text-weak hover:text-text-base": filter() !== c.id,
                }}
                onClick={() => setFilter(c.id)}
              >
                {c.label}
              </button>
            )}
          </For>
        </div>
      </Show>

      {/* Dedupe toggle - only visible when endpoints tab is active */}
      <Show when={section() === "endpoints"}>
        <div class="flex items-center justify-between px-2 py-1 border-b border-border-weak-base">
          <span class="text-11-regular text-text-weak">请求去重</span>
          <Toggle
            checked={props.dedupeCfg()?.dedupeEnabled ?? true}
            disabled={props.dedupeLoading()}
            onChange={(checked) => props.toggleDedupe(checked)}
          />
        </div>
      </Show>

      <Show when={!sessionID()}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">{language.t("dialog.web.noSession")}</div>
      </Show>
      <Show when={sessionID() && items().length === 0}>
        <div class="px-2 py-3 text-center text-12-regular text-text-weak">{emptyLabel()}</div>
      </Show>
      <For each={items()}>
        {(item) => {
          const v = item as Record<string, unknown>
          const id = v.id as string
          return (
            <div
              class="flex items-start gap-2 px-2 py-1 rounded group hover:bg-surface-raised-base"
              classList={{ "ring-1 ring-icon-warning-base": hovered() === id && section() === "endpoints" }}
              data-row-id={id}
              onMouseEnter={() => setHovered(id)}
              onMouseLeave={() => setHovered(null)}
            >
              <Show when={section() === "endpoints"}>
                <span class={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${endpointStatusColor(v.status as string)}`} />
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="text-12-medium text-text-interactive-base shrink-0">{v.method as string}</span>
                  <span class="text-12-regular truncate flex-1">{v.normalized_path as string}</span>
                  <span class={`text-10-regular shrink-0 ${endpointStatusTextColor(v.status as string)}`}>
                    {endpointStatusLabel(v.status as string)}
                  </span>
                </div>
                {/* Action buttons on hover */}
                <Show when={hovered() === id}>
                  <div class="flex items-center gap-0.5 shrink-0">
                    <Tooltip value={v.pinned ? "取消置顶" : "置顶"} placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                        classList={{ "text-icon-warning-base": !!v.pinned }}
                        onClick={() => pinRequest(id, !v.pinned)}
                      >
                        <Icon name="arrow-up" size="small" />
                      </button>
                    </Tooltip>
                    <Tooltip value="删除" placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-icon-critical-base"
                        onClick={() => removeRequest(id)}
                      >
                        <Icon name="trash" size="small" />
                      </button>
                    </Tooltip>
                  </div>
                </Show>
                <Show when={hovered() !== id && v.pinned}>
                  <span class="text-icon-warning-base shrink-0">
                    <Icon name="arrow-up" size="small" />
                  </span>
                </Show>
              </Show>
              <Show when={section() === "roles"}>
                <span class="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 bg-icon-interactive-base" />
                <div class="flex flex-col min-w-0 flex-1">
                  <span class="text-12-regular truncate">
                    {v.name as string}
                    {v.level != null ? ` L${v.level}` : ""}
                  </span>
                </div>
              </Show>
              <Show when={section() === "credentials"}>
                <span class="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 bg-icon-success-base" />
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="text-12-medium text-text-interactive-base shrink-0">{(v.type as string) ?? "auth"}</span>
                  <span class="text-12-regular truncate">{v.label as string}</span>
                </div>
              </Show>
              <Show when={section() === "objects"}>
                <span class="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 bg-surface-inset-base" />
                <span class="text-12-regular truncate">{v.name as string}</span>
              </Show>
              <Show when={section() === "functions"}>
                <Icon
                  name="dash"
                  size="small"
                  classList={{
                    "shrink-0 mt-0.5": true,
                    [functionActionColor(v.action_type as string)]: true,
                  }}
                />
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="text-12-medium text-text-weaker shrink-0">
                    {String(v.action_type).charAt(0).toUpperCase()}
                  </span>
                  <span class="text-12-regular truncate">{v.name as string}</span>
                </div>
              </Show>
              <Show when={section() === "sensitives"}>
                <span class="w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 bg-icon-critical-base" />
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="text-12-medium text-icon-critical-base shrink-0 uppercase">{v.type as string}</span>
                  <span class="text-12-regular truncate" title={v.value as string}>
                    {v.value ? (revealed()[id] ? (v.value as string) : maskValue(v.value as string)) : (v.name as string)}
                  </span>
                </div>
                <Show when={v.source}>
                  <span class="text-10-regular text-text-weaker shrink-0">{v.source as string}</span>
                </Show>
                <Show when={hovered() === id}>
                  <div class="flex items-center gap-0.5 shrink-0">
                    <Show when={v.value}>
                      <Tooltip value={revealed()[id] ? "隐藏" : "显示明文"} placement="top">
                        <button
                          class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                          onClick={() => setRevealed((r) => ({ ...r, [id]: !r[id] }))}
                        >
                          <Icon name="eye" size="small" />
                        </button>
                      </Tooltip>
                      <Tooltip value="复制" placement="top">
                        <button
                          class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                          onClick={() => copyText(v.value as string)}
                        >
                          <Icon name="copy" size="small" />
                        </button>
                      </Tooltip>
                    </Show>
                    <Show when={v.request_id}>
                      <Tooltip value="跳转到请求" placement="top">
                        <button
                          class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                          onClick={() => jumpToRequest(v.request_id as string)}
                        >
                          <Icon name="link" size="small" />
                        </button>
                      </Tooltip>
                    </Show>
                    <Tooltip value={v.pinned ? "取消置顶" : "置顶"} placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                        classList={{ "text-icon-warning-base": !!v.pinned }}
                        onClick={() => pinWeb("sensitives", id, !v.pinned)}
                      >
                        <Icon name="arrow-up" size="small" />
                      </button>
                    </Tooltip>
                    <Tooltip value="删除" placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-icon-critical-base"
                        onClick={() => removeWeb("sensitives", id)}
                      >
                        <Icon name="trash" size="small" />
                      </button>
                    </Tooltip>
                  </div>
                </Show>
                <Show when={hovered() !== id && v.pinned}>
                  <span class="text-icon-warning-base shrink-0">
                    <Icon name="arrow-up" size="small" />
                  </span>
                </Show>
              </Show>
              <Show when={section() === "subdomains"}>
                <span class={`w-1.5 h-1.5 rounded-full shrink-0 mt-1.5 ${(v.status as string) === "alive" ? "bg-icon-success-base" : (v.status as string) === "dead" ? "bg-icon-critical-base" : "bg-surface-inset-base"}`} />
                <div class="flex items-center gap-1.5 min-w-0 flex-1">
                  <span class="text-12-regular truncate">{v.hostname as string}</span>
                  <Show when={(endpointsByHost().get(v.hostname as string) ?? 0) > 0}>
                    <span class="text-10-regular text-text-weakest shrink-0">· {endpointsByHost().get(v.hostname as string)} 接口</span>
                  </Show>
                </div>
                <Show when={v.ip}>
                  <span class="text-10-regular text-text-weaker shrink-0">{v.ip as string}</span>
                </Show>
                <Show when={v.source && hovered() !== id}>
                  <span class="text-10-regular text-text-weakest shrink-0 ml-1">{v.source as string}</span>
                </Show>
                <Show when={hovered() === id}>
                  <div class="flex items-center gap-0.5 shrink-0">
                    <Tooltip value="复制 hostname" placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                        onClick={() => copyText(v.hostname as string)}
                      >
                        <Icon name="copy" size="small" />
                      </button>
                    </Tooltip>
                    <Tooltip value={v.pinned ? "取消置顶" : "置顶"} placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-text-strong"
                        classList={{ "text-icon-warning-base": !!v.pinned }}
                        onClick={() => pinWeb("subdomains", id, !v.pinned)}
                      >
                        <Icon name="arrow-up" size="small" />
                      </button>
                    </Tooltip>
                    <Tooltip value="删除" placement="top">
                      <button
                        class="p-0.5 rounded cursor-pointer border-none bg-transparent hover:bg-surface-base text-text-weak hover:text-icon-critical-base"
                        onClick={() => removeWeb("subdomains", id)}
                      >
                        <Icon name="trash" size="small" />
                      </button>
                    </Tooltip>
                  </div>
                </Show>
                <Show when={hovered() !== id && v.pinned}>
                  <span class="text-icon-warning-base shrink-0">
                    <Icon name="arrow-up" size="small" />
                  </span>
                </Show>
              </Show>
            </div>
          )
        }}
      </For>
    </div>
  )
}

type SessionSidePanelViewModel = {
  messages: () => Message[]
  visibleUserMessages: () => UserMessage[]
  view: () => ReturnType<ReturnType<typeof useLayout>["view"]>
  info: () => ReturnType<ReturnType<typeof useSync>["session"]["get"]>
}

export function SessionSidePanel(props: {
  open: boolean
  reviewOpen: boolean
  language: ReturnType<typeof useLanguage>
  layout: ReturnType<typeof useLayout>
  command: ReturnType<typeof useCommand>
  dialog: ReturnType<typeof useDialog>
  file: ReturnType<typeof useFile>
  comments: ReturnType<typeof useComments>
  hasReview: boolean
  reviewCount: number
  reviewTab: boolean
  contextOpen: () => boolean
  openedTabs: () => string[]
  activeTab: () => string
  activeFileTab: () => string | undefined
  tabs: () => ReturnType<ReturnType<typeof useLayout>["tabs"]>
  openTab: (value: string) => void
  showAllFiles: () => void
  reviewPanel: () => JSX.Element
  vm: SessionSidePanelViewModel
  handoffFiles: () => Record<string, SelectedLineRange | null> | undefined
  codeComponent: NonNullable<ValidComponent>
  activeDraggable: () => string | undefined
  onDragStart: (event: unknown) => void
  onDragEnd: () => void
  onDragOver: (event: DragEvent) => void
  fileTreeTab: () => "changes" | "all"
  setFileTreeTabValue: (value: string) => void
  diffsReady: boolean
  diffFiles: string[]
  kinds: Map<string, "add" | "del" | "mix">
  activeDiff?: string
  focusReviewDiff: (path: string) => void
}) {
  const openedTabs = createMemo(() => props.openedTabs())

  let tabListEl: HTMLDivElement | undefined
  const [tabScroll, setTabScroll] = createSignal({ left: false, right: false })
  const updateTabScroll = () => {
    const el = tabListEl
    if (!el) return
    setTabScroll({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 })
  }
  const scrollTabBy = (delta: number) => tabListEl?.scrollBy({ left: delta, behavior: "smooth" })

  // ── Tab counters ─────────────────────────────────────────────────
  // Pull live counts from the same sync store the panel content reads,
  // so the tab badges update reactively (open vulns, todos active,
  // total web context entries, child sessions). We deliberately count
  // *open* / *active* items rather than totals so the badge reflects
  // outstanding work for the operator.
  const sync = useSync()
  const sdk = useSDK()
  const server = useServer()
  const sid = createMemo(() => props.vm.info()?.id ?? "")
  const [dedupeCfg, { refetch: refetchDedupe }] = createResource<DedupeCfg>(async () => {
    const res = await fetch(`${sdk.url}/proxy/settings`, { headers: authHeaders(server) })
    if (!res.ok) throw new Error("failed")
    return res.json()
  })
  const toggleDedupe = async (next: boolean) => {
    await fetch(`${sdk.url}/proxy/settings`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({ dedupeEnabled: next }),
    }).catch(() => {})
    refetchDedupe()
  }
  const vulnCount = createMemo(() => {
    const id = sid()
    if (!id) return 0
    return (sync.data.vulnerability?.[id] ?? []).filter((v) => v.status !== "fixed" && v.status !== "ignored").length
  })
  const webCount = createMemo(() => {
    const id = sid()
    if (!id) return 0
    return (
      (sync.data.request[id]?.length ?? 0) +
      (sync.data.web_role[id]?.length ?? 0) +
      (sync.data.web_credential[id]?.length ?? 0) +
      (sync.data.web_object[id]?.length ?? 0) +
      (sync.data.web_function[id]?.length ?? 0) +
      (sync.data.web_sensitive[id]?.length ?? 0) +
      (sync.data.web_subdomain[id]?.length ?? 0)
    )
  })
  const todoCount = createMemo(() => {
    const id = sid()
    if (!id) return 0
    return (sync.data.todo[id] ?? []).filter((t) => t.status !== "completed" && t.status !== "cancelled").length
  })
  const blackboardCount = createMemo(() => {
    const id = sid()
    if (!id) return 0
    return (sync.data.blackboard[id] ?? []).length
  })
  const relationCount = createMemo(() => {
    const id = sid()
    if (!id) return 0
    return (sync.data.blackboard_relation[id] ?? []).length
  })
  const [childBackfillCount, setChildBackfillCount] = createSignal(0)
  const childCount = createMemo(() => {
    const id = sid()
    if (!id) return 0
    const fromSync = (sync.data.session ?? []).filter((s) => (s as { parentID?: string }).parentID === id).length
    return Math.max(fromSync, childBackfillCount())
  })

  // Eagerly prime the data sources backing every tab badge. Without this
  // the counts only populated *after* the user clicked a tab, because the
  // corresponding `*PanelList` components owned the fetch effect and had
  // not mounted yet. Running the fetches here as soon as a session is
  // active means the numbers are visible the moment the conversation
  // view loads.
  createEffect(() => {
    const id = sid()
    if (!id) return
    void sync.session.vulnerability(id)
    void sync.session.todo(id)
    void sync.session.blackboard(id)
    void sync.session.blackboardRelation(id)
    void sync.session.request(id)
    void sync.session.webCredentials(id)
    void sync.session.webRoles(id)
    void sync.session.webObjects(id)
    void sync.session.webFunctions(id)
    void sdk.client.session
      .children({ sessionID: id })
      .then((x) => setChildBackfillCount((x.data ?? []).length))
      .catch(() => {})
  })

  return (
    <Show when={props.open}>
      <aside
        id="review-panel"
        aria-label={props.language.t("session.panel.reviewAndFiles")}
        class="relative min-w-0 h-full border-l border-border-weak-base flex"
        classList={{
          "flex-1": props.reviewOpen,
          "shrink-0": !props.reviewOpen,
        }}
        style={{ width: props.reviewOpen ? undefined : `${props.layout.fileTree.width()}px` }}
      >
        <Show when={props.reviewOpen}>
          <div class="flex-1 min-w-0 h-full">
            <DragDropProvider
              onDragStart={props.onDragStart}
              onDragEnd={props.onDragEnd}
              onDragOver={props.onDragOver}
              collisionDetector={closestCenter}
            >
              <DragDropSensors />
              <ConstrainDragYAxis />
              <Tabs value={props.activeTab()} onChange={props.openTab}>
                <div class="sticky top-0 shrink-0 flex relative">
                  <Show when={tabScroll().left}>
                    <button
                      type="button"
                      class="absolute left-0 top-0 bottom-0 z-20 w-8 flex items-center justify-center cursor-pointer border-b border-border-weak-base"
                      style={{ background: "linear-gradient(to right, var(--background-stronger) 60%, transparent)" }}
                      onClick={() => scrollTabBy(-200)}
                      title="向左滚动"
                    >
                      <Icon name="arrow-left" size="small" class="text-text-weak" />
                    </button>
                  </Show>
                  <Tabs.List
                    ref={(el: HTMLDivElement) => {
                      tabListEl = el
                      const stop = createFileTabListSync({ el, contextOpen: props.contextOpen })
                      el.addEventListener("scroll", updateTabScroll, { passive: true })
                      const ro = new ResizeObserver(updateTabScroll)
                      ro.observe(el)
                      updateTabScroll()
                      onCleanup(() => {
                        stop()
                        el.removeEventListener("scroll", updateTabScroll)
                        ro.disconnect()
                      })
                    }}
                  >
                    <Show when={props.contextOpen()}>
                      <Tabs.Trigger
                        value="context"
                        closeButton={
                          <Tooltip value={props.language.t("common.closeTab")} placement="bottom">
                            <IconButton
                              icon="close-small"
                              variant="ghost"
                              class="h-5 w-5"
                              onClick={() => props.tabs().close("context")}
                              aria-label={props.language.t("common.closeTab")}
                            />
                          </Tooltip>
                        }
                        hideCloseButton
                        onMiddleClick={() => props.tabs().close("context")}
                      >
                        <div class="flex items-center gap-2">
                          <SessionContextUsage variant="indicator" />
                          <div>{props.language.t("session.tab.context")}</div>
                        </div>
                      </Tabs.Trigger>
                    </Show>
                    <Tabs.Trigger value="vulns-panel">
                      <TabLabel emoji="🛡️" label="漏洞" count={vulnCount()} tone="danger" />
                    </Tabs.Trigger>
                    <Tabs.Trigger value="web-panel">
                      <TabLabel emoji="🌐" label="Proxy" />
                    </Tabs.Trigger>
                    <Tabs.Trigger value="todo-panel">
                      <TabLabel emoji="✅" label="待办" count={todoCount()} tone="warning" />
                    </Tabs.Trigger>
                    <Tabs.Trigger value="files-panel">
                      <TabLabel emoji="📁" label={props.language.t("session.tab.files")} />
                    </Tabs.Trigger>
                    <Tabs.Trigger value="children-panel">
                      <TabLabel emoji="🧬" label="子会话" count={childCount()} />
                    </Tabs.Trigger>
                    <Tabs.Trigger value="blackboard-panel">
                      <TabLabel emoji="📋" label="摘要" count={blackboardCount()} />
                    </Tabs.Trigger>
                    <Tabs.Trigger value="attack-path-panel">
                      <TabLabel emoji="🎯" label={props.language.t("session.tab.attackPath")} count={relationCount()} />
                    </Tabs.Trigger>
                    <SortableProvider ids={openedTabs()}>
                      <For each={openedTabs()}>
                        {(tab) => <SortableTab tab={tab} onTabClose={props.tabs().close} />}
                      </For>
                    </SortableProvider>
                    <StickyAddButton>
                      <TooltipKeybind
                        title={props.language.t("command.file.open")}
                        keybind={props.command.keybind("file.open")}
                        class="flex items-center"
                      >
                        <IconButton
                          icon="plus-small"
                          variant="ghost"
                          iconSize="large"
                          onClick={() =>
                            props.dialog.show(() => <DialogSelectFile mode="files" onOpenFile={props.showAllFiles} />)
                          }
                          aria-label={props.language.t("command.file.open")}
                        />
                      </TooltipKeybind>
                    </StickyAddButton>
                  </Tabs.List>
                  <Show when={tabScroll().right}>
                    <button
                      type="button"
                      class="absolute right-12 top-0 bottom-0 z-20 w-8 flex items-center justify-center cursor-pointer border-b border-border-weak-base"
                      style={{ background: "linear-gradient(to left, var(--background-stronger) 60%, transparent)" }}
                      onClick={() => scrollTabBy(200)}
                      title="向右滚动"
                    >
                      <Icon name="arrow-right" size="small" class="text-text-weak" />
                    </button>
                  </Show>
                </div>

                <Tabs.Content value="empty" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "empty"}>
                    <div class="relative pt-2 flex-1 min-h-0 overflow-hidden">
                      <div class="h-full px-6 pb-42 flex flex-col items-center justify-center text-center gap-6">
                        <Mark class="w-14 opacity-10" />
                        <div class="text-14-regular text-text-weak max-w-56">
                          {props.language.t("session.files.selectToOpen")}
                        </div>
                      </div>
                    </div>
                  </Show>
                </Tabs.Content>

                <Show when={props.contextOpen()}>
                  <Tabs.Content value="context" class="flex flex-col h-full overflow-hidden contain-strict">
                    <Show when={props.activeTab() === "context"}>
                      <div class="relative pt-2 flex-1 min-h-0 overflow-hidden">
                        <SessionContextTab
                          messages={props.vm.messages}
                          visibleUserMessages={props.vm.visibleUserMessages}
                          view={props.vm.view}
                          info={props.vm.info}
                        />
                      </div>
                    </Show>
                  </Tabs.Content>
                </Show>

                <Tabs.Content value="vulns-panel" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "vulns-panel"}>
                    <div class="relative pt-2 flex-1 min-h-0 overflow-y-auto px-2">
                      <VulnsPanelList />
                    </div>
                  </Show>
                </Tabs.Content>

                <Tabs.Content value="web-panel" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "web-panel"}>
                    <div class="relative pt-2 flex-1 min-h-0 overflow-y-auto px-2">
                      <WebContextPanelList
                        dedupeCfg={dedupeCfg}
                        dedupeLoading={() => dedupeCfg.loading}
                        toggleDedupe={toggleDedupe}
                      />
                    </div>
                  </Show>
                </Tabs.Content>

                <Tabs.Content value="todo-panel" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "todo-panel"}>
                    <div class="relative pt-2 flex-1 min-h-0 overflow-y-auto px-2">
                      <TodoPanelList />
                    </div>
                  </Show>
                </Tabs.Content>

                <Tabs.Content value="files-panel" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "files-panel"}>
                    <FilesPanelList openTab={props.openTab} file={props.file} />
                  </Show>
                </Tabs.Content>

                <Tabs.Content value="children-panel" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "children-panel"}>
                    <div class="relative pt-2 flex-1 min-h-0 overflow-y-auto px-2">
                      <ChildSessionsPanelList />
                    </div>
                  </Show>
                </Tabs.Content>

                <Tabs.Content value="blackboard-panel" class="flex flex-col h-full overflow-hidden contain-strict">
                  <Show when={props.activeTab() === "blackboard-panel"}>
                    <div class="relative pt-2 flex-1 min-h-0 overflow-y-auto px-2">
                      <BlackboardPanelList />
                    </div>
                  </Show>
                </Tabs.Content>

                <Tabs.Content value="attack-path-panel" class="flex flex-col h-full overflow-visible">
                  <Show when={props.activeTab() === "attack-path-panel"}>
                    <AttackPathPanel />
                  </Show>
                </Tabs.Content>

                <Show when={props.activeFileTab()} keyed>
                  {(tab) => (
                    <FileTabContent
                      tab={tab}
                      activeTab={props.activeTab}
                      tabs={props.tabs}
                      view={props.vm.view}
                      handoffFiles={props.handoffFiles}
                      file={props.file}
                      comments={props.comments}
                      language={props.language}
                      codeComponent={props.codeComponent}
                    />
                  )}
                </Show>
              </Tabs>
              <DragOverlay>
                <Show when={props.activeDraggable()}>
                  {(tab) => {
                    const path = createMemo(() => props.file.pathFromTab(tab()))
                    return (
                      <div class="relative px-6 h-12 flex items-center bg-background-stronger border-x border-border-weak-base border-b border-b-transparent">
                        <Show when={path()}>{(p) => <FileVisual active path={p()} />}</Show>
                      </div>
                    )
                  }}
                </Show>
              </DragOverlay>
            </DragDropProvider>
          </div>
        </Show>

        <Show when={props.layout.fileTree.opened()}>
          <div
            id="file-tree-panel"
            class="relative shrink-0 h-full"
            style={{ width: `${props.layout.fileTree.width()}px` }}
          >
            <div
              class="h-full flex flex-col overflow-hidden group/filetree"
              classList={{ "border-l border-border-weak-base": props.reviewOpen }}
            >
              <Tabs
                variant="pill"
                value={props.fileTreeTab()}
                onChange={props.setFileTreeTabValue}
                class="h-full"
                data-scope="filetree"
              >
                <Tabs.List>
                  <Tabs.Trigger value="changes" class="flex-1" classes={{ button: "w-full" }}>
                    {props.reviewCount}{" "}
                    {props.language.t(
                      props.reviewCount === 1 ? "session.review.change.one" : "session.review.change.other",
                    )}
                  </Tabs.Trigger>
                  <Tabs.Trigger value="all" class="flex-1" classes={{ button: "w-full" }}>
                    {props.language.t("session.files.all")}
                  </Tabs.Trigger>
                </Tabs.List>
                <Tabs.Content value="changes" class="bg-background-base px-3 py-0">
                  <Switch>
                    <Match when={props.hasReview}>
                      <Show
                        when={props.diffsReady}
                        fallback={
                          <div class="px-2 py-2 text-12-regular text-text-weak">
                            {props.language.t("common.loading")}
                            {props.language.t("common.loading.ellipsis")}
                          </div>
                        }
                      >
                        <FileTree
                          path=""
                          allowed={props.diffFiles}
                          kinds={props.kinds}
                          draggable={false}
                          active={props.activeDiff}
                          onFileClick={(node) => props.focusReviewDiff(node.path)}
                        />
                      </Show>
                    </Match>
                    <Match when={true}>
                      <div class="mt-8 text-center text-12-regular text-text-weak">
                        {props.language.t("session.review.noChanges")}
                      </div>
                    </Match>
                  </Switch>
                </Tabs.Content>
                <Tabs.Content value="all" class="bg-background-base px-3 py-0">
                  <FileTree
                    path=""
                    modified={props.diffFiles}
                    kinds={props.kinds}
                    onFileClick={(node) => props.openTab(props.file.tab(node.path))}
                  />
                </Tabs.Content>
              </Tabs>
            </div>
            <ResizeHandle
              direction="horizontal"
              edge="start"
              size={props.layout.fileTree.width()}
              min={200}
              max={480}
              collapseThreshold={160}
              onResize={props.layout.fileTree.resize}
              onCollapse={props.layout.fileTree.close}
            />
          </div>
        </Show>
      </aside>
    </Show>
  )
}
