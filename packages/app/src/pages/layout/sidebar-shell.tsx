import { createMemo, createSignal, For, Show, type Accessor, type JSX } from "solid-js"
import { useNavigate, useLocation } from "@solidjs/router"
import {
  DragDropProvider,
  DragDropSensors,
  DragOverlay,
  SortableProvider,
  closestCenter,
  type DragEvent,
} from "@thisbeyond/solid-dnd"
import { ConstrainDragXAxis } from "@/utils/solid-dnd"
import { Mark } from "@hivehack-io/ui/logo"
import { Icon } from "@hivehack-io/ui/icon"
import { type LocalProject, getAvatarColors } from "@/context/layout"
import { useProfile } from "@/utils/profile"
import { useGlobalSync } from "@/context/global-sync"
import type { Part } from "@hivehack-io/sdk/v2/client"

const NAV_BTN = "flex items-center gap-3 rounded-lg px-3 py-2 text-[15px] font-medium transition-colors cursor-pointer"
const NAV_IDLE = "text-text-weak hover:bg-surface-base-hover hover:text-text-base"
const NAV_ACTIVE = "bg-surface-brand-base/15 text-text-interactive-base"

const SIDEBAR_COLLAPSED_KEY = "hh:sidebar-collapsed"
const readCollapsed = () => {
  if (typeof localStorage === "undefined") return false
  return localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === "1"
}

const [sidebarChatSearch, setSidebarChatSearch] = createSignal("")
export const useSidebarChatSearch = () => sidebarChatSearch
export const setSidebarChatSearchValue = (value: string) => setSidebarChatSearch(value)

export function partText(part: Part) {
  switch (part.type) {
    case "text":
      return part.text ?? ""
    case "tool":
      return [
        part.tool,
        JSON.stringify(part.state.input),
        // @ts-expect-error
        part.state.output,
        // @ts-expect-error
        part.state.error,
        // @ts-expect-error
        part.state.title,
      ]
        .filter((s): s is string => typeof s === "string")
        .join(" ")
    case "file":
      return part.filename ?? ""
    case "reasoning":
      return part.text ?? ""
    case "subtask":
      return [part.prompt, part.description, part.agent].filter(Boolean).join(" ")
    case "agent":
      return part.name ?? ""
    default:
      return part.type
  }
}
const [sidebarCollapsed, setSidebarCollapsedSignal] = createSignal(readCollapsed())
export const useSidebarCollapsed = () => sidebarCollapsed
export const toggleSidebarCollapsed = () => {
  const next = !sidebarCollapsed()
  setSidebarCollapsedSignal(next)
  if (typeof localStorage !== "undefined") localStorage.setItem(SIDEBAR_COLLAPSED_KEY, next ? "1" : "0")
}
export const SIDEBAR_EXPANDED_WIDTH = 200
export const SIDEBAR_COLLAPSED_WIDTH = 56

export const isMobileUA = () => {
  if (typeof navigator === "undefined") return false
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
}

export const SidebarContent = (props: {
  mobile?: boolean
  opened: Accessor<boolean>
  aimMove: (event: MouseEvent) => void
  projects: Accessor<LocalProject[]>
  renderProject: (project: LocalProject) => JSX.Element
  handleDragStart: (event: unknown) => void
  handleDragEnd: () => void
  handleDragOver: (event: DragEvent) => void
  openProjectLabel: JSX.Element
  openProjectKeybind: Accessor<string | undefined>
  onOpenProject: () => void
  renderProjectOverlay: () => JSX.Element
  settingsLabel: Accessor<string>
  settingsKeybind: Accessor<string | undefined>
  onOpenSettings: () => void
  onOpenMcp: () => void
  onOpenSkills: () => void
  onOpenTasks: () => void
  onOpenVulns: () => void
  onOpenProxy: () => void
  onOpenHackbrowser: () => void
  onNewChat: () => void
  navigateToProject?: (worktree: string) => void
  /** Stored user preference: "system" | "light" | "dark". */
  colorScheme?: Accessor<"system" | "light" | "dark">
  /** Effective resolved mode after collapsing "system": "light" | "dark". */
  colorMode?: Accessor<"light" | "dark">
  /** Cycles through system → light → dark → system. */
  onCycleColorScheme?: () => void
  colorSchemeLabel?: Accessor<string>
  /** Cycles through available themes. */
  onCycleTheme?: () => void
  /** Current theme display name. */
  themeName?: Accessor<string>
}): JSX.Element => {
  const navigate = useNavigate()
  const location = useLocation()
  const isHome = createMemo(() => location.pathname === "/")
  const isDashboard = createMemo(() => location.pathname === "/dashboard")
  const isSettings = createMemo(() => location.pathname === "/settings")
  const isMcp = createMemo(() => location.pathname === "/mcp")
  const isSkills = createMemo(() => location.pathname === "/skills")
  const isTasks = createMemo(() => location.pathname === "/tasks")
  const isVulns = createMemo(() => location.pathname === "/vulnerabilities")
  const isProxy = createMemo(() => location.pathname === "/proxy")
  const isHackbrowser = createMemo(() => location.pathname === "/hackbrowser")

  const profile = useProfile()
  const globalSync = useGlobalSync()
  const collapsed = createMemo(() => !props.mobile && sidebarCollapsed())
  const filteredProjects = createMemo(() => {
    const q = sidebarChatSearch().trim().toLowerCase()
    const list = props.projects()
    if (!q) return list

    return list.filter((p) => {
      if ((p.name ?? "").toLowerCase().includes(q)) return true
      if (p.worktree.toLowerCase().includes(q)) return true

      const dirs = [p.worktree, ...(p.sandboxes ?? [])]
        for (const dir of dirs) {
          const [store] = globalSync.child(dir, { bootstrap: false })
          for (const session of store.session ?? []) {
            if (session.title?.toLowerCase().includes(q)) return true

            const messages = store.message[session.id]
            if (!messages) continue

            for (const message of messages) {
              if (message.role === "user" && message.summary) {
                if (message.summary.title?.toLowerCase().includes(q)) return true
                if (message.summary.body?.toLowerCase().includes(q)) return true
              }

              const parts = store.part[message.id]
              if (!parts) continue

              for (const part of parts) {
                if (!part) continue
                if (partText(part).toLowerCase().includes(q)) return true
              }
            }
          }
        }

      return false
    })
  })

  return (
    <div class="flex h-full w-full overflow-hidden">
      {/* ── Wide nav sidebar ── */}
      <div
        classList={{
          "shrink-0 bg-background-base flex flex-col overflow-hidden transition-[width] duration-200": true,
          "w-[56px]": collapsed(),
          "w-[200px]": !collapsed(),
        }}
        onMouseMove={props.aimMove}
      >
        {/* Brand header — hexagonal hive logo with brand glow */}
        <button
          type="button"
          classList={{
            "group mt-3.5 mb-5 flex items-center rounded-lg transition-colors hover:bg-surface-base-hover cursor-pointer": true,
            "mx-2 justify-center px-1 py-1": collapsed(),
            "mx-3 gap-3.5 px-1.5 py-1": !collapsed(),
          }}
          onClick={() => navigate("/")}
          title="返回首页"
        >
          <div class="relative flex size-[36px] items-center justify-center shrink-0">
            {/* Soft brand glow halo behind the hex */}
            <div
              aria-hidden
              class="pointer-events-none absolute -inset-1 rounded-full opacity-80 blur-lg transition-opacity group-hover:opacity-100"
              style={{
                background: "radial-gradient(circle, rgba(188, 232, 0, 0.55) 0%, transparent 70%)",
              }}
            />
            {/* Hexagon — solid lime-green with subtle 3D shading */}
            <svg
              viewBox="0 0 36 36"
              class="absolute inset-0 size-full drop-shadow-[0_2px_6px_rgba(188,232,0,0.45)]"
              xmlns="http://www.w3.org/2000/svg"
              aria-hidden
            >
              <defs>
                <linearGradient id="sidebar-hex-bg" x1="50%" y1="0%" x2="50%" y2="100%">
                  <stop offset="0%" stop-color="#d4f53d" />
                  <stop offset="55%" stop-color="#a8d600" />
                  <stop offset="100%" stop-color="#7ea000" />
                </linearGradient>
                <linearGradient id="sidebar-hex-stroke" x1="0%" y1="0%" x2="0%" y2="100%">
                  <stop offset="0%" stop-color="#3a4a00" stop-opacity="0.6" />
                  <stop offset="100%" stop-color="#1a2200" stop-opacity="0.8" />
                </linearGradient>
                <radialGradient id="sidebar-hex-highlight" cx="35%" cy="25%" r="55%">
                  <stop offset="0%" stop-color="#ffffff" stop-opacity="0.55" />
                  <stop offset="60%" stop-color="#ffffff" stop-opacity="0" />
                </radialGradient>
              </defs>
              {/* Main hex body */}
              <path
                d="M18 3 L31 10.5 L31 25.5 L18 33 L5 25.5 L5 10.5 Z"
                fill="url(#sidebar-hex-bg)"
                stroke="url(#sidebar-hex-stroke)"
                stroke-width="0.9"
                stroke-linejoin="round"
              />
              {/* Inner top-left highlight for 3D look */}
              <path
                d="M18 3 L31 10.5 L31 25.5 L18 33 L5 25.5 L5 10.5 Z"
                fill="url(#sidebar-hex-highlight)"
              />
              {/* Crisp top edge highlight */}
              <path
                d="M6.2 11 L18 4.2 L29.8 11"
                fill="none"
                stroke="#ffffff"
                stroke-opacity="0.45"
                stroke-width="0.7"
                stroke-linecap="round"
              />
              {/* Inner 'H_' glyph scaled to fit this 36x36 hex */}
              <g fill="#ffffff" stroke="#ffffff" stroke-linecap="round" transform="translate(18, 18) scale(0.38) translate(-32, -32)">
                <path d="M23 22v20" stroke-width="6" fill="none" opacity="0.85" />
                <path d="M41 22v20" stroke-width="6" fill="none" opacity="0.85" />
                <path d="M23 32h18" stroke-width="6" fill="none" opacity="0.85" />
                <circle cx="46" cy="19" r="4.5" opacity="0.85" stroke="none" />
              </g>
            </svg>
          </div>
          <Show when={!collapsed()}>
            <div class="flex flex-col items-center leading-tight mt-0.5">
              <span class="text-[15px] font-medium text-text-strong tracking-wide self-start mb-1">HiveHack</span>
            </div>
          </Show>
        </button>

        {/* Navigation menu */}
        <nav classList={{
          "flex flex-col gap-0.5 mb-2": true,
          "px-2": collapsed(),
          "px-3": !collapsed(),
        }}>
          <button type="button" title="首页" classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isHome(), [NAV_IDLE]: !isHome(), "justify-center px-2": collapsed() }} onClick={() => navigate("/")}>
            <Icon name="window-cursor" size="small" />
            <Show when={!collapsed()}><span>首页</span></Show>
          </button>
          <button type="button" title="大屏" classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isDashboard(), [NAV_IDLE]: !isDashboard(), "justify-center px-2": collapsed() }} onClick={() => navigate("/dashboard")}>
            <Icon name="dashboard-screen" size="small" />
            <Show when={!collapsed()}><span>大屏</span></Show>
          </button>
          <Show when={!isMobileUA()}>
            <button
              type="button"
              title="MCP 服务"
              classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isMcp(), [NAV_IDLE]: !isMcp(), "justify-center px-2": collapsed() }}
              onClick={props.onOpenMcp}
            >
              <Icon name="server" size="small" />
              <Show when={!collapsed()}><span>MCP 服务</span></Show>
            </button>
            <button
              type="button"
              title="技能库"
              classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isSkills(), [NAV_IDLE]: !isSkills(), "justify-center px-2": collapsed() }}
              onClick={props.onOpenSkills}
            >
              <Icon name="checklist" size="small" />
              <Show when={!collapsed()}><span>技能库</span></Show>
            </button>
          </Show>
          <button
            type="button"
            title="任务"
            classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isTasks(), [NAV_IDLE]: !isTasks(), "justify-center px-2": collapsed() }}
            onClick={props.onOpenTasks}
          >
            <Icon name="task" size="small" />
            <Show when={!collapsed()}><span>任务</span></Show>
          </button>
          <button
            type="button"
            title="漏洞"
            classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isVulns(), [NAV_IDLE]: !isVulns(), "justify-center px-2": collapsed() }}
            onClick={props.onOpenVulns}
          >
            <Icon name="shield-alert" size="small" />
            <Show when={!collapsed()}><span>漏洞</span></Show>
          </button>
          <Show when={!isMobileUA()}>
            <button
              type="button"
              title="代理"
              classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isProxy(), [NAV_IDLE]: !isProxy(), "justify-center px-2": collapsed() }}
              onClick={props.onOpenProxy}
            >
              <Icon name="link" size="small" />
              <Show when={!collapsed()}><span>代理</span></Show>
            </button>
            <button
              type="button"
              title="浏览器爬虫"
              classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isHackbrowser(), [NAV_IDLE]: !isHackbrowser(), "justify-center px-2": collapsed() }}
              onClick={props.onOpenHackbrowser}
            >
              <Icon name="brain" size="small" />
              <Show when={!collapsed()}><span class="tracking-wider">浏览器爬虫</span></Show>
            </button>
          </Show>
          <button
            type="button"
            title={props.settingsLabel()}
            classList={{ [NAV_BTN]: true, [NAV_ACTIVE]: isSettings(), [NAV_IDLE]: !isSettings(), "justify-center px-2": collapsed() }}
            onClick={props.onOpenSettings}
          >
            <Icon name="settings-gear" size="small" />
            <Show when={!collapsed()}><span>{props.settingsLabel()}</span></Show>
          </button>
        </nav>

        {/* Divider */}
        <div classList={{ "h-px bg-border-weak-base": true, "mx-2": collapsed(), "mx-3": !collapsed() }} />

        {/* New chat row */}
        <div classList={{ "pt-2.5 pb-1.5": true, "px-2": collapsed(), "px-3": !collapsed() }}>
          <button
            type="button"
            classList={{
              "flex w-full items-center rounded-md border border-border-base bg-surface-base text-[12.5px] font-medium text-text-strong transition-colors hover:bg-surface-base-hover cursor-pointer": true,
              "justify-center py-1.5": collapsed(),
              "justify-center gap-1.5 px-2.5 py-1.5": !collapsed(),
            }}
            onClick={props.onNewChat}
            title="新项目"
          >
            <Icon name="plus-small" size="small" />
            <Show when={!collapsed()}><span class="truncate">新项目</span></Show>
          </button>
        </div>

        {/* Search input */}
        <Show when={!collapsed()}>
          <div class="px-3 pb-1">
            <div class="relative h-7">
              <div class="absolute left-2 top-1/2 -translate-y-1/2 pointer-events-none flex items-center text-text-weaker">
                <Icon name="magnifying-glass" size="small" />
              </div>
              <input
                type="text"
                value={sidebarChatSearch()}
                onInput={(e) => setSidebarChatSearch(e.currentTarget.value)}
                placeholder="搜索对话…"
                class="absolute inset-0 w-full pl-7 pr-2 text-[12px] bg-surface-inset-base border border-transparent rounded-md outline-none focus:border-border-base placeholder:text-text-weaker"
              />
            </div>
          </div>
        </Show>

        {/* Sub-header (only when filtering) */}
        <Show when={sidebarChatSearch().trim() && filteredProjects().length !== props.projects().length}>
          <div class="flex items-center justify-between px-4 pt-1 pb-0.5">
            <span class="text-[10px] font-medium uppercase tracking-wider text-text-weaker">搜索结果</span>
            <span class="text-[10px] text-text-weaker">
              {filteredProjects().length}/{props.projects().length}
            </span>
          </div>
        </Show>

        {/* Project list */}
        <div classList={{ "flex-1 min-h-0 w-full": true, "hidden": collapsed() }}>
          <Show
            when={!isMobileUA()}
            fallback={
              <div class="h-full w-full flex flex-col gap-0.5 px-3 py-1 overflow-y-auto no-scrollbar a31-scrollbar">
                <For each={filteredProjects()}>{(project) => props.renderProject(project)}</For>
                <Show when={props.projects().length === 0}>
                  <button
                    type="button"
                    class="flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border-weak-base px-3 py-4 text-[12px] text-text-weaker transition-colors hover:border-border-base hover:text-text-weak cursor-pointer"
                    onClick={props.onNewChat}
                    title="新项目"
                  >
                    <Icon name="plus-small" size="small" />
                    <span>暂无项目 · 点击创建</span>
                  </button>
                </Show>
                <Show when={sidebarChatSearch().trim() && props.projects().length > 0 && filteredProjects().length === 0}>
                  <div class="px-3 py-3 text-center text-[12px] text-text-weaker">未匹配到对话</div>
                </Show>
              </div>
            }
          >
            <DragDropProvider
              onDragStart={props.handleDragStart}
              onDragEnd={props.handleDragEnd}
              onDragOver={props.handleDragOver}
              collisionDetector={closestCenter}
            >
              <DragDropSensors />
              <ConstrainDragXAxis />
              <div class="h-full w-full flex flex-col gap-0.5 px-3 py-1 overflow-y-auto no-scrollbar a31-scrollbar">
                <SortableProvider ids={filteredProjects().map((p) => p.worktree)}>
                  <For each={filteredProjects()}>{(project) => props.renderProject(project)}</For>
                </SortableProvider>
                <Show when={props.projects().length === 0}>
                  <button
                    type="button"
                    class="flex w-full flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-border-weak-base px-3 py-4 text-[12px] text-text-weaker transition-colors hover:border-border-base hover:text-text-weak cursor-pointer"
                    onClick={props.onNewChat}
                    title="新项目"
                  >
                    <Icon name="plus-small" size="small" />
                    <span>暂无项目 · 点击创建</span>
                  </button>
                </Show>
                <Show when={sidebarChatSearch().trim() && props.projects().length > 0 && filteredProjects().length === 0}>
                  <div class="px-3 py-3 text-center text-[12px] text-text-weaker">未匹配到对话</div>
                </Show>
              </div>
              <DragOverlay>{props.renderProjectOverlay()}</DragOverlay>
            </DragDropProvider>
          </Show>
        </div>

        {/* Collapsed: icon-only project list */}
        <Show when={collapsed()}>
          <div class="flex-1 min-h-0 w-full overflow-y-auto no-scrollbar py-1 px-2 flex flex-col gap-0.5">
            <For each={filteredProjects()}>
              {(p) => {
                const name = () => {
                  if (p.name) return p.name
                  const parts = p.worktree.replace(/[\\/]+$/, "").split(/[\\/]/)
                  return parts[parts.length - 1] || "?"
                }
                return (
                  <button
                    type="button"
                    class="flex w-full items-center justify-center py-1.5 rounded-lg hover:bg-surface-base-hover transition-colors cursor-pointer"
                    title={name()}
                    onClick={() => props.navigateToProject?.(p.worktree)}
                  >
                    <div
                      class="flex size-5 shrink-0 items-center justify-center rounded-md text-[10px] font-bold overflow-hidden"
                      style={{
                        background: getAvatarColors(p.icon?.color).background,
                        color: getAvatarColors(p.icon?.color).foreground,
                      }}
                    >
                      {name().slice(0, 1).toUpperCase()}
                    </div>
                  </button>
                )
              }}
            </For>
            <Show when={props.projects().length === 0}>
              <button
                type="button"
                class="flex w-full items-center justify-center py-1.5 rounded-lg hover:bg-surface-base-hover transition-colors cursor-pointer"
                onClick={props.onNewChat}
                title="新项目"
              >
                <Icon name="plus-small" size="small" class="text-text-weaker" />
              </button>
            </Show>
          </div>
        </Show>

        {/* Bottom actions */}
        <div classList={{
          "shrink-0 pt-2 pb-3 flex flex-col gap-1.5 border-t border-border-weak-base": true,
          "px-2": collapsed(),
          "px-3": !collapsed(),
        }}>
          {/* Theme cycle button — system → light → dark → system, with the
              review toggle (mounted by SessionHeader) inline on the right. */}
          <div class="flex items-center gap-1.5">
          <Show when={props.onCycleColorScheme}>
            <button
              type="button"
              classList={{
                "group flex flex-1 min-w-0 items-center rounded-md border border-border-weak-base bg-surface-raised-base/60 text-[12px] text-text-weak transition-colors hover:bg-surface-base-hover hover:text-text-base hover:border-border-base cursor-pointer": true,
                "justify-center py-1.5": collapsed(),
                "justify-between gap-2 px-2.5 py-1.5": !collapsed(),
              }}
              onClick={() => props.onCycleColorScheme?.()}
              title={`主题：${props.colorSchemeLabel?.() ?? props.colorScheme?.() ?? ""} · 点击切换`}
            >
              <span class="flex items-center gap-2 min-w-0">
                <span class="flex size-4 items-center justify-center text-text-weak group-hover:text-text-base transition-colors">
                  <Show when={props.colorScheme?.() === "system"}>
                    {/* Half-sun/half-moon = follow system */}
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" class="size-4">
                      <circle cx="8" cy="8" r="5" />
                      <path d="M8 3 A5 5 0 0 1 8 13 Z" fill="currentColor" stroke="none" />
                    </svg>
                  </Show>
                  <Show when={props.colorScheme?.() === "light"}>
                    {/* Sun */}
                    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" class="size-4">
                      <circle cx="8" cy="8" r="3" />
                      <path d="M8 1.5v1.4M8 13.1v1.4M14.5 8h-1.4M2.9 8H1.5M12.6 3.4l-1 1M4.4 11.6l-1 1M12.6 12.6l-1-1M4.4 4.4l-1-1" />
                    </svg>
                  </Show>
                  <Show when={props.colorScheme?.() === "dark"}>
                    {/* Moon */}
                    <svg viewBox="0 0 16 16" fill="currentColor" class="size-4">
                      <path d="M6.5 1.5a6.5 6.5 0 1 0 8 8 5.5 5.5 0 0 1-8-8z" />
                    </svg>
                  </Show>
                </span>
                <Show when={!collapsed()}><span class="truncate">主题</span></Show>
              </span>
              <Show when={!collapsed()}>
                <span class="text-[11px] text-text-weaker shrink-0">
                  {props.colorSchemeLabel?.() ?? props.colorScheme?.() ?? ""}
                </span>
              </Show>
            </button>
          </Show>
          <Show when={!props.mobile}>
            <div
              id="hivehack-titlebar-right"
              class="shrink-0 flex items-center [&:empty]:hidden"
            />
          </Show>
          </div>
          {/* Theme (palette) cycle button */}
          <Show when={props.onCycleTheme}>
            <button
              type="button"
              classList={{
                "group flex items-center rounded-md border border-border-weak-base bg-surface-raised-base/60 text-[12px] text-text-weak transition-colors hover:bg-surface-base-hover hover:text-text-base hover:border-border-base cursor-pointer": true,
                "justify-center py-1.5": collapsed(),
                "justify-between gap-2 px-2.5 py-1.5": !collapsed(),
              }}
              onClick={() => props.onCycleTheme?.()}
              title={`配色：${props.themeName?.() ?? ""} · 点击切换`}
            >
              <span class="flex items-center gap-2 min-w-0">
                <span class="flex size-4 items-center justify-center text-text-weak group-hover:text-text-base transition-colors">
                  {/* Palette icon */}
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" class="size-4">
                    <circle cx="8" cy="8" r="6.5" />
                    <circle cx="6" cy="6" r="1" fill="currentColor" stroke="none" />
                    <circle cx="10" cy="6" r="1" fill="currentColor" stroke="none" />
                    <circle cx="5.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
                    <circle cx="10.5" cy="9.5" r="1" fill="currentColor" stroke="none" />
                  </svg>
                </span>
                <Show when={!collapsed()}><span class="truncate">配色</span></Show>
              </span>
              <Show when={!collapsed()}>
                <span class="text-[11px] text-text-weaker shrink-0 max-w-[80px] truncate">
                  {props.themeName?.() ?? ""}
                </span>
              </Show>
            </button>
          </Show>
          {/* Operator profile card — click to jump to home; collapse toggle on right */}
          <div
            classList={{
              "group flex items-center rounded-lg border border-border-weak-base bg-surface-raised-base transition-colors hover:bg-surface-base-hover hover:border-border-base": true,
              "justify-center p-1": collapsed(),
              "gap-1 pl-2 pr-1 py-1.5": !collapsed(),
            }}
          >
            <button
              type="button"
              class="flex flex-1 min-w-0 items-center gap-2.5 cursor-pointer"
              onClick={() => navigate("/")}
              title="操作员资料 · 在首页修改名称"
            >
              <div
                class="flex size-7 shrink-0 items-center justify-center rounded-full text-[11px] font-bold text-text-strong shadow-inner"
                style={{
                  background:
                    "linear-gradient(135deg, color-mix(in srgb, var(--surface-brand-base) 70%, transparent) 0%, color-mix(in srgb, var(--surface-brand-base) 25%, transparent) 100%)",
                }}
              >
                {profile.operator().slice(0, 1).toUpperCase()}
              </div>
              <Show when={!collapsed()}>
                <div class="flex flex-1 min-w-0 flex-col text-left leading-tight">
                  <span class="truncate text-[12.5px] font-medium text-text-strong">
                    {profile.operator()}
                  </span>
                  <span class="text-[10px] text-text-weaker">渗透测试工程师</span>
                </div>
              </Show>
            </button>
            <Show when={!props.mobile}>
              <button
                type="button"
                class="shrink-0 flex size-6 items-center justify-center rounded-md text-text-weaker transition-colors hover:bg-surface-base-hover hover:text-text-base cursor-pointer"
                onClick={(e) => {
                  e.stopPropagation()
                  toggleSidebarCollapsed()
                }}
                title={collapsed() ? "展开菜单栏" : "收起菜单栏"}
                aria-label={collapsed() ? "展开菜单栏" : "收起菜单栏"}
              >
                <span classList={{ "inline-flex transition-transform duration-200": true, "rotate-180": !collapsed() }}>
                  <Icon name="chevron-right" size="small" />
                </span>
              </button>
            </Show>
          </div>
        </div>
      </div>

      {/* ── Expanded panel (sessions) — disabled ── */}
    </div>
  )
}
