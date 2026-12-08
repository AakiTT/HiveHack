import { createEffect, createMemo, createSignal, For, Show, type Accessor, type JSX, type Component } from "solid-js"
import { createStore } from "solid-js/store"
import { A, useParams } from "@solidjs/router"
import { base64Encode } from "@hivehack-io/util/encode"
import { Button } from "@hivehack-io/ui/button"
import { ContextMenu } from "@hivehack-io/ui/context-menu"
import { HoverCard } from "@hivehack-io/ui/hover-card"
import { Icon } from "@hivehack-io/ui/icon"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Spinner } from "@hivehack-io/ui/spinner"
import { Tooltip } from "@hivehack-io/ui/tooltip"
import { createSortable } from "@thisbeyond/solid-dnd"
import { type LocalProject } from "@/context/layout"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { type Session } from "@hivehack-io/sdk/v2/client"
import { ProjectIcon, SessionItem, type SessionItemProps } from "./sidebar-items"
import { childMapByParent, displayName, sortedRootSessions, sortSessions } from "./helpers"
import { projectSelected, projectTileActive } from "./sidebar-project-helpers"
import { useSidebarChatSearch, partText } from "./sidebar-shell"
import { Persist, persisted, type PersistedWithReady } from "@/utils/persist"

// Singleton persisted store for session marks. `SortableProject` renders once
// per project; without a shared store each instance would create its own
// persisted record with the same global key and overwrite the others.
let markedStore: PersistedWithReady<Record<string, boolean>> | undefined
function useMarked() {
  if (!markedStore) {
    markedStore = persisted(
      Persist.global("sidebar.marked-sessions.v1"),
      createStore<Record<string, boolean>>({}),
    )
  }
  return markedStore
}

type InlineEditorComponent = Component<{
  id: string
  value: Accessor<string>
  onSave: (next: string) => void
  class?: string
  displayClass?: string
  editing?: boolean
  stopPropagation?: boolean
  openOnDblClick?: boolean
}>

export type ProjectSidebarContext = {
  currentDir: Accessor<string>
  sidebarOpened: Accessor<boolean>
  sidebarHovering: Accessor<boolean>
  hoverProject: Accessor<string | undefined>
  nav: Accessor<HTMLElement | undefined>
  onProjectMouseEnter: (worktree: string, event: MouseEvent) => void
  onProjectMouseLeave: (worktree: string) => void
  onProjectFocus: (worktree: string) => void
  navigateToProject: (directory: string) => void
  openSidebar: () => void
  closeProject: (directory: string) => void
  newChatInProject: (directory: string) => Promise<void>
  showEditProjectDialog: (project: LocalProject) => void
  toggleProjectWorkspaces: (project: LocalProject) => void
  workspacesEnabled: (project: LocalProject) => boolean
  workspaceIds: (project: LocalProject) => string[]
  workspaceLabel: (directory: string, branch?: string, projectId?: string) => string
  sessionProps: Omit<SessionItemProps, "session" | "slug" | "children" | "mobile" | "dense" | "popover">
  setHoverSession: (id: string | undefined) => void
  InlineEditor: InlineEditorComponent
  renameProject: (project: LocalProject, next: string) => void
  // Right-click handlers for session rows inside the inline tasks panel.
  // Rename uses window.prompt for a lightweight UX; delete shows a confirm
  // dialog before issuing the SDK call. Both are wired in layout.tsx.
  renameSession: (session: Session, next: string) => void | Promise<void>
  deleteSession: (session: Session) => void | Promise<void>
  // Per-project "show full session list inline" toggle. Independent from
  // the workspaces (sandbox) panel and the HoverCard preview — this drives
  // the new chevron button in the 200px sidebar that lets the user expand
  // any project to inspect every task it contains.
  isTasksExpanded: (worktree: string) => boolean
  toggleTasksExpanded: (worktree: string) => void
}

export const ProjectDragOverlay = (props: {
  projects: Accessor<LocalProject[]>
  activeProject: Accessor<string | undefined>
}): JSX.Element => {
  const project = createMemo(() => props.projects().find((p) => p.worktree === props.activeProject()))
  return (
    <Show when={project()}>
      {(p) => (
        <div class="bg-background-base rounded-xl p-1">
          <ProjectIcon project={p()} />
        </div>
      )}
    </Show>
  )
}

const ProjectTile = (props: {
  project: LocalProject
  mobile?: boolean
  nav: Accessor<HTMLElement | undefined>
  sidebarHovering: Accessor<boolean>
  selected: Accessor<boolean>
  active: Accessor<boolean>
  overlay: Accessor<boolean>
  onProjectMouseEnter: (worktree: string, event: MouseEvent) => void
  onProjectMouseLeave: (worktree: string) => void
  onProjectFocus: (worktree: string) => void
  navigateToProject: (directory: string) => void
  showEditProjectDialog: (project: LocalProject) => void
  toggleProjectWorkspaces: (project: LocalProject) => void
  workspacesEnabled: (project: LocalProject) => boolean
  closeProject: (directory: string) => void
  newChatInProject: (directory: string) => Promise<void>
  setMenu: (value: boolean) => void
  setOpen: (value: boolean) => void
  language: ReturnType<typeof useLanguage>
  InlineEditor: InlineEditorComponent
  renameProject: (project: LocalProject, next: string) => void
  runningCount: Accessor<number>
  totalSessions: Accessor<number>
  toggleTasksExpanded: (worktree: string) => void
}): JSX.Element => {
  const projectName = createMemo(() => displayName(props.project))
  const status = createMemo<"running" | "ended" | "empty">(() => {
    if (props.runningCount() > 0) return "running"
    if (props.totalSessions() > 0) return "ended"
    return "empty"
  })
  const statusLabel = createMemo(() => {
    if (status() === "running") return `运行中 · ${props.runningCount()} 个会话进行中`
    if (status() === "ended") return "已结束"
    return "暂无会话"
  })

  // Delay single-click switching so a double-click on the name (which opens the
  // inline rename editor) doesn't also trigger a project switch.
  let clickTimer: ReturnType<typeof setTimeout> | undefined
  const cancelPendingClick = () => {
    if (clickTimer === undefined) return
    clearTimeout(clickTimer)
    clickTimer = undefined
  }
  // Single-click on the project row toggles the inline tasks panel rather
  // than navigating into the project. Users explicitly requested this so
  // the menu acts as an expandable tree (image: clicking '123' should
  // expand its task list, not switch to it). Use a delay so a double-click
  // (rename) still wins.
  const handleRowClick = () => {
    cancelPendingClick()
    clickTimer = setTimeout(() => {
      clickTimer = undefined
      props.toggleTasksExpanded(props.project.worktree)
    }, 220)
  }

  return (
    <ContextMenu
      modal={!props.sidebarHovering()}
      onOpenChange={(value) => {
        props.setMenu(value)
        if (value) props.setOpen(false)
      }}
    >
      <ContextMenu.Trigger
        as="button"
        type="button"
        aria-label={projectName()}
        data-action="project-switch"
        data-project={base64Encode(props.project.worktree)}
        classList={{
          "transition-colors overflow-hidden cursor-pointer": true,
          "flex items-center w-full px-2 py-1.5 rounded-lg gap-2.5 text-[13px] border border-transparent": true,
          "bg-surface-brand-base/10 text-text-strong font-medium border-border-interactive-base/70 hover:bg-surface-brand-base/15":
            props.selected(),
          "text-text-base hover:bg-surface-base-hover": !props.selected(),
        }}
        onMouseEnter={(event: MouseEvent) => {
          if (!props.overlay()) return
          props.onProjectMouseEnter(props.project.worktree, event)
        }}
        onMouseLeave={() => {
          if (!props.overlay()) return
          props.onProjectMouseLeave(props.project.worktree)
        }}
        onFocus={() => {
          if (!props.overlay()) return
          props.onProjectFocus(props.project.worktree)
        }}
        onClick={handleRowClick}
        onDblClick={cancelPendingClick}
        onBlur={() => props.setOpen(false)}
      >
        <div class="flex shrink-0 size-5 items-center justify-center">
          <ProjectIcon project={props.project} notify class="size-5 rounded-md" />
        </div>
        <div class="flex-1 min-w-0 overflow-hidden">
          <props.InlineEditor
            id={`sidebar-project:${props.project.worktree}`}
            value={projectName}
            onSave={(next) => props.renameProject(props.project, next)}
            class="block w-full truncate text-left bg-transparent border-none outline-none"
            displayClass="block w-full truncate text-left text-[13px] leading-5"
          />
        </div>
        <Show when={status() !== "empty"}>
          <Tooltip value={statusLabel()} placement="right" gutter={6}>
            <Show
              when={status() === "running"}
              fallback={
                <span
                  aria-label={statusLabel()}
                  class="shrink-0 inline-flex items-center gap-0.5 rounded-sm px-1 py-0.5 text-[9px] font-medium uppercase tracking-wider text-text-weaker bg-surface-base/60"
                >
                  <span class="size-1 rounded-full bg-text-weaker" />
                  <span>已结束</span>
                </span>
              }
            >
              <span
                aria-label={statusLabel()}
                class="shrink-0 inline-flex items-center gap-1 rounded-sm px-1 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-text-interactive-base bg-surface-brand-base/15"
              >
                <span class="relative flex size-1.5">
                  <span class="absolute inline-flex h-full w-full rounded-full bg-text-interactive-base opacity-60 animate-ping" />
                  <span class="relative inline-flex size-1.5 rounded-full bg-text-interactive-base" />
                </span>
                <Spinner class="size-2.5" />
                <span>运行中</span>
              </span>
            </Show>
          </Tooltip>
        </Show>
      </ContextMenu.Trigger>
    <ContextMenu.Portal mount={!props.mobile ? props.nav() : undefined}>
      <ContextMenu.Content>
        <ContextMenu.Item
          data-action="project-new-session"
          data-project={base64Encode(props.project.worktree)}
          onSelect={() => props.newChatInProject(props.project.worktree)}
        >
          <ContextMenu.ItemLabel>新建会话</ContextMenu.ItemLabel>
        </ContextMenu.Item>
        <ContextMenu.Separator />
        <ContextMenu.Item onSelect={() => props.showEditProjectDialog(props.project)}>
          <ContextMenu.ItemLabel>{props.language.t("common.edit")}</ContextMenu.ItemLabel>
        </ContextMenu.Item>
        <ContextMenu.Item
          data-action="project-workspaces-toggle"
          data-project={base64Encode(props.project.worktree)}
          disabled={props.project.vcs !== "git" && !props.workspacesEnabled(props.project)}
          onSelect={() => props.toggleProjectWorkspaces(props.project)}
        >
          <ContextMenu.ItemLabel>
            {props.workspacesEnabled(props.project)
              ? props.language.t("sidebar.workspaces.disable")
              : props.language.t("sidebar.workspaces.enable")}
          </ContextMenu.ItemLabel>
        </ContextMenu.Item>
        <ContextMenu.Separator />
        <ContextMenu.Item
          data-action="project-close-menu"
          data-project={base64Encode(props.project.worktree)}
          onSelect={() => props.closeProject(props.project.worktree)}
        >
          <ContextMenu.ItemLabel>{props.language.t("common.close")}</ContextMenu.ItemLabel>
        </ContextMenu.Item>
      </ContextMenu.Content>
    </ContextMenu.Portal>
    </ContextMenu>
  )
}

const ProjectPreviewPanel = (props: {
  project: LocalProject
  mobile?: boolean
  selected: Accessor<boolean>
  workspaceEnabled: Accessor<boolean>
  workspaces: Accessor<string[]>
  label: (directory: string) => string
  projectSessions: Accessor<ReturnType<typeof sortedRootSessions>>
  projectChildren: Accessor<Map<string, string[]>>
  workspaceSessions: (directory: string) => ReturnType<typeof sortedRootSessions>
  workspaceChildren: (directory: string) => Map<string, string[]>
  setOpen: (value: boolean) => void
  ctx: ProjectSidebarContext
  language: ReturnType<typeof useLanguage>
}): JSX.Element => (
  <div class="-m-3 p-2 flex flex-col w-72">
    <div class="px-4 pt-2 pb-1 flex items-center gap-2">
      <div class="text-14-medium text-text-strong truncate grow">{displayName(props.project)}</div>
      <Tooltip value={props.language.t("common.close")} placement="top" gutter={6}>
        <IconButton
          icon="circle-x"
          variant="ghost"
          class="shrink-0"
          data-action="project-close-hover"
          data-project={base64Encode(props.project.worktree)}
          aria-label={props.language.t("common.close")}
          onClick={(event) => {
            event.stopPropagation()
            props.setOpen(false)
            props.ctx.closeProject(props.project.worktree)
          }}
        />
      </Tooltip>
    </div>
    <div class="px-4 pb-2 text-12-medium text-text-weak">{props.language.t("sidebar.project.recentSessions")}</div>
    <div class="px-2 pb-2 flex flex-col gap-2">
      <Show
        when={props.workspaceEnabled()}
        fallback={
          <For each={props.projectSessions()}>
            {(session) => (
              <SessionItem
                {...props.ctx.sessionProps}
                session={session}
                slug={base64Encode(props.project.worktree)}
                dense
                mobile={props.mobile}
                popover={false}
                children={props.projectChildren()}
              />
            )}
          </For>
        }
      >
        <For each={props.workspaces()}>
          {(directory) => {
            const sessions = createMemo(() => props.workspaceSessions(directory))
            const children = createMemo(() => props.workspaceChildren(directory))
            return (
              <div class="flex flex-col gap-1">
                <div class="px-2 py-0.5 flex items-center gap-1 min-w-0">
                  <div class="shrink-0 size-6 flex items-center justify-center">
                    <Icon name="branch" size="small" class="text-icon-base" />
                  </div>
                  <span class="truncate text-14-medium text-text-base">{props.label(directory)}</span>
                </div>
                <For each={sessions()}>
                  {(session) => (
                    <SessionItem
                      {...props.ctx.sessionProps}
                      session={session}
                      slug={base64Encode(directory)}
                      dense
                      mobile={props.mobile}
                      popover={false}
                      children={children()}
                    />
                  )}
                </For>
              </div>
            )
          }}
        </For>
      </Show>
    </div>
    <div class="px-2 py-2 border-t border-border-weak-base">
      <Button
        variant="ghost"
        class="flex w-full text-left justify-start text-text-base px-2 hover:bg-transparent active:bg-transparent"
        onClick={() => {
          props.ctx.openSidebar()
          props.setOpen(false)
          if (props.selected()) return
          props.ctx.navigateToProject(props.project.worktree)
        }}
      >
        {props.language.t("sidebar.project.viewAllSessions")}
      </Button>
    </div>
  </div>
)

export const SortableProject = (props: {
  project: LocalProject
  mobile?: boolean
  ctx: ProjectSidebarContext
  sortNow: Accessor<number>
}): JSX.Element => {
  const params = useParams()
  const globalSync = useGlobalSync()
  const language = useLanguage()
  const isMobile = () => props.mobile || (typeof navigator !== "undefined" && /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent))
  const sortable = !isMobile()
    ? createSortable(props.project.worktree)
    : Object.assign(() => {}, { isActiveDraggable: false })
  const selected = createMemo(() =>
    projectSelected(props.ctx.currentDir(), props.project.worktree, props.project.sandboxes),
  )
  const workspaces = createMemo(() => props.ctx.workspaceIds(props.project).slice(0, 2))
  const workspaceEnabled = createMemo(() => props.ctx.workspacesEnabled(props.project))
  const [open, setOpen] = createSignal(false)
  const [menu, setMenu] = createSignal(false)

  const preview = createMemo(() => !props.mobile && props.ctx.sidebarOpened())
  const overlay = createMemo(() => !props.mobile && !props.ctx.sidebarOpened())
  const active = createMemo(() =>
    projectTileActive({
      menu: menu(),
      preview: preview(),
      open: open(),
      overlay: overlay(),
      hoverProject: props.ctx.hoverProject(),
      worktree: props.project.worktree,
    }),
  )

  createEffect(() => {
    if (preview()) return
    if (!open()) return
    setOpen(false)
  })

  const label = (directory: string) => {
    const [data] = globalSync.child(directory, { bootstrap: false })
    const kind =
      directory === props.project.worktree ? language.t("workspace.type.local") : language.t("workspace.type.sandbox")
    const name = props.ctx.workspaceLabel(directory, data.vcs?.branch, props.project.id)
    return `${kind} : ${name}`
  }

  const projectStore = createMemo(() => globalSync.child(props.project.worktree, { bootstrap: false })[0])
  const projectDirs = createMemo(() => [props.project.worktree, ...(props.project.sandboxes ?? [])])
  const runningCount = createMemo(() => {
    // Merge sessions and statuses across ALL project directories first.
    // Sessions and their statuses may live in different child stores
    // (worktree vs. sandbox), so per-directory matching can miss them.
    const rootIds = new Set<string>()
    const statuses: Record<string, { type: string }> = {}
    for (const dir of projectDirs()) {
      const [data] = globalSync.child(dir, { bootstrap: false })
      for (const s of data.session ?? []) {
        if (!s.parentID && !s.time?.archived) rootIds.add(s.id)
      }
      Object.assign(statuses, data.session_status ?? {})
    }
    let n = 0
    for (const id in statuses) {
      if (!rootIds.has(id)) continue
      const s = statuses[id]
      if (s?.type === "busy" || s?.type === "retry" || s?.type === "queued") n++
    }
    return n
  })
  const totalSessions = createMemo(() => {
    let n = 0
    for (const dir of projectDirs()) {
      const [data] = globalSync.child(dir, { bootstrap: false })
      n += (data.session ?? []).length
    }
    return n
  })
  const projectSessions = createMemo(() => sortedRootSessions(projectStore(), props.sortNow()).slice(0, 2))
  const projectChildren = createMemo(() => childMapByParent(projectStore().session))
  // Full session list for the inline "tasks panel" — separate from
  // projectSessions which is capped at 2 for the HoverCard preview.
  // Aggregate sessions from ALL project directories (worktree + sandboxes)
  const allProjectSessions = createMemo(() => {
    const now = props.sortNow()
    const all: Session[] = []
    for (const dir of projectDirs()) {
      const [data] = globalSync.child(dir, { bootstrap: false })
      all.push(...sortedRootSessions(data, now))
    }
    return all.sort(sortSessions(now))
  })
  const searchQuery = useSidebarChatSearch()
  const filteredSessions = createMemo(() => {
    const q = searchQuery().trim().toLowerCase()
    const all = allProjectSessions()
    if (!q) return all

    return all.filter((session) => {
      if (session.title?.toLowerCase().includes(q)) return true

      for (const dir of projectDirs()) {
        const [store] = globalSync.child(dir, { bootstrap: false })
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

      return false
    })
  })
  const expanded = createMemo(() => props.ctx.isTasksExpanded(props.project.worktree))
  const [showAll, setShowAll] = createSignal(false)
  const SESSION_PREVIEW_LIMIT = 7
  const visibleSessions = createMemo(() => {
    const all = filteredSessions()
    if (showAll() || all.length <= SESSION_PREVIEW_LIMIT) return all
    return all.slice(0, SESSION_PREVIEW_LIMIT)
  })
  const hasMore = createMemo(() => filteredSessions().length > SESSION_PREVIEW_LIMIT)
  const hiddenCount = createMemo(() => filteredSessions().length - SESSION_PREVIEW_LIMIT)
  // Collect session statuses from all directories for running state check
  const sessionStatuses = createMemo(() => {
    const merged: Record<string, { type: string }> = {}
    for (const dir of projectDirs()) {
      const [data] = globalSync.child(dir, { bootstrap: false })
      Object.assign(merged, data.session_status ?? {})
    }
    return merged
  })
  // Right-click "mark" toggle — highlight a session row in red. Persisted
  // globally so marks survive app restarts. Use a singleton store so multiple
  // project rows do not create competing persisted instances with the same key.
  const [marked, setMarked] = useMarked()
  const isMarked = (id: string) => marked[id] ?? false
  const toggleMark = (id: string) => {
    setMarked(id, (prev) => !prev)
  }
  const workspaceSessions = (directory: string) => {
    const [data] = globalSync.child(directory, { bootstrap: false })
    return sortedRootSessions(data, props.sortNow()).slice(0, 2)
  }
  const workspaceChildren = (directory: string) => {
    const [data] = globalSync.child(directory, { bootstrap: false })
    return childMapByParent(data.session)
  }
  // sidebar 主体（200px）始终是菜单栏样式，项目项始终以行布局展示
  const tile = () => (
    <ProjectTile
      project={props.project}
      mobile={props.mobile}
      nav={props.ctx.nav}
      sidebarHovering={props.ctx.sidebarHovering}
      selected={selected}
      active={active}
      overlay={overlay}
      onProjectMouseEnter={props.ctx.onProjectMouseEnter}
      onProjectMouseLeave={props.ctx.onProjectMouseLeave}
      onProjectFocus={props.ctx.onProjectFocus}
      navigateToProject={props.ctx.navigateToProject}
      showEditProjectDialog={props.ctx.showEditProjectDialog}
      toggleProjectWorkspaces={props.ctx.toggleProjectWorkspaces}
      workspacesEnabled={props.ctx.workspacesEnabled}
      closeProject={props.ctx.closeProject}
      newChatInProject={props.ctx.newChatInProject}
      setMenu={setMenu}
      setOpen={setOpen}
      language={language}
      InlineEditor={props.ctx.InlineEditor}
      renameProject={props.ctx.renameProject}
      runningCount={runningCount}
      totalSessions={totalSessions}
      toggleTasksExpanded={props.ctx.toggleTasksExpanded}
    />
  )

  const slug = createMemo(() => base64Encode(props.project.worktree))
  const sessionTitle = (s: { title?: string | null; id: string }): string => {
    const t = (s.title ?? "").trim()
    if (t) return t
    // Fallback: short suffix of the session id so distinct sessions are
    // still visually distinguishable when titles are missing.
    return s.id.slice(-6)
  }
  const sessionRunning = (id: string): boolean => {
    const s = sessionStatuses()[id]
    return s?.type === "busy" || s?.type === "retry" || s?.type === "queued"
  }
  const sessionSelected = (session: Session): boolean => params.id === session.id

  return (
    // @ts-ignore
    <div use:sortable classList={{ "opacity-30": sortable.isActiveDraggable }}>
      <div class="flex items-center gap-0.5">
        {/* Chevron toggle — kept OUTSIDE the ContextMenu.Trigger button
            so we don't nest interactive elements. Rotates to point down
            when the inline tasks panel is open. */}
        <button
          type="button"
          aria-label={expanded() ? "收起任务" : "展开任务"}
          aria-expanded={expanded()}
          class="shrink-0 flex size-5 items-center justify-center rounded-md text-text-weaker transition-colors hover:bg-surface-base-hover hover:text-text-base cursor-pointer"
          onClick={(e) => {
            e.stopPropagation()
            e.preventDefault()
            props.ctx.toggleTasksExpanded(props.project.worktree)
          }}
        >
          <span
            classList={{
              "transition-transform inline-flex": true,
              "rotate-90": expanded(),
            }}
          >
            <Icon name="chevron-right" size="small" />
          </span>
        </button>
        <div class="flex-1 min-w-0">
          <Show when={preview()} fallback={tile()}>
            <HoverCard
              open={open() && !menu()}
              openDelay={0}
              closeDelay={0}
              placement="right-start"
              gutter={6}
              trigger={tile()}
              onOpenChange={(value) => {
                if (menu()) return
                setOpen(value)
                if (value) props.ctx.setHoverSession(undefined)
              }}
            >
              <ProjectPreviewPanel
                project={props.project}
                mobile={props.mobile}
                selected={selected}
                workspaceEnabled={workspaceEnabled}
                workspaces={workspaces}
                label={label}
                projectSessions={projectSessions}
                projectChildren={projectChildren}
                workspaceSessions={workspaceSessions}
                workspaceChildren={workspaceChildren}
                setOpen={setOpen}
                ctx={props.ctx}
                language={language}
              />
            </HoverCard>
          </Show>
        </div>
      </div>
      <Show when={expanded()}>
        <div class="ml-5 mt-0.5 mb-1 flex flex-col gap-px border-l border-border-weak-base/60 pl-1.5">
          <Show
            when={allProjectSessions().length > 0}
            fallback={
              <div class="px-2 py-1 text-[11px] text-text-weaker italic">暂无任务</div>
            }
          >
            <For each={visibleSessions()}>
              {(session) => (
                <ContextMenu>
                  <ContextMenu.Trigger
                    as={A}
                    href={`/${base64Encode(session.directory)}/session/${session.id}`}
                    class="group/task flex items-center gap-1.5 rounded-md border px-2 py-1 text-[12px] focus:outline-none transition-colors"
                    classList={{
                      "border-border-interactive-base/70 bg-surface-base-active text-text-strong":
                        sessionSelected(session),
                      "border-transparent text-text-weak hover:bg-surface-base-hover hover:text-text-base focus:bg-surface-base-hover":
                        !sessionSelected(session),
                      "!bg-icon-critical-base/20": isMarked(session.id),
                    }}
                    title={sessionTitle(session)}
                  >
                    <span
                      classList={{
                        "shrink-0 size-1.5 rounded-full": true,
                        "bg-text-interactive-base animate-pulse": sessionRunning(session.id),
                        "bg-text-weaker/50": !sessionRunning(session.id),
                      }}
                    />
                    <span class="flex-1 min-w-0 truncate">{sessionTitle(session)}</span>
                  </ContextMenu.Trigger>
                  <ContextMenu.Portal mount={!props.mobile ? props.ctx.nav() : undefined}>
                    <ContextMenu.Content>
                      <ContextMenu.Item
                        onSelect={() => {
                          // Lightweight rename via window.prompt — matches the
                          // existing /tasks.tsx delete UX and keeps this small
                          // inline panel free of a heavier inline-editor.
                          const current = sessionTitle(session)
                          const next = window.prompt(language.t("common.rename"), current)
                          if (next === null) return
                          void props.ctx.renameSession(session, next)
                        }}
                      >
                        <ContextMenu.ItemLabel>{language.t("common.edit")}</ContextMenu.ItemLabel>
                      </ContextMenu.Item>
                      <ContextMenu.Item onSelect={() => toggleMark(session.id)}>
                        <ContextMenu.ItemLabel>
                          {language.t(isMarked(session.id) ? "common.unmark" : "common.mark")}
                        </ContextMenu.ItemLabel>
                      </ContextMenu.Item>
                      <ContextMenu.Separator />
                      <ContextMenu.Item onSelect={() => void props.ctx.deleteSession(session)}>
                        <ContextMenu.ItemLabel>{language.t("common.delete")}</ContextMenu.ItemLabel>
                      </ContextMenu.Item>
                    </ContextMenu.Content>
                  </ContextMenu.Portal>
                </ContextMenu>
              )}
            </For>
            <Show when={hasMore()}>
              <button
                type="button"
                class="flex items-center gap-1.5 rounded-md px-2 py-1 text-[11px] text-text-weaker hover:text-text-base hover:bg-surface-base-hover transition-colors cursor-pointer"
                onClick={() => setShowAll(!showAll())}
              >
                <span classList={{ "inline-flex transition-transform": true, "rotate-180": showAll() }}>
                  <Icon name="chevron-down" size="small" />
                </span>
                <span>{showAll() ? "收起" : `展开 (${hiddenCount()} 个更多)`}</span>
              </button>
            </Show>
          </Show>
        </div>
      </Show>
    </div>
  )
}
