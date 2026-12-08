import { createMemo, createSignal, For, Show } from "solid-js"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Button } from "@hivehack-io/ui/button"
import { Icon } from "@hivehack-io/ui/icon"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useSync } from "@/context/sync"
import { useLanguage } from "@/context/language"

const labels = {
  connected: "mcp.status.connected",
  failed: "mcp.status.failed",
  needs_auth: "mcp.status.needs_auth",
  disabled: "mcp.status.disabled",
} as const

export function buildMcpContextText(names: string[]) {
  return [
    "<mcp_servers>",
    "For this turn, use MCP tools only from these MCP servers:",
    ...names.map((name) => `- ${name}`),
    "When using tool_search/load_tools, prefer tool IDs from the selected MCP servers and ignore unrelated MCP servers.",
    "</mcp_servers>",
  ].join("\n")
}

export function DialogSelectMcpContext(props: { onSelect: (names: string[]) => void }) {
  const sync = useSync()
  const dialog = useDialog()
  const language = useLanguage()
  const [selected, setSelected] = createSignal(new Set<string>())

  const items = createMemo(() =>
    Object.entries(sync.data.mcp ?? {})
      .map(([name, status]) => ({ name, status: status.status }))
      .sort((a, b) => {
        if (a.status === "connected" && b.status !== "connected") return -1
        if (a.status !== "connected" && b.status === "connected") return 1
        return a.name.localeCompare(b.name)
      }),
  )

  const connected = createMemo(() => items().filter((item) => item.status === "connected"))

  const toggle = (name: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(name)) {
        next.delete(name)
        return next
      }
      next.add(name)
      return next
    })
  }

  const apply = () => {
    const names = connected()
      .map((item) => item.name)
      .filter((name) => selected().has(name))
    if (names.length === 0) return
    props.onSelect(names)
    dialog.close()
  }

  const statusLabel = (status: string) => {
    const key = labels[status as keyof typeof labels]
    if (!key) return status
    return language.t(key)
  }

  return (
    <Dialog title="Select MCP servers" description={`${selected().size} selected`}>
      <div class="flex flex-col gap-2 p-3 min-w-[360px] max-w-[560px]">
        <Show
          when={items().length > 0}
          fallback={<div class="px-2 py-8 text-center text-13-regular text-text-weak">No MCP servers configured</div>}
        >
          <div class="flex flex-col gap-1 max-h-[420px] overflow-y-auto">
            <For each={items()}>
              {(item) => {
                const enabled = () => item.status === "connected"
                const active = () => selected().has(item.name)
                return (
                  <button
                    type="button"
                    disabled={!enabled()}
                    class="w-full flex items-center gap-3 px-3 py-2 rounded-md text-left transition-colors disabled:opacity-45 disabled:cursor-not-allowed"
                    classList={{
                      "bg-surface-raised-base": active(),
                      "hover:bg-surface-raised-base": enabled() && !active(),
                    }}
                    onClick={() => toggle(item.name)}
                  >
                    <span
                      class="shrink-0 size-5 rounded border flex items-center justify-center"
                      classList={{
                        "bg-surface-brand-base border-surface-brand-base text-white": active(),
                        "border-border-base text-transparent": !active(),
                      }}
                    >
                      <Icon name="check-small" class="size-4" />
                    </span>
                    <span class="flex-1 min-w-0">
                      <span class="block text-13-regular text-text-strong truncate">{item.name}</span>
                      <span class="block text-11-regular text-text-weaker truncate">{statusLabel(item.status)}</span>
                    </span>
                  </button>
                )
              }}
            </For>
          </div>
        </Show>
        <div class="flex justify-end gap-2 pt-2">
          <Button variant="ghost" onClick={() => dialog.close()}>
            Cancel
          </Button>
          <Button variant="primary" disabled={selected().size === 0} onClick={apply}>
            Use selected
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
