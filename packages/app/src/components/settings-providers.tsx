import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { ProviderIcon } from "@hivehack-io/ui/provider-icon"
import { Tag } from "@hivehack-io/ui/tag"
import { Switch } from "@hivehack-io/ui/switch"
import { Icon } from "@hivehack-io/ui/icon"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { TextField } from "@hivehack-io/ui/text-field"
import { useFilteredList } from "@hivehack-io/ui/hooks"
import { showToast } from "@hivehack-io/ui/toast"
import { iconNames, type IconName } from "@hivehack-io/ui/icons/provider"
import { popularProviders, useProviders } from "@/hooks/use-providers"
import { createMemo, createSignal, type Component, For, Show } from "solid-js"
import { useLanguage } from "@/context/language"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useModels, type ModelKey } from "@/context/models"
import { DialogCustomProvider } from "./dialog-custom-provider"

type ModelItem = ReturnType<ReturnType<typeof useModels>["list"]>[number]

type ProviderSource = "env" | "api" | "config" | "custom"
type ProviderItem = ReturnType<ReturnType<typeof useProviders>["connected"]>[number] & { key?: string }

export const SettingsProviders: Component = () => {
  const dialog = useDialog()
  const language = useLanguage()
  const globalSDK = useGlobalSDK()
  const globalSync = useGlobalSync()
  const providers = useProviders()
  const models = useModels()

  const icon = (id: string): IconName => {
    if (iconNames.includes(id as IconName)) return id as IconName
    return "synthetic"
  }

  const connected = createMemo(() => {
    return providers
      .connected()
      .filter((p) => p.id !== "hivehack" || Object.values(p.models).find((m) => m.cost?.input))
  })

  const source = (item: ProviderItem): ProviderSource | undefined => {
    if (!("source" in item)) return
    const value = item.source
    if (value === "env" || value === "api" || value === "config" || value === "custom") return value
    return
  }

  const type = (item: ProviderItem) => {
    const current = source(item)
    if (current === "env") return language.t("settings.providers.tag.environment")
    if (current === "api") return language.t("provider.connect.method.apiKey")
    if (current === "config") {
      if (isConfigCustom(item.id)) return language.t("settings.providers.tag.custom")
      return language.t("settings.providers.tag.config")
    }
    if (current === "custom") return language.t("settings.providers.tag.custom")
    return language.t("settings.providers.tag.other")
  }

  const canDisconnect = (item: ProviderItem) => source(item) !== "env"

  const isConfigCustom = (providerID: string) => {
    const provider = globalSync.data.config.provider?.[providerID]
    if (!provider) return false
    if (provider.npm !== "@ai-sdk/openai-compatible") return false
    if (!provider.models || Object.keys(provider.models).length === 0) return false
    return true
  }

  const isLocalProvider = (providerID: string) => providerID === "ollama"

  const canEdit = (item: ProviderItem) => {
    const s = source(item)
    return s === "custom" || (s === "config" && isConfigCustom(item.id)) || isLocalProvider(item.id)
  }

  const configuredModel = createMemo<ModelKey | undefined>(() => {
    const value = globalSync.data.config.model
    if (!value) return
    const index = value.indexOf("/")
    if (index <= 0) return
    return { providerID: value.slice(0, index), modelID: value.slice(index + 1) }
  })

  const isDefaultModel = (key: ModelKey) => {
    const current = configuredModel()
    return current?.providerID === key.providerID && current.modelID === key.modelID
  }

  const defaultModelLabel = createMemo(() => {
    const key = configuredModel()
    if (!key) return "未设置"
    const model = models.find(key)
    const provider = providers.all().find((item) => item.id === key.providerID)
    return `${provider?.name ?? key.providerID} / ${model?.name ?? key.modelID}`
  })

  const setDefaultModel = async (key: ModelKey, name: string) => {
    const before = globalSync.data.config.model
    const visible = models.visible(key)
    const next = `${key.providerID}/${key.modelID}`
    globalSync.set("config", "model", next)
    models.setVisibility(key, true)
    await globalSync
      .updateConfig({ model: next })
      .then(() => {
        showToast({
          variant: "success",
          icon: "circle-check",
          title: "默认模型已更新",
          description: name,
        })
      })
      .catch((err: unknown) => {
        globalSync.set("config", "model", before)
        models.setVisibility(key, visible)
        const message = err instanceof Error ? err.message : String(err)
        showToast({ title: language.t("common.requestFailed"), description: message })
      })
  }

  const editInitial = (item: ProviderItem) => {
    const cfg = globalSync.data.config.provider?.[item.id]
    const baseURL = (cfg?.options as { baseURL?: string } | undefined)?.baseURL ?? ""
    const proxy = (cfg?.options as { proxy?: string } | undefined)?.proxy ?? ""
    const rawHeaders = (cfg?.options as { headers?: Record<string, string> } | undefined)?.headers ?? {}
    const headers = Object.entries(rawHeaders).map(([k, v]) => ({ key: k, value: v }))
    const customModels = cfg?.models ? Object.keys(cfg.models).filter((k) => k !== "default").join("\n") : ""

    if (!cfg && isLocalProvider(item.id)) {
      const model = Object.values(item.models)[0]
      return {
        providerID: item.id,
        name: item.name,
        baseURL: model?.provider?.api ?? "",
        apiKey: item.key ?? "",
        proxy: "",
        headers: [],
        customModels: Object.keys(item.models).join("\n"),
      }
    }

    return { providerID: item.id, name: item.name, baseURL, apiKey: item.key ?? "", proxy, headers, customModels }
  }

  const disableProvider = async (providerID: string, name: string) => {
    const before = globalSync.data.config.disabled_providers ?? []
    const next = before.includes(providerID) ? before : [...before, providerID]
    globalSync.set("config", "disabled_providers", next)

    await globalSync
      .updateConfig({ disabled_providers: next })
      .then(() => {
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("provider.disconnect.toast.disconnected.title", { provider: name }),
          description: language.t("provider.disconnect.toast.disconnected.description", { provider: name }),
        })
      })
      .catch((err: unknown) => {
        globalSync.set("config", "disabled_providers", before)
        const message = err instanceof Error ? err.message : String(err)
        showToast({ title: language.t("common.requestFailed"), description: message })
      })
  }

  const disconnect = async (providerID: string, name: string) => {
    if (isConfigCustom(providerID)) {
      await globalSDK.client.auth.remove({ providerID }).catch(() => undefined)
      await disableProvider(providerID, name)
      return
    }
    await globalSDK.client.auth
      .remove({ providerID })
      .then(async () => {
        await globalSDK.client.global.dispose()
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("provider.disconnect.toast.disconnected.title", { provider: name }),
          description: language.t("provider.disconnect.toast.disconnected.description", { provider: name }),
        })
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        showToast({ title: language.t("common.requestFailed"), description: message })
      })
  }

  // ----- Models management (merged from settings-models) -----
  const modelList = useFilteredList<ModelItem>({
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
        <div class="flex flex-col gap-1 pt-6 pb-6 max-w-[720px] mx-auto w-full">
          <h2 class="text-16-medium text-text-strong">{language.t("settings.providers.title")}</h2>
          <p class="text-12-regular text-text-weak">管理自定义提供商与可用模型</p>
        </div>
      </div>

      <div class="flex flex-col gap-10 max-w-[720px] mx-auto w-full">
        {/* ===== Section 1: Connected providers ===== */}
        <div class="flex flex-col gap-1" data-component="connected-providers-section">
          <h3 class="text-14-medium text-text-strong pb-2">{language.t("settings.providers.section.connected")}</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <Show
              when={connected().length > 0}
              fallback={
                <div class="py-4 text-14-regular text-text-weak">
                  {language.t("settings.providers.connected.empty")}
                </div>
              }
            >
              <For each={connected()}>
                {(item) => (
                  <div class="group flex flex-wrap items-center justify-between gap-4 min-h-16 py-3 border-b border-border-weak-base last:border-none">
                    <div class="flex items-center gap-3 min-w-0">
                      <ProviderIcon id={icon(item.id)} class="size-5 shrink-0 icon-strong-base" />
                      <span class="text-14-medium text-text-strong truncate">{item.name}</span>
                      <Tag>{type(item)}</Tag>
                    </div>
                    <Show
                      when={canDisconnect(item)}
                      fallback={
                        <span class="text-14-regular text-text-base opacity-0 group-hover:opacity-100 transition-opacity duration-200 pr-3 cursor-default">
                          Connected from your environment variables
                        </span>
                      }
                    >
                      <div class="flex items-center gap-2">
                        <Show when={canEdit(item)}>
                          <Button
                            size="large"
                            variant="ghost"
                            onClick={() => dialog.show(() => <DialogCustomProvider back="close" initial={editInitial(item)} />)}
                          >
                            编辑
                          </Button>
                        </Show>
                        <Button size="large" variant="ghost" onClick={() => void disconnect(item.id, item.name)}>
                          {language.t("common.disconnect")}
                        </Button>
                      </div>
                    </Show>
                  </div>
                )}
              </For>
            </Show>
          </div>
        </div>

        {/* ===== Section 2: Add custom provider ===== */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">添加提供商</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <div
              class="flex items-center justify-between gap-4 min-h-16 flex-wrap py-3"
              data-component="custom-provider-section"
            >
              <div class="flex flex-col min-w-0">
                <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <ProviderIcon id={icon("synthetic")} class="size-5 shrink-0 icon-strong-base" />
                  <span class="text-14-medium text-text-strong">自定义提供商</span>
                  <Tag>{language.t("settings.providers.tag.custom")}</Tag>
                </div>
                <span class="text-12-regular text-text-weak pl-8">通过 Base URL 添加任意 OpenAI 兼容提供商</span>
              </div>
              <Button
                size="large"
                variant="secondary"
                icon="plus-small"
                onClick={() => {
                  dialog.show(() => <DialogCustomProvider back="close" />)
                }}
              >
                {language.t("common.connect")}
              </Button>
            </div>
          </div>
        </div>

        {/* ===== Section 3: Models management (merged from /models tab) ===== */}
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between pb-2">
            <h3 class="text-14-medium text-text-strong">{language.t("settings.models.title")}</h3>
          </div>
          <div class="bg-surface-raised-base px-4 rounded-lg mb-3">
            <div class="flex flex-wrap items-center justify-between gap-4 min-h-14 py-3">
              <div class="min-w-0 flex flex-col gap-1">
                <span class="text-14-medium text-text-strong">默认模型</span>
                <span class="text-12-regular text-text-weak truncate">{defaultModelLabel()}</span>
              </div>
              <Tag>用于新对话</Tag>
            </div>
          </div>
          <div class="flex items-center gap-2 px-3 h-9 rounded-lg bg-surface-base mb-3">
            <Icon name="magnifying-glass" class="text-icon-weak-base flex-shrink-0" />
            <TextField
              variant="ghost"
              type="text"
              value={modelList.filter()}
              onChange={modelList.onInput}
              placeholder={language.t("dialog.model.search.placeholder")}
              spellcheck={false}
              autocorrect="off"
              autocomplete="off"
              autocapitalize="off"
              class="flex-1"
            />
            <Show when={modelList.filter()}>
              <IconButton icon="circle-x" variant="ghost" onClick={modelList.clear} />
            </Show>
          </div>

          <Show
            when={!modelList.grouped.loading}
            fallback={
              <div class="flex flex-col items-center justify-center py-12 text-center">
                <span class="text-14-regular text-text-weak">
                  {`${language.t("common.loading")}${language.t("common.loading.ellipsis")}`}
                </span>
              </div>
            }
          >
            <Show
              when={modelList.flat().length > 0}
              fallback={
                <div class="flex flex-col items-center justify-center py-12 text-center">
                  <span class="text-14-regular text-text-weak">{language.t("dialog.model.empty")}</span>
                  <Show when={modelList.filter()}>
                    <span class="text-14-regular text-text-strong mt-1">&quot;{modelList.filter()}&quot;</span>
                  </Show>
                </div>
              }
            >
              <div class="flex flex-col gap-6">
                <For each={modelList.grouped.latest}>
                  {(group) => (
                    <div class="flex flex-col gap-1">
                      <div class="flex items-center gap-2 pb-2">
                        <ProviderIcon id={group.category as IconName} class="size-5 shrink-0 icon-strong-base" />
                        <span class="text-14-medium text-text-strong">{group.items[0].provider.name}</span>
                        <span class="text-11-regular text-text-weaker tabular-nums">{group.items.length}</span>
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
                              return `$${p.input} / $${p.output}`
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
                                    <Show when={isDefaultModel(key)}>
                                      <Tag>默认</Tag>
                                    </Show>
                                    <Show when={hasPricing() && !editing()}>
                                      <span class="text-11-regular text-text-weaker">{pricingLabel()}</span>
                                    </Show>
                                  </div>
                                  <div class="flex items-center gap-2 flex-shrink-0">
                                    <button
                                      type="button"
                                      class="text-11-regular px-2 py-1 rounded transition-colors cursor-pointer"
                                      classList={{
                                        "text-text-interactive-base bg-surface-brand-base/10": isDefaultModel(key),
                                        "text-text-weaker hover:text-text-base hover:bg-surface-base-hover": !isDefaultModel(key),
                                      }}
                                      onClick={() => void setDefaultModel(key, item.name)}
                                      title="设为默认模型"
                                    >
                                      {isDefaultModel(key) ? "默认" : "设为默认"}
                                    </button>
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
              </div>
            </Show>
          </Show>
        </div>
      </div>
    </div>
  )
}
