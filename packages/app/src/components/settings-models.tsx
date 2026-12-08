import { useFilteredList } from "@hivehack-io/ui/hooks"
import { ProviderIcon } from "@hivehack-io/ui/provider-icon"
import { Switch } from "@hivehack-io/ui/switch"
import { Icon } from "@hivehack-io/ui/icon"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { TextField } from "@hivehack-io/ui/text-field"
import type { IconName } from "@hivehack-io/ui/icons/provider"
import { type Component, For, Show, createSignal } from "solid-js"
import { useLanguage } from "@/context/language"
import { useModels, type ModelKey } from "@/context/models"
import { popularProviders } from "@/hooks/use-providers"

type ModelItem = ReturnType<ReturnType<typeof useModels>["list"]>[number]

const ListLoadingState: Component<{ label: string }> = (props) => {
  return (
    <div class="flex flex-col items-center justify-center py-12 text-center">
      <span class="text-14-regular text-text-weak">{props.label}</span>
    </div>
  )
}

const ListEmptyState: Component<{ message: string; filter: string }> = (props) => {
  return (
    <div class="flex flex-col items-center justify-center py-12 text-center">
      <span class="text-14-regular text-text-weak">{props.message}</span>
      <Show when={props.filter}>
        <span class="text-14-regular text-text-strong mt-1">&quot;{props.filter}&quot;</span>
      </Show>
    </div>
  )
}

export const SettingsModels: Component = () => {
  const language = useLanguage()
  const models = useModels()

  const list = useFilteredList<ModelItem>({
    items: (_filter) => models.list(),
    key: (x) => `${x.provider.id}:${x.id}`,
    filterKeys: ["provider.name", "name", "id"],
    sortBy: (a, b) => a.name.localeCompare(b.name),
    groupBy: (x) => x.provider.id,
    sortGroupsBy: (a, b) => {
      const aIndex = popularProviders.indexOf(a.category)
      const bIndex = popularProviders.indexOf(b.category)
      const aPopular = aIndex >= 0
      const bPopular = bIndex >= 0

      if (aPopular && !bPopular) return -1
      if (!aPopular && bPopular) return 1
      if (aPopular && bPopular) return aIndex - bIndex

      const aName = a.items[0].provider.name
      const bName = b.items[0].provider.name
      return aName.localeCompare(bName)
    },
  })

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10 sm:pb-10">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex flex-col gap-4 pt-6 pb-6 max-w-[720px] mx-auto w-full">
          <h2 class="text-16-medium text-text-strong">{language.t("settings.models.title")}</h2>
          <div class="flex items-center gap-2 px-3 h-9 rounded-lg bg-surface-base">
            <Icon name="magnifying-glass" class="text-icon-weak-base flex-shrink-0" />
            <TextField
              variant="ghost"
              type="text"
              value={list.filter()}
              onChange={list.onInput}
              placeholder={language.t("dialog.model.search.placeholder")}
              spellcheck={false}
              autocorrect="off"
              autocomplete="off"
              autocapitalize="off"
              class="flex-1"
            />
            <Show when={list.filter()}>
              <IconButton icon="circle-x" variant="ghost" onClick={list.clear} />
            </Show>
          </div>
        </div>
      </div>

      <div class="flex flex-col gap-8 max-w-[720px] mx-auto w-full">
        <Show
          when={!list.grouped.loading}
          fallback={
            <ListLoadingState label={`${language.t("common.loading")}${language.t("common.loading.ellipsis")}`} />
          }
        >
          <Show
            when={list.flat().length > 0}
            fallback={<ListEmptyState message={language.t("dialog.model.empty")} filter={list.filter()} />}
          >
            <For each={list.grouped.latest}>
              {(group) => (
                <div class="flex flex-col gap-1">
                  <div class="flex items-center gap-2 pb-2">
                    <ProviderIcon id={group.category as IconName} class="size-5 shrink-0 icon-strong-base" />
                    <span class="text-14-medium text-text-strong">{group.items[0].provider.name}</span>
                  </div>
                  <div class="bg-surface-raised-base px-4 rounded-lg">
                    <For each={group.items}>
                      {(item) => {
                        const key: ModelKey = { providerID: item.provider.id, modelID: item.id }
                        const pricing = () => models.pricing.get(key)
                        const [editing, setEditing] = createSignal(false)
                        const hasPricing = () => {
                          const p = pricing()
                          return p && (p.input > 0 || p.output > 0)
                        }
                        const pricingLabel = () => {
                          const p = pricing()
                          if (!p || (!p.input && !p.output)) return ""
                          return `¥${p.input} / ¥${p.output}`
                        }
                        let inputRef: HTMLInputElement | undefined
                        let outputRef: HTMLInputElement | undefined
                        const save = () => {
                          const inp = parseFloat(inputRef?.value ?? "")
                          const out = parseFloat(outputRef?.value ?? "")
                          if ((!inp || inp <= 0) && (!out || out <= 0)) {
                            models.pricing.set(key, undefined)
                          } else {
                            models.pricing.set(key, { input: inp || 0, output: out || 0 })
                          }
                          setEditing(false)
                        }
                        return (
                          <div class="flex flex-col py-3 border-b border-border-weak-base last:border-none">
                            <div class="flex flex-wrap items-center justify-between gap-4">
                              <div class="min-w-0 flex items-center gap-2">
                                <span class="text-14-regular text-text-strong truncate block">{item.name}</span>
                                <Show when={hasPricing() && !editing()}>
                                  <span class="text-11-regular text-text-weaker">{pricingLabel()}</span>
                                </Show>
                              </div>
                              <div class="flex items-center gap-2 flex-shrink-0">
                                <button
                                  type="button"
                                  class="text-11-regular px-1.5 py-0.5 rounded transition-colors cursor-pointer"
                                  classList={{
                                    "text-text-interactive-base bg-surface-brand-base/10": editing(),
                                    "text-text-weaker hover:text-text-base hover:bg-surface-base-hover": !editing(),
                                  }}
                                  onClick={() => setEditing(!editing())}
                                  title="设置价格 ($/M Tokens)"
                                >
                                  <Icon name="pencil-line" size="small" />
                                </button>
                                <Switch
                                  checked={models.visible(key)}
                                  onChange={(checked) => {
                                    models.setVisibility(key, checked)
                                  }}
                                  hideLabel
                                >
                                  {item.name}
                                </Switch>
                              </div>
                            </div>
                            <Show when={editing()}>
                              <div class="flex items-center gap-3 mt-2 pl-1">
                                <div class="flex items-center gap-1.5">
                                  <span class="text-11-regular text-text-weaker whitespace-nowrap">输入 $/M</span>
                                  <input
                                    ref={inputRef}
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={pricing()?.input ?? ""}
                                    placeholder="0.00"
                                    class="w-20 h-7 px-2 rounded bg-surface-base border border-border-base text-12-regular text-text-strong focus:outline-none focus:border-border-strong"
                                    onKeyDown={(e) => { if (e.key === "Enter") save() }}
                                  />
                                </div>
                                <div class="flex items-center gap-1.5">
                                  <span class="text-11-regular text-text-weaker whitespace-nowrap">输出 $/M</span>
                                  <input
                                    ref={outputRef}
                                    type="number"
                                    step="0.01"
                                    min="0"
                                    value={pricing()?.output ?? ""}
                                    placeholder="0.00"
                                    class="w-20 h-7 px-2 rounded bg-surface-base border border-border-base text-12-regular text-text-strong focus:outline-none focus:border-border-strong"
                                    onKeyDown={(e) => { if (e.key === "Enter") save() }}
                                  />
                                </div>
                                <button
                                  type="button"
                                  class="text-11-medium px-2 py-1 rounded bg-surface-brand-base text-text-invert-strong hover:bg-surface-brand-base-hover transition-colors cursor-pointer"
                                  onClick={save}
                                >
                                  保存
                                </button>
                              </div>
                            </Show>
                          </div>
                        )
                      }}
                    </For>
                  </div>
                </div>
              )}
            </For>
          </Show>
        </Show>
      </div>
    </div>
  )
}
