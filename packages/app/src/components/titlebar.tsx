import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js"
import { createStore } from "solid-js/store"
import { useLocation, useNavigate } from "@solidjs/router"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { useTheme } from "@hivehack-io/ui/theme"

import { useLayout } from "@/context/layout"
import { usePlatform } from "@/context/platform"
import { useCommand } from "@/context/command"
import { useLanguage } from "@/context/language"
import { applyPath, backPath, forwardPath } from "./titlebar-history"

type TauriDesktopWindow = {
  startDragging?: () => Promise<void>
  toggleMaximize?: () => Promise<void>
}

type TauriThemeWindow = {
  setTheme?: (theme?: "light" | "dark" | null) => Promise<void>
}

type TauriApi = {
  window?: {
    getCurrentWindow?: () => TauriDesktopWindow
  }
  webviewWindow?: {
    getCurrentWebviewWindow?: () => TauriThemeWindow
  }
}

const tauriApi = () => (window as unknown as { __TAURI__?: TauriApi }).__TAURI__
const currentDesktopWindow = () => tauriApi()?.window?.getCurrentWindow?.()
const currentThemeWindow = () => tauriApi()?.webviewWindow?.getCurrentWebviewWindow?.()

function chipColor(v: number) {
  if (v >= 80) return "#ef4444"
  if (v >= 50) return "#f59e0b"
  return "#22c55e"
}

function MetricChip(props: { label: string; value: number }) {
  const c = () => chipColor(props.value)
  return (
    <div
      class="flex items-center gap-1.5 px-2 py-[3px] rounded-md text-[10px] font-medium tabular-nums"
      style={{
        background: "rgba(255,255,255,0.04)",
        border: "1px solid rgba(255,255,255,0.06)",
        color: "#d1d5db",
      }}
      title={`${props.label} ${props.value.toFixed(1)}%`}
    >
      <span
        class="inline-block w-1.5 h-1.5 rounded-full shrink-0"
        style={{ background: c(), "box-shadow": `0 0 6px ${c()}` }}
      />
      <span style={{ color: "#9ca3af" }}>{props.label}</span>
      <span style={{ color: c(), "min-width": "32px", "text-align": "right" }}>
        {props.value.toFixed(1)}%
      </span>
      <span
        class="inline-block h-[3px] w-8 rounded-full overflow-hidden shrink-0"
        style={{ background: "rgba(255,255,255,0.08)" }}
      >
        <span
          class="block h-full rounded-full transition-[width] duration-500"
          style={{ width: `${Math.min(100, Math.max(0, props.value))}%`, background: c() }}
        />
      </span>
    </div>
  )
}

export function Titlebar() {
  const layout = useLayout()
  const platform = usePlatform()
  const command = useCommand()
  const language = useLanguage()
  const theme = useTheme()
  const navigate = useNavigate()
  const location = useLocation()

  const mac = createMemo(() => platform.platform === "desktop" && platform.os === "macos")
  const windows = createMemo(() => platform.platform === "desktop" && platform.os === "windows")
  const zoom = () => platform.webviewZoom?.() ?? 1
  const minHeight = () => (mac() ? `${40 / zoom()}px` : undefined)

  const [history, setHistory] = createStore({
    stack: [] as string[],
    index: 0,
    action: undefined as "back" | "forward" | undefined,
  })

  const path = () => `${location.pathname}${location.search}${location.hash}`

  createEffect(() => {
    const current = path()

    untrack(() => {
      const next = applyPath(history, current)
      if (next === history) return
      setHistory(next)
    })
  })

  const back = () => {
    const next = backPath(history)
    if (!next) return
    setHistory(next.state)
    navigate(next.to)
  }

  const forward = () => {
    const next = forwardPath(history)
    if (!next) return
    setHistory(next.state)
    navigate(next.to)
  }

  command.register(() => [
    {
      id: "common.goBack",
      title: language.t("common.goBack"),
      category: language.t("command.category.view"),
      keybind: "mod+[",
      onSelect: back,
    },
    {
      id: "common.goForward",
      title: language.t("common.goForward"),
      category: language.t("command.category.view"),
      keybind: "mod+]",
      onSelect: forward,
    },
  ])

  const getWin = () => {
    if (platform.platform !== "desktop") return
    return currentDesktopWindow()
  }

  createEffect(() => {
    if (platform.platform !== "desktop") return

    const scheme = theme.colorScheme()
    const value = scheme === "system" ? null : scheme

    const win = currentThemeWindow()
    if (!win?.setTheme) return

    void win.setTheme(value).catch(() => undefined)
  })

  const interactive = (target: EventTarget | null) => {
    if (!(target instanceof Element)) return false

    const selector =
      "button, a, input, textarea, select, option, [role='button'], [role='menuitem'], [contenteditable='true'], [contenteditable='']"

    return !!target.closest(selector)
  }

  const drag = (e: MouseEvent) => {
    if (platform.platform !== "desktop") return
    if (e.buttons !== 1) return
    if (interactive(e.target)) return

    const win = getWin()
    if (!win?.startDragging) return

    e.preventDefault()
    void win.startDragging().catch(() => undefined)
  }

  const maximize = (e: MouseEvent) => {
    if (platform.platform !== "desktop") return
    if (interactive(e.target)) return
    if (e.target instanceof Element && e.target.closest("[data-tauri-decorum-tb]")) return

    const win = getWin()
    if (!win?.toggleMaximize) return

    e.preventDefault()
    void win.toggleMaximize().catch(() => undefined)
  }

  // Web 桌面端 (xl breakpoint+) 不再展示顶部栏 - 内容已迁移到侧边栏
  // 仅保留：desktop 拖动条/窗口装饰、mobile 菜单按钮
  // Electron 也算桌面 (platform.platform 可能是 "web"，但 window.hivehackDesktop 存在)
  const isElectron = typeof window !== "undefined" && !!(window as unknown as { hivehackDesktop?: unknown }).hivehackDesktop
  const showOnDesktop = createMemo(() => platform.platform === "desktop" || isElectron)
  const showOnMobile = true // 移动端始终需要 menu toggle

  const desktop = isElectron
    ? (window as unknown as { hivehackDesktop: { onSysMetrics?: (cb: (m: { cpu: number; mem: number }) => void) => () => void; setOverlayTheme?: (dark: boolean) => Promise<void> } }).hivehackDesktop
    : undefined

  const [metrics, setMetrics] = createSignal<{ cpu: number; mem: number } | null>(null)
  createEffect(() => {
    if (!desktop?.onSysMetrics) return
    const unsub = desktop.onSysMetrics((m) => setMetrics(m))
    onCleanup(unsub)
  })

  createEffect(() => {
    if (!desktop?.setOverlayTheme) return
    const dark = theme.mode() === "dark"
    void desktop.setOverlayTheme(dark)
  })

  const metricColor = (v: number) =>
    v >= 80 ? "#ef4444" : v >= 50 ? "#f97316" : "#22c55e"

  return (
    <header
      classList={{
        "shrink-0 relative flex items-center": true,
        "bg-background-base border-b border-border-weak-base/40 h-10": !showOnDesktop(),
        "xl:hidden": !showOnDesktop(),
        "h-[32px] border-b-0 bg-black": showOnDesktop(),
      }}
      style={{
        "min-height": minHeight(),
        "-webkit-app-region": showOnDesktop() ? "drag" : undefined,
      }}
      onMouseDown={drag}
      onDblClick={maximize}
    >
      {/* mac 红绿灯占位 */}
      <Show when={mac()}>
        <div class="h-full shrink-0" style={{ width: `${72 / zoom()}px` }} />
      </Show>

      {/* mobile/tablet 菜单按钮 (xl 以下显示) */}
      <Show when={showOnMobile}>
        <div class="xl:hidden flex items-center pl-1">
          <IconButton
            icon="menu"
            variant="ghost"
            class="size-8 rounded-md"
            onClick={layout.mobileSidebar.toggle}
            aria-label={language.t("sidebar.menu.toggle")}
          />
        </div>
      </Show>

      {/* 中间品牌区 (绝对居中) */}
      <Show when={showOnDesktop()}>
        <div class="absolute left-1/2 top-0 bottom-0 -translate-x-1/2 flex items-center gap-2 select-none pointer-events-none">
          <svg width="18" height="18" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg">
            <path d="M 57.11 46.50 L 32.00 61.00 L 6.89 46.50 L 6.89 17.50 L 32.00 3.00 L 57.11 17.50 Z M 51.92 43.50 L 32.00 55.00 L 12.08 43.50 L 12.08 20.50 L 32.00 9.00 L 51.92 20.50 Z" fill="#a3e635" fill-rule="evenodd" />
            <path d="M 36.80 15.40 L 24.80 31.80 L 30.40 31.80 L 26.40 45.80 L 39.60 29.00 L 33.60 29.00 Z" fill="#a3e635" />
          </svg>
          <span
            class="text-[12px] font-semibold tracking-wide"
            style={{ color: theme.mode() === "dark" ? "#e5e7eb" : "var(--text-strong)" }}
          >
            HiveHack
          </span>
        </div>
      </Show>

      {/* 占位让右侧指标推到末尾 */}
      <div class="flex-1 min-w-0 h-full" />

      {/* 右侧 CPU / 内存 实时指标 */}
      <Show when={showOnDesktop() && metrics()}>
        {(m) => (
          <div
            class="flex items-center gap-1.5 pr-3 pointer-events-none"
            style={{ "margin-right": isElectron ? "140px" : undefined }}
          >
            <MetricChip label="CPU" value={m().cpu} />
            <MetricChip label="内存" value={m().mem} />
          </div>
        )}
      </Show>

      {/* Windows 窗口装饰按钮 (Tauri) */}
      <Show when={windows()}>
        <div data-tauri-decorum-tb class="flex flex-row shrink-0" />
      </Show>
    </header>
  )
}
