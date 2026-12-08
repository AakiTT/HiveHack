import { createMemo } from "solid-js"
import { useNavigate, useParams } from "@solidjs/router"
import { useCommand, type CommandOption } from "@/context/command"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useFile, selectionFromLines, type FileSelection, type SelectedLineRange } from "@/context/file"
import { useLanguage } from "@/context/language"
import { useLayout } from "@/context/layout"
import { useLocal } from "@/context/local"
import { usePermission } from "@/context/permission"
import { usePrompt } from "@/context/prompt"
import { useSDK } from "@/context/sdk"
import { useSync } from "@/context/sync"
import { useTerminal } from "@/context/terminal"
import { DialogSelectFile } from "@/components/dialog-select-file"
import { DialogSelectFileContext } from "@/components/dialog-select-file-context"
import { DialogSelectVuln } from "@/components/dialog-select-vuln"
import { buildVulnLabel } from "@/components/dialog-select-vuln-helpers"
import { DialogSelectMcpContext } from "@/components/dialog-select-mcp-context"
import { DialogSetGoal } from "@/components/dialog-set-goal"
import { DialogSelectModel } from "@/components/dialog-select-model"
import { DialogSelectAgent } from "@/components/dialog-select-agent"
import { DialogFork } from "@/components/dialog-fork"
import { showToast } from "@hivehack-io/ui/toast"
import { findLast } from "@hivehack-io/util/array"
import { extractPromptFromParts } from "@/utils/prompt"
import { UserMessage } from "@hivehack-io/sdk/v2"
import { combineCommandSections } from "@/pages/session/helpers"
import { canAddSelectionContext } from "@/pages/session/session-command-helpers"

export type SessionCommandContext = {
  command: ReturnType<typeof useCommand>
  dialog: ReturnType<typeof useDialog>
  file: ReturnType<typeof useFile>
  language: ReturnType<typeof useLanguage>
  local: ReturnType<typeof useLocal>
  permission: ReturnType<typeof usePermission>
  prompt: ReturnType<typeof usePrompt>
  sdk: ReturnType<typeof useSDK>
  sync: ReturnType<typeof useSync>
  terminal: ReturnType<typeof useTerminal>
  layout: ReturnType<typeof useLayout>
  params: ReturnType<typeof useParams>
  navigate: ReturnType<typeof useNavigate>
  tabs: () => ReturnType<ReturnType<typeof useLayout>["tabs"]>
  view: () => ReturnType<ReturnType<typeof useLayout>["view"]>
  info: () => { revert?: { messageID?: string } } | undefined
  status: () => { type: string }
  userMessages: () => UserMessage[]
  visibleUserMessages: () => UserMessage[]
  activeMessage: () => UserMessage | undefined
  showAllFiles: () => void
  navigateMessageByOffset: (offset: number) => void
  setExpanded: (id: string, fn: (open: boolean | undefined) => boolean) => void
  setActiveMessage: (message: UserMessage | undefined) => void
  addSelectionToContext: (path: string, selection: FileSelection) => void
  focusInput: () => void
}

const withCategory = (category: string) => {
  return (option: Omit<CommandOption, "category">): CommandOption => ({
    ...option,
    category,
  })
}

export const useSessionCommands = (input: SessionCommandContext) => {
  const sessionCommand = withCategory(input.language.t("command.category.session"))
  const fileCommand = withCategory(input.language.t("command.category.file"))
  const contextCommand = withCategory(input.language.t("command.category.context"))
  const viewCommand = withCategory(input.language.t("command.category.view"))
  const modelCommand = withCategory(input.language.t("command.category.model"))
  const mcpCommand = withCategory(input.language.t("command.category.mcp"))
  const agentCommand = withCategory(input.language.t("command.category.agent"))
  const permissionsCommand = withCategory(input.language.t("command.category.permissions"))

  const appendText = (text: string) => {
    const current = input.prompt.current()
    const last = current[current.length - 1]
    if (last?.type === "text") {
      const sep = last.content.trimEnd() === "" ? "" : "\n"
      const content = last.content + sep + text
      input.prompt.set(
        [...current.slice(0, -1), { ...last, content, end: last.start + content.length }],
        last.start + content.length,
      )
      return
    }

    const start = last && "end" in last ? last.end : 0
    input.prompt.set([...current, { type: "text", content: text, start, end: start + text.length }], start + text.length)
  }

  const sessionCommands = createMemo(() => [
    // 单会话模式：移除「新建会话」与「会话列表」命令
  ])

  const fileCommands = createMemo(() => [
    fileCommand({
      id: "file.open",
      title: input.language.t("command.file.open"),
      description: input.language.t("palette.search.placeholder"),
      keybind: "mod+p",
      slash: "open",
      onSelect: () => input.dialog.show(() => <DialogSelectFile onOpenFile={input.showAllFiles} />),
    }),
    fileCommand({
      id: "tab.close",
      title: input.language.t("command.tab.close"),
      keybind: "mod+w",
      disabled: !input.tabs().active(),
      onSelect: () => {
        const active = input.tabs().active()
        if (!active) return
        input.tabs().close(active)
      },
    }),
  ])

  const contextCommands = createMemo(() => [
    contextCommand({
      id: "context.vuln",
      title: input.language.t("command.context.vuln"),
      description: input.language.t("command.context.vuln.description"),
      slash: "vuln",
      disabled: !input.params.id,
      onSelect: () =>
        input.dialog.show(() => (
          <DialogSelectVuln
            onSelect={(vulns) => {
              vulns.forEach((vuln) =>
                input.prompt.context.add({
                  type: "vulnerability",
                  label: buildVulnLabel(vuln),
                  vulnerability: vuln,
                }),
              )
              input.focusInput()
            }}
          />
        )),
    }),
    contextCommand({
      id: "context.file",
      title: input.language.t("command.context.file"),
      description: input.language.t("command.context.file.description"),
      slash: "file",
      onSelect: () =>
        input.dialog.show(() => (
          <DialogSelectFileContext
            onSelect={(path) => {
              input.prompt.context.add({ type: "file", path })
              input.focusInput()
            }}
          />
        )),
    }),
    contextCommand({
      id: "context.goal",
      title: input.language.t("command.goal.set"),
      description: input.language.t("command.goal.set.description"),
      slash: "goal",
      onSelect: () => {
        const existing = input.prompt.context.items().find((item) => item.type === "goal")
        input.dialog.show(() => (
          <DialogSetGoal
            initial={existing?.type === "goal" ? existing.text : undefined}
            onSelect={(text) => {
              input.prompt.context
                .items()
                .filter((item) => item.type === "goal")
                .forEach((item) => input.prompt.context.remove(item.key))
              input.prompt.context.add({
                type: "goal",
                label: input.language.t("prompt.context.goalLabel", { text: text }),
                text,
              })
              input.focusInput()
            }}
          />
        ))
      },
    }),
    contextCommand({
      id: "context.addSelection",
      title: input.language.t("command.context.addSelection"),
      description: input.language.t("command.context.addSelection.description"),
      keybind: "mod+shift+l",
      disabled: !canAddSelectionContext({
        active: input.tabs().active(),
        pathFromTab: input.file.pathFromTab,
        selectedLines: input.file.selectedLines,
      }),
      onSelect: () => {
        const active = input.tabs().active()
        if (!active) return
        const path = input.file.pathFromTab(active)
        if (!path) return

        const range = input.file.selectedLines(path) as SelectedLineRange | null | undefined
        if (!range) {
          showToast({
            title: input.language.t("toast.context.noLineSelection.title"),
            description: input.language.t("toast.context.noLineSelection.description"),
          })
          return
        }

        input.addSelectionToContext(path, selectionFromLines(range))
      },
    }),
  ])

  const viewCommands = createMemo(() => [
    viewCommand({
      id: "review.toggle",
      title: input.language.t("command.review.toggle"),
      keybind: "mod+shift+e",
      onSelect: () => input.view().reviewPanel.toggle(),
    }),
    viewCommand({
      id: "input.focus",
      title: input.language.t("command.input.focus"),
      keybind: "ctrl+l",
      onSelect: () => input.focusInput(),
    }),
    viewCommand({
      id: "steps.toggle",
      title: input.language.t("command.steps.toggle"),
      description: input.language.t("command.steps.toggle.description"),
      keybind: "mod+e",
      slash: "steps",
      disabled: !input.params.id,
      onSelect: () => {
        const msg = input.activeMessage()
        if (!msg) return
        input.setExpanded(msg.id, (open: boolean | undefined) => !open)
      },
    }),
  ])

  const messageCommands = createMemo(() => [
    sessionCommand({
      id: "message.previous",
      title: input.language.t("command.message.previous"),
      description: input.language.t("command.message.previous.description"),
      keybind: "mod+arrowup",
      disabled: !input.params.id,
      onSelect: () => input.navigateMessageByOffset(-1),
    }),
    sessionCommand({
      id: "message.next",
      title: input.language.t("command.message.next"),
      description: input.language.t("command.message.next.description"),
      keybind: "mod+arrowdown",
      disabled: !input.params.id,
      onSelect: () => input.navigateMessageByOffset(1),
    }),
  ])

  const agentCommands = createMemo(() => [
    modelCommand({
      id: "model.choose",
      title: input.language.t("command.model.choose"),
      description: input.language.t("command.model.choose.description"),
      keybind: "mod+'",
      slash: "model",
      onSelect: () => input.dialog.show(() => <DialogSelectModel />),
    }),
    mcpCommand({
      id: "mcp.toggle",
      title: input.language.t("command.mcp.toggle"),
      description: input.language.t("command.mcp.toggle.description"),
      keybind: "mod+;",
      slash: "mcp",
      onSelect: () =>
        input.dialog.show(() => (
          <DialogSelectMcpContext
            onSelect={(names) => {
              names.forEach((name) =>
                input.prompt.context.add({
                  type: "mcp",
                  name,
                  label: `MCP: ${name}`,
                }),
              )
              input.focusInput()
            }}
          />
        )),
    }),
    mcpCommand({
      id: "vulnerability.view",
      title: input.language.t("command.vulnerability.view"),
      description: input.language.t("command.vulnerability.view.description"),
      slash: "vulns",
      onSelect: () => {
        input.tabs().open("vulns-panel")
        if (!input.view().reviewPanel.opened()) input.view().reviewPanel.open()
      },
    }),
    agentCommand({
      id: "agent.list",
      title: input.language.t("command.agent.list"),
      description: input.language.t("command.agent.list.description"),
      slash: "agents",
      onSelect: () => input.dialog.show(() => <DialogSelectAgent />),
    }),
    agentCommand({
      id: "agent.cycle",
      title: input.language.t("command.agent.cycle"),
      description: input.language.t("command.agent.cycle.description"),
      keybind: "mod+.",
      slash: "agent",
      onSelect: () => input.local.agent.move(1),
    }),
    agentCommand({
      id: "agent.cycle.reverse",
      title: input.language.t("command.agent.cycle.reverse"),
      description: input.language.t("command.agent.cycle.reverse.description"),
      keybind: "shift+mod+.",
      onSelect: () => input.local.agent.move(-1),
    }),
    modelCommand({
      id: "model.variant.cycle",
      title: input.language.t("command.model.variant.cycle"),
      description: input.language.t("command.model.variant.cycle.description"),
      keybind: "shift+mod+d",
      onSelect: () => {
        input.local.model.variant.cycle()
      },
    }),
  ])

  const permissionCommands = createMemo(() => [
    permissionsCommand({
      id: "permissions.autoaccept",
      title:
        input.params.id && input.permission.isAutoAccepting(input.params.id, input.sdk.directory)
          ? input.language.t("command.permissions.autoaccept.disable")
          : input.language.t("command.permissions.autoaccept.enable"),
      keybind: "mod+shift+a",
      disabled: !input.params.id || !input.permission.permissionsEnabled(),
      onSelect: () => {
        const sessionID = input.params.id
        if (!sessionID) return
        input.permission.toggleAutoAccept(sessionID, input.sdk.directory)
        showToast({
          title: input.permission.isAutoAccepting(sessionID, input.sdk.directory)
            ? input.language.t("toast.permissions.autoaccept.on.title")
            : input.language.t("toast.permissions.autoaccept.off.title"),
          description: input.permission.isAutoAccepting(sessionID, input.sdk.directory)
            ? input.language.t("toast.permissions.autoaccept.on.description")
            : input.language.t("toast.permissions.autoaccept.off.description"),
        })
      },
    }),
  ])

  const sessionActionCommands = createMemo(() => [
    sessionCommand({
      id: "session.undo",
      title: input.language.t("command.session.undo"),
      description: input.language.t("command.session.undo.description"),
      slash: "undo",
      disabled: !input.params.id || input.visibleUserMessages().length === 0,
      onSelect: async () => {
        const sessionID = input.params.id
        if (!sessionID) return
        if (input.status()?.type !== "idle") {
          await input.sdk.client.session.abort({ sessionID }).catch(() => {})
        }
        const revert = input.info()?.revert?.messageID
        const messages = input.userMessages()
        const revertIndex = revert ? messages.findIndex((x) => x.id === revert) : -1
        const message =
          revertIndex > 0 ? messages[revertIndex - 1] : revertIndex === 0 ? undefined : messages.at(-1)
        if (!message) return
        await input.sdk.client.session.revert({ sessionID, messageID: message.id })
        const parts = input.sync.data.part[message.id]
        if (parts) {
          const restored = extractPromptFromParts(parts, { directory: input.sdk.directory })
          input.prompt.set(restored)
        }
        const messageIndex = messages.findIndex((x) => x.id === message.id)
        const priorMessage = messageIndex > 0 ? messages[messageIndex - 1] : undefined
        input.setActiveMessage(priorMessage)
      },
    }),
    sessionCommand({
      id: "session.redo",
      title: input.language.t("command.session.redo"),
      description: input.language.t("command.session.redo.description"),
      slash: "redo",
      disabled: !input.params.id || !input.info()?.revert?.messageID,
      onSelect: async () => {
        const sessionID = input.params.id
        if (!sessionID) return
        const revertMessageID = input.info()?.revert?.messageID
        if (!revertMessageID) return
        const messages = input.userMessages()
        const revertIndex = messages.findIndex((x) => x.id === revertMessageID)
        const nextMessage = revertIndex >= 0 ? messages[revertIndex + 1] : undefined
        if (!nextMessage) {
          await input.sdk.client.session.unrevert({ sessionID })
          input.prompt.reset()
          const lastMsg = revertIndex >= 0 ? messages[revertIndex] : messages.at(-1)
          input.setActiveMessage(lastMsg)
          return
        }
        await input.sdk.client.session.revert({ sessionID, messageID: nextMessage.id })
        const nextIndex = messages.findIndex((x) => x.id === nextMessage.id)
        const priorMsg = nextIndex > 0 ? messages[nextIndex - 1] : undefined
        input.setActiveMessage(priorMsg)
      },
    }),
    sessionCommand({
      id: "session.compact",
      title: input.language.t("command.session.compact"),
      description: input.language.t("command.session.compact.description"),
      slash: "compact",
      disabled: !input.params.id || input.visibleUserMessages().length === 0,
      onSelect: async () => {
        const sessionID = input.params.id
        if (!sessionID) return
        const model = input.local.model.current()
        if (!model) {
          showToast({
            title: input.language.t("toast.model.none.title"),
            description: input.language.t("toast.model.none.description"),
          })
          return
        }
        await input.sdk.client.session.summarize({
          sessionID,
          modelID: model.id,
          providerID: model.provider.id,
        })
      },
    }),
    sessionCommand({
      id: "session.fork",
      title: input.language.t("command.session.fork"),
      description: input.language.t("command.session.fork.description"),
      slash: "fork",
      disabled: !input.params.id || input.visibleUserMessages().length === 0,
      onSelect: () => input.dialog.show(() => <DialogFork />),
    }),
  ])

  input.command.register("session", () =>
    combineCommandSections([
      sessionCommands(),
      fileCommands(),
      contextCommands(),
      viewCommands(),
      messageCommands(),
      agentCommands(),
      permissionCommands(),
      sessionActionCommands(),
    ]),
  )
}
