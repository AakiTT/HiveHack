import { createMemo, createResource, createSignal } from "solid-js"
import { useSync } from "@/context/sync"
import { useSDK } from "@/context/sdk"
import { useLocal } from "@/context/local"
import { Dialog } from "@hivehack-io/ui/dialog"
import { List } from "@hivehack-io/ui/list"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useLanguage } from "@/context/language"
import { agentColor } from "@/utils/agent"
import { localizeAgentDescription, localizeAgentMode, localizeAgentName } from "@/utils/agent-i18n"

const AGENT_ICONS: Record<string, string> = {
  hivehack: `<path d="M10 2L3.33 5v4.58c0 4.38 2.85 8.48 6.67 9.48 3.82-1 6.67-5.1 6.67-9.48V5L10 2z" stroke="currentColor" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/><path d="M10 7.08v3.75" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><circle cx="10" cy="13.33" r="0.63" fill="currentColor"/>`,
  "proxy-agent": `<path d="M10 2.08V17.92M7.08 3.75H2.08V16.25H7.08M12.92 16.25H17.92V3.75H12.92" stroke="currentColor" stroke-width="1.2" stroke-linecap="square" fill="none"/>`,
  explore: `<path d="M15.83 15.83L13.08 13.08M14.61 9.39C14.61 12.28 12.28 14.61 9.39 14.61C6.51 14.61 4.17 12.28 4.17 9.39C4.17 6.51 6.51 4.17 9.39 4.17C12.28 4.17 14.61 6.51 14.61 9.39Z" stroke="currentColor" stroke-width="1.2" stroke-linecap="square" fill="none"/>`,
  "internal-network": `<path d="M10 3.33v5M10 11.67v5M3.33 10h5M11.67 10h5" stroke="currentColor" stroke-width="1.2" stroke-linecap="square"/><circle cx="10" cy="10" r="2.5" stroke="currentColor" stroke-width="1.2" fill="none"/><circle cx="10" cy="3.33" r="1.25" fill="currentColor"/><circle cx="10" cy="16.67" r="1.25" fill="currentColor"/><circle cx="3.33" cy="10" r="1.25" fill="currentColor"/><circle cx="16.67" cy="10" r="1.25" fill="currentColor"/>`,
  general: `<path d="M13.33 8.75C11.49 8.75 10 7.26 10 5.42M6.67 11.25C8.51 11.25 10 12.74 10 14.58M10 2.78V17.07M16 15.05C17.13 14.59 17.92 13.48 17.92 12.2C17.92 11.34 17.56 10.56 16.99 10C17.56 9.44 17.92 8.66 17.92 7.8C17.92 6.21 16.71 4.91 15.17 4.74C14.79 3.21 13.4 2.08 11.76 2.08C11.12 2.08 10.52 2.25 10 2.55C9.48 2.25 8.88 2.08 8.24 2.08C6.59 2.08 5.21 3.21 4.83 4.74C3.28 4.91 2.08 6.21 2.08 7.8C2.08 8.66 2.44 9.44 3.01 10C2.44 10.56 2.08 11.34 2.08 12.2C2.08 13.48 2.87 14.59 3.99 15.05C4.47 16.7 5.99 17.92 7.8 17.92C8.61 17.92 9.37 17.67 10 17.25C10.63 17.67 11.38 17.92 12.2 17.92C14.01 17.92 15.53 16.7 16 15.05Z" stroke="currentColor" stroke-width="1.2" fill="none"/>`,
  "web-application": `<path d="M2.08 10c0 4.37 3.55 7.92 7.92 7.92 4.37 0 7.92-3.55 7.92-7.92 0-4.37-3.55-7.92-7.92-7.92-4.37 0-7.92 3.55-7.92 7.92z" stroke="currentColor" stroke-width="1.2" fill="none"/><path d="M2.5 7.5h15M2.5 12.5h15M10 2.08c-2.5 2.08-3.33 5-3.33 7.92s.83 5.83 3.33 7.92c2.5-2.08 3.33-5 3.33-7.92s-.83-5.83-3.33-7.92z" stroke="currentColor" stroke-width="1.2" fill="none"/>`,
  "mobile-application": `<path d="M6.25 2.08h7.5c.69 0 1.25.56 1.25 1.25v13.33c0 .69-.56 1.25-1.25 1.25h-7.5c-.69 0-1.25-.56-1.25-1.25V3.33c0-.69.56-1.25 1.25-1.25z" stroke="currentColor" stroke-width="1.2" fill="none"/><path d="M8.75 15.42h2.5" stroke="currentColor" stroke-width="1.2" stroke-linecap="round"/><path d="M5 5h10" stroke="currentColor" stroke-width="1.2"/>`,
  "cloud-security": `<path d="M12.08 16.25H15c2.07 0 3.75-1.68 3.75-3.75 0-1.94-1.47-3.53-3.35-3.73C15.2 6.13 12.86 4.08 10 4.08c-2.28 0-4.24 1.41-5.03 3.42C2.85 7.9 1.25 9.77 1.25 11.67c0 2.31 2.05 4.58 4.58 4.58h2.08" stroke="currentColor" stroke-width="1.2" stroke-linecap="square" fill="none"/><path d="M10 11.25v3.33M8.75 13.33l1.25-1.25 1.25 1.25" stroke="currentColor" stroke-width="1.2" stroke-linecap="square"/>`,
}

function AgentIcon(props: { name: string; color: string }) {
  const svg = () => AGENT_ICONS[props.name] ?? AGENT_ICONS["general"]
  return (
    <div
      class="shrink-0 flex items-center justify-center size-8 rounded-lg"
      style={{
        background: `color-mix(in srgb, ${props.color} 12%, transparent)`,
        border: `1px solid color-mix(in srgb, ${props.color} 25%, transparent)`,
        color: props.color,
      }}
    >
      <svg viewBox="0 0 20 20" class="size-4" fill="none" innerHTML={svg()} />
    </div>
  )
}

export function DialogSelectAgent() {
  const sync = useSync()
  const sdk = useSDK()
  const local = useLocal()
  const dialog = useDialog()
  const language = useLanguage()
  const [hoveredName, setHoveredName] = createSignal("")

  const [fetched] = createResource(async () => {
    const res = await sdk.client.app.agents()
    const data = res.data ?? []
    if (data.length > 0 && sync.data.agent.length === 0) {
      sync.set("agent", data)
    }
    return data
  })

  const items = createMemo(() => {
    const synced = sync.data.agent
    const source = synced.length > 0 ? synced : (fetched() ?? [])
    const visible = source.filter((a) => !a.hidden)
    const primary = visible.filter((a) => a.mode !== "subagent")
    const loc = language.locale()
    return visible.map((a, i) => {
      const idx = primary.findIndex((p) => p.name === a.name)
      return {
        name: a.name,
        label: localizeAgentName(a.name, loc),
        description: localizeAgentDescription(a.name, a.description ?? "", loc),
        mode: a.mode,
        modeLabel: localizeAgentMode(a.mode, loc),
        color: agentColor(a.name, a.color, idx >= 0 ? idx : i),
      }
    })
  })

  const primary = createMemo(() => items().filter((a) => a.mode !== "subagent"))

  const currentItem = createMemo(() => {
    const name = local.agent.current()?.name
    return items().find((a) => a.name === name)
  })

  return (
    <Dialog
      title={language.t("dialog.agent.title")}
      description={language.t("dialog.agent.description", {
        total: items().length,
        primary: primary().length,
      })}
    >
      <List
        search={{
          placeholder: language.t("common.search.placeholder"),
          autofocus: true,
        }}
        emptyMessage="未找到智能体"
        key={(x) => x?.name ?? ""}
        items={items}
        current={currentItem()}
        filterKeys={["name", "label", "description", "mode", "modeLabel"]}
        sortBy={(a, b) => {
          if (a.mode !== "subagent" && b.mode === "subagent") return -1
          if (a.mode === "subagent" && b.mode !== "subagent") return 1
          return a.label.localeCompare(b.label)
        }}
        onMove={(x) => setHoveredName(x?.name ?? "")}
        onSelect={(x) => {
          if (!x) return
          local.agent.set(x.name)
          dialog.close()
        }}
      >
        {(item) => {
          const hovered = () => item.name === hoveredName()
          const active = () => item.name === currentItem()?.name
          return (
            <div
              class="w-full flex items-center gap-3"
              style={{
                "border-left": `3px solid ${item.color}`,
                "padding-left": "10px",
                margin: "-6px -8px",
                "padding-top": "8px",
                "padding-bottom": "8px",
                "padding-right": "10px",
                "border-radius": "var(--radius-md)",
                background: hovered()
                  ? `color-mix(in srgb, ${item.color} 12%, transparent)`
                  : active()
                    ? `color-mix(in srgb, ${item.color} 6%, transparent)`
                    : undefined,
              }}
            >
              <AgentIcon name={item.name} color={item.color} />
              <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="font-medium truncate">{item.label}</span>
                  {active() && (
                    <span
                      class="text-[10px] px-1.5 py-0.5 rounded-full font-medium"
                      style={{
                        background: `color-mix(in srgb, ${item.color} 15%, transparent)`,
                        color: item.color,
                      }}
                    >
                      {language.t("dialog.agent.current")}
                    </span>
                  )}
                </div>
                {item.description && (
                  <span class="text-11-regular text-text-weaker truncate">{item.description}</span>
                )}
              </div>
              <span
                class="text-[10px] shrink-0 px-2 py-0.5 rounded-full font-medium"
                style={{
                  background: item.mode !== "subagent"
                    ? `color-mix(in srgb, ${item.color} 10%, transparent)`
                    : "color-mix(in srgb, var(--text-weaker) 10%, transparent)",
                  color: item.mode !== "subagent" ? item.color : undefined,
                }}
              >
                {item.modeLabel}
              </span>
            </div>
          )
        }}
      </List>
    </Dialog>
  )
}
