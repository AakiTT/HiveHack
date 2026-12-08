import { createSignal, For, Show } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { useLanguage } from "@/context/language"
import { SettingsProviders } from "@/components/settings-providers"
import { SettingsModels } from "@/components/settings-models"

type Section = "connected" | "models"

export default function ProvidersPage() {
  const language = useLanguage()
  const [section, setSection] = createSignal<Section>("connected")

  const NAV = [
    { id: "connected" as const, label: language.t("settings.providers.title"), icon: "providers" as const },
    { id: "models" as const, label: language.t("settings.models.title"), icon: "models" as const },
  ]

  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      <div class="shrink-0 px-6 py-4 border-b border-border-weak-base">
        <h1 class="text-[20px] font-bold text-text-strong leading-tight">提供商</h1>
        <p class="text-[13px] text-text-weak mt-0.5">{language.t("settings.providers.title")}</p>
      </div>
      <div class="flex-1 min-h-0 w-full flex overflow-hidden">
        {/* 左侧子菜单 */}
        <aside class="shrink-0 w-[220px] border-r border-border-weak-base bg-surface-panel overflow-y-auto">
          <nav class="flex flex-col gap-0.5 p-3">
            <For each={NAV}>
              {(item) => {
                const active = () => section() === item.id
                return (
                  <button
                    type="button"
                    classList={{
                      "flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-[13px] font-medium transition-colors cursor-pointer w-full text-left":
                        true,
                      "bg-surface-brand-base/15 text-text-interactive-base": active(),
                      "text-text-weak hover:bg-surface-base-hover hover:text-text-base": !active(),
                    }}
                    onClick={() => setSection(item.id)}
                  >
                    <Icon name={item.icon} size="small" />
                    <span>{item.label}</span>
                  </button>
                )
              }}
            </For>
          </nav>
        </aside>
        {/* 右侧内容 */}
        <div class="flex-1 min-w-0 overflow-y-auto">
          <Show when={section() === "connected"}>
            <div class="p-6">
              <SettingsProviders />
            </div>
          </Show>
          <Show when={section() === "models"}>
            <div class="p-6">
              <SettingsModels />
            </div>
          </Show>
        </div>
      </div>
    </div>
  )
}
