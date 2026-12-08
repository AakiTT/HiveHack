import { For, onCleanup, onMount, Show, type JSX } from "solid-js"
import { Button } from "@hivehack-io/ui/button"
import { Icon } from "@hivehack-io/ui/icon"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { DropdownMenu } from "@hivehack-io/ui/dropdown-menu"
import { InlineInput } from "@hivehack-io/ui/inline-input"
import { Tooltip } from "@hivehack-io/ui/tooltip"
import { SessionTurn } from "@hivehack-io/ui/session-turn"
import type { UserMessage } from "@hivehack-io/sdk/v2"
import { shouldMarkBoundaryGesture, normalizeWheelDelta } from "@/pages/session/message-gesture"

const boundaryTarget = (root: HTMLElement, target: EventTarget | null) => {
  const current = target instanceof Element ? target : undefined
  const nested = current?.closest("[data-scrollable]")
  if (!nested || nested === root) return root
  if (!(nested instanceof HTMLElement)) return root
  return nested
}

const markBoundaryGesture = (input: {
  root: HTMLDivElement
  target: EventTarget | null
  delta: number
  onMarkScrollGesture: (target?: EventTarget | null) => void
}) => {
  const target = boundaryTarget(input.root, input.target)
  if (target === input.root) {
    input.onMarkScrollGesture(input.root)
    return
  }
  if (
    shouldMarkBoundaryGesture({
      delta: input.delta,
      scrollTop: target.scrollTop,
      scrollHeight: target.scrollHeight,
      clientHeight: target.clientHeight,
    })
  ) {
    input.onMarkScrollGesture(input.root)
  }
}

export function MessageTimeline(props: {
  mobileChanges: boolean
  mobileFallback: JSX.Element
  scroll: { overflow: boolean; bottom: boolean }
  onResumeScroll: () => void
  setScrollRef: (el: HTMLDivElement | undefined) => void
  onScheduleScrollState: (el: HTMLDivElement) => void
  onAutoScrollHandleScroll: () => void
  onMarkScrollGesture: (target?: EventTarget | null) => void
  hasScrollGesture: () => boolean
  isDesktop: boolean
  onScrollSpyScroll: () => void
  onAutoScrollInteraction: (event: MouseEvent) => void
  onOpenFile?: (path: string) => void
  showHeader: boolean
  centered: boolean
  title?: string
  // Session goal (/goal) — shown under the title with edit/clear actions.
  goal?: string
  onEditGoal: () => void
  onRemoveGoal: () => void
  parentID?: string
  // Title of the parent (root) session when the current view is a child
  // sub-agent run. Used by the header to render a "子智能体" badge plus
  // a clickable breadcrumb back to the main conversation.
  parentTitle?: string
  openTitleEditor: () => void
  closeTitleEditor: () => void
  saveTitleEditor: () => void | Promise<void>
  titleRef: (el: HTMLInputElement) => void
  titleState: {
    draft: string
    editing: boolean
    saving: boolean
    menuOpen: boolean
    pendingRename: boolean
  }
  onTitleDraft: (value: string) => void
  onTitleMenuOpen: (open: boolean) => void
  onTitlePendingRename: (value: boolean) => void
  onNavigateParent: () => void
  sessionID: string
  onArchiveSession: (sessionID: string) => void
  onDeleteSession: (sessionID: string) => void
  t: (key: string, vars?: Record<string, string | number | boolean>) => string
  setContentRef: (el: HTMLDivElement) => void
  turnStart: number
  onRenderEarlier: () => void
  historyMore: boolean
  historyLoading: boolean
  onLoadEarlier: () => void
  renderedUserMessages: UserMessage[]
  anchor: (id: string) => string
  onRegisterMessage: (el: HTMLDivElement, id: string) => void
  onUnregisterMessage: (id: string) => void
  onFirstTurnMount?: () => void
  lastUserMessageID?: string
  expanded: Record<string, boolean>
  onToggleExpanded: (id: string) => void
  searchOpen: boolean
  searchQuery: string
  searchMatches: string[]
  searchIndex: number
  onSearchOpen: () => void
  onSearchClose: () => void
  onSearchQuery: (value: string) => void
  onSearchNavigate: (offset: number) => void
}) {
  let touchGesture: number | undefined

  return (
    <Show
      when={!props.mobileChanges}
      fallback={<div class="relative h-full overflow-hidden">{props.mobileFallback}</div>}
    >
      <div class="relative w-full h-full min-w-0">
        <div
          class="absolute left-1/2 -translate-x-1/2 bottom-[calc(var(--prompt-height,8rem)+32px)] z-[60] pointer-events-none transition-all duration-200 ease-out"
          classList={{
            "opacity-100 translate-y-0 scale-100": props.scroll.overflow && !props.scroll.bottom,
            "opacity-0 translate-y-2 scale-95 pointer-events-none": !props.scroll.overflow || props.scroll.bottom,
          }}
        >
          <button
            class="pointer-events-auto size-8 flex items-center justify-center rounded-full bg-background-base border border-border-base shadow-sm text-text-base hover:bg-background-stronger transition-colors"
            onClick={props.onResumeScroll}
          >
            <Icon name="arrow-down-to-line" />
          </button>
        </div>
        <div
          ref={props.setScrollRef}
          onWheel={(e) => {
            const root = e.currentTarget
            const delta = normalizeWheelDelta({
              deltaY: e.deltaY,
              deltaMode: e.deltaMode,
              rootHeight: root.clientHeight,
            })
            if (!delta) return
            markBoundaryGesture({ root, target: e.target, delta, onMarkScrollGesture: props.onMarkScrollGesture })
          }}
          onTouchStart={(e) => {
            touchGesture = e.touches[0]?.clientY
          }}
          onTouchMove={(e) => {
            const next = e.touches[0]?.clientY
            const prev = touchGesture
            touchGesture = next
            if (next === undefined || prev === undefined) return

            const delta = prev - next
            if (!delta) return

            const root = e.currentTarget
            markBoundaryGesture({ root, target: e.target, delta, onMarkScrollGesture: props.onMarkScrollGesture })
          }}
          onTouchEnd={() => {
            touchGesture = undefined
          }}
          onTouchCancel={() => {
            touchGesture = undefined
          }}
          onPointerDown={(e) => {
            if (e.target !== e.currentTarget) return
            props.onMarkScrollGesture(e.currentTarget)
          }}
          onScroll={(e) => {
            props.onScheduleScrollState(e.currentTarget)
            if (!props.hasScrollGesture()) return
            props.onAutoScrollHandleScroll()
            props.onMarkScrollGesture(e.currentTarget)
            if (props.isDesktop) props.onScrollSpyScroll()
          }}
          onClick={(e) => {
            const link = e.composedPath().find(
              (el): el is HTMLAnchorElement => el instanceof HTMLAnchorElement && el.classList.contains("internal-link"),
            )
            if (link) {
              const path = link.getAttribute("data-file-path")
              if (path) {
                e.preventDefault()
                e.stopPropagation()
                props.onOpenFile?.(path)
                return
              }
            }
            props.onAutoScrollInteraction(e)
          }}
          class="relative min-w-0 w-full h-full overflow-y-auto session-scroller"
          style={{ "--session-title-height": props.showHeader ? "40px" : "0px" }}
        >
          <Show when={props.showHeader}>
            <div
              classList={{
                "sticky top-0 z-30 bg-background-stronger": true,
                "w-full": true,
                "px-4 md:px-6": true,
                "md:max-w-200 md:mx-auto 2xl:max-w-[1000px]": props.centered,
              }}
            >
              <div class="h-10 w-full flex items-center justify-between gap-2">
                <Show
                  when={!props.searchOpen}
                  fallback={
                    <div class="flex items-center gap-2 min-w-0 flex-1">
                      <input
                        ref={(el) => {
                          if (el) requestAnimationFrame(() => el.focus())
                        }}
                        type="text"
                        value={props.searchQuery}
                        placeholder="搜索步骤内容..."
                        class="flex-1 min-w-0 h-7 px-2 text-sm bg-surface-base border border-surface-base rounded-md outline-none focus:border-border-interactive text-text-strong placeholder:text-text-weaker"
                        onInput={(e) => props.onSearchQuery(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") {
                            e.preventDefault()
                            props.onSearchNavigate(e.shiftKey ? -1 : 1)
                          }
                          if (e.key === "Escape") {
                            props.onSearchClose()
                          }
                        }}
                      />
                      <span class="shrink-0 text-xs text-text-weak tabular-nums">
                        {props.searchMatches.length > 0 && props.searchIndex >= 0
                          ? `${props.searchIndex + 1}/${props.searchMatches.length}`
                          : props.searchMatches.length > 0
                            ? `0/${props.searchMatches.length}`
                            : "0/0"}
                      </span>
                      <Tooltip value="上一个" placement="top">
                        <IconButton
                          icon="arrow-up"
                          variant="ghost"
                          size="small"
                          onClick={() => props.onSearchNavigate(-1)}
                          aria-label="上一个"
                        />
                      </Tooltip>
                      <Tooltip value="下一个" placement="top">
                        <IconButton
                          icon="chevron-down"
                          variant="ghost"
                          size="small"
                          onClick={() => props.onSearchNavigate(1)}
                          aria-label="下一个"
                        />
                      </Tooltip>
                      <Tooltip value="关闭" placement="top">
                        <IconButton
                          icon="close"
                          variant="ghost"
                          size="small"
                          onClick={props.onSearchClose}
                          aria-label="关闭"
                        />
                      </Tooltip>
                    </div>
                  }
                >
                  <div class="flex items-center gap-1 min-w-0 flex-1">
                    <Show when={props.parentID}>
                      <IconButton
                        tabIndex={-1}
                        icon="arrow-left"
                        variant="ghost"
                        onClick={props.onNavigateParent}
                        aria-label={props.t("common.goBack")}
                      />
                    </Show>
                    {/* Sub-agent badge + clickable breadcrumb to the parent
                        session. Shown only when the current session has a
                        parentID (i.e. it's a child run, e.g. a proxy-analyzer
                        or hackbrowser sub-agent spawned from a main chat). */}
                    <Show when={props.parentID}>
                      <span
                        class="shrink-0 inline-flex items-center gap-1 rounded-md border border-amber-500/40 bg-amber-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-amber-300"
                        title="本会话由主会话派生而来"
                      >
                        <Icon name="brain" size="small" class="size-3" />
                        子智能体
                      </span>
                      <Show when={props.parentTitle}>
                        <button
                          type="button"
                          onClick={props.onNavigateParent}
                          title={`返回主会话：${props.parentTitle}`}
                          class="shrink-0 max-w-[40%] truncate text-[12px] text-text-weak hover:text-text-interactive-base hover:underline cursor-pointer"
                        >
                          ← {props.parentTitle}
                        </button>
                        <span class="shrink-0 text-text-weaker text-[12px]">/</span>
                      </Show>
                    </Show>
                    <Show when={props.title || props.titleState.editing}>
                      <Show
                        when={props.titleState.editing}
                        fallback={
                          <h1 class="text-16-medium text-text-strong truncate min-w-0" onDblClick={props.openTitleEditor}>
                            {props.title}
                          </h1>
                        }
                      >
                        <InlineInput
                          ref={props.titleRef}
                          value={props.titleState.draft}
                          disabled={props.titleState.saving}
                          class="text-16-medium text-text-strong grow-1 min-w-0"
                          onInput={(event) => props.onTitleDraft(event.currentTarget.value)}
                          onKeyDown={(event) => {
                            event.stopPropagation()
                            if (event.key === "Enter") {
                              event.preventDefault()
                              void props.saveTitleEditor()
                              return
                            }
                            if (event.key === "Escape") {
                              event.preventDefault()
                              props.closeTitleEditor()
                            }
                          }}
                          onBlur={props.closeTitleEditor}
                        />
                      </Show>
                    </Show>
                  </div>
                </Show>
                <Show when={props.sessionID}>
                  {(id) => (
                    <div class="shrink-0 flex items-center gap-1">
                      <Show when={!props.searchOpen}>
                        <Tooltip value="搜索" placement="top">
                          <IconButton
                            icon="magnifying-glass"
                            variant="ghost"
                            size="small"
                            onClick={props.onSearchOpen}
                            aria-label="搜索"
                          />
                        </Tooltip>
                      </Show>
                      <DropdownMenu open={props.titleState.menuOpen} onOpenChange={props.onTitleMenuOpen}>
                        <Tooltip value={props.t("common.moreOptions")} placement="top">
                          <DropdownMenu.Trigger
                            as={IconButton}
                            icon="dot-grid"
                            variant="ghost"
                            class="size-6 rounded-md data-[expanded]:bg-surface-base-active"
                            aria-label={props.t("common.moreOptions")}
                          />
                        </Tooltip>
                        <DropdownMenu.Portal>
                          <DropdownMenu.Content
                            onCloseAutoFocus={(event) => {
                              if (!props.titleState.pendingRename) return
                              event.preventDefault()
                              props.onTitlePendingRename(false)
                              props.openTitleEditor()
                            }}
                          >
                            <DropdownMenu.Item
                              onSelect={() => {
                                props.onTitlePendingRename(true)
                                props.onTitleMenuOpen(false)
                              }}
                            >
                              <DropdownMenu.ItemLabel>{props.t("common.rename")}</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                            <DropdownMenu.Item onSelect={() => props.onArchiveSession(id())}>
                              <DropdownMenu.ItemLabel>{props.t("common.archive")}</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                            <DropdownMenu.Separator />
                            <DropdownMenu.Item onSelect={() => props.onDeleteSession(id())}>
                              <DropdownMenu.ItemLabel>{props.t("common.delete")}</DropdownMenu.ItemLabel>
                            </DropdownMenu.Item>
                          </DropdownMenu.Content>
                        </DropdownMenu.Portal>
                      </DropdownMenu>
                    </div>
                  )}
                </Show>
              </div>

              {/* Session goal (/goal): badge + content + edit/clear, shown
                  right under the session title while a goal is set. */}
              <Show when={props.goal}>
                <div data-component="session-goal" class="flex items-center gap-2 pb-2 w-full">
                  <span
                    class="shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-10-medium font-semibold text-white bg-icon-brand-base"
                    title={props.t("session.goal.badge")}
                  >
                    <Icon name="checklist" size="small" class="size-3" />
                    {props.t("session.goal.badge")}
                  </span>
                  <span class="flex-1 min-w-0 truncate text-12-regular text-text-weak" title={props.goal}>
                    {props.goal}
                  </span>
                  <Tooltip value={props.t("session.goal.edit")} placement="bottom">
                    <IconButton
                      icon="pencil-line"
                      variant="ghost"
                      size="small"
                      onClick={props.onEditGoal}
                      aria-label={props.t("session.goal.edit")}
                    />
                  </Tooltip>
                  <Tooltip value={props.t("session.goal.remove")} placement="bottom">
                    <IconButton
                      icon="close"
                      variant="ghost"
                      size="small"
                      onClick={props.onRemoveGoal}
                      aria-label={props.t("session.goal.remove")}
                    />
                  </Tooltip>
                </div>
              </Show>
            </div>
          </Show>

          <div
            ref={props.setContentRef}
            role="log"
            class="flex flex-col gap-12 items-start justify-start pb-[calc(var(--prompt-height,8rem)+64px)] md:pb-[calc(var(--prompt-height,10rem)+64px)] transition-[margin]"
            classList={{
              "w-full": true,
              "md:max-w-200 md:mx-auto 2xl:max-w-[1000px]": props.centered,
              "mt-0.5": props.centered,
              "mt-0": !props.centered,
            }}
          >
            <Show when={props.turnStart > 0}>
              <div class="w-full flex justify-center">
                <Button variant="ghost" size="large" class="text-12-medium opacity-50" onClick={props.onRenderEarlier}>
                  {props.t("session.messages.renderEarlier")}
                </Button>
              </div>
            </Show>
            <Show when={props.historyMore}>
              <div class="w-full flex justify-center">
                <Button
                  variant="ghost"
                  size="large"
                  class="text-12-medium opacity-50"
                  disabled={props.historyLoading}
                  onClick={props.onLoadEarlier}
                >
                  {props.historyLoading
                    ? props.t("session.messages.loadingEarlier")
                    : props.t("session.messages.loadEarlier")}
                </Button>
              </div>
            </Show>
            <For each={props.renderedUserMessages}>
              {(message) => {
                if (import.meta.env.DEV && props.onFirstTurnMount) {
                  onMount(() => props.onFirstTurnMount?.())
                }

                return (
                  <div
                    id={props.anchor(message.id)}
                    data-message-id={message.id}
                    ref={(el) => {
                      props.onRegisterMessage(el, message.id)
                      onCleanup(() => props.onUnregisterMessage(message.id))
                    }}
                    classList={{
                      "min-w-0 w-full max-w-full": true,
                      "md:max-w-200 2xl:max-w-[1000px]": props.centered,
                    }}
                  >
                    <SessionTurn
                      sessionID={props.sessionID}
                      messageID={message.id}
                      lastUserMessageID={props.lastUserMessageID}
                      stepsExpanded={props.expanded[message.id] ?? false}
                      onStepsExpandedToggle={() => props.onToggleExpanded(message.id)}
                      classes={{
                        root: "min-w-0 w-full relative",
                        content: "flex flex-col justify-between !overflow-visible",
                        container: "w-full px-4 md:px-6",
                      }}
                    />
                  </div>
                )
              }}
            </For>
          </div>
        </div>
      </div>
    </Show>
  )
}
