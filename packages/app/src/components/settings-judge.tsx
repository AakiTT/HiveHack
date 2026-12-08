import { Component, For, Show, createEffect, createMemo, createResource, createSignal } from "solid-js"
import { Switch } from "@hivehack-io/ui/switch"
import { TextField } from "@hivehack-io/ui/text-field"
import { Button } from "@hivehack-io/ui/button"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { useModels } from "@/context/models"
import { useProviders } from "@/hooks/use-providers"
import { authHeaders } from "@/utils/server"

type JudgeStats = { total: number; allow: number; block: number; ok: number; error: number }
const EMPTY_STATS: JudgeStats = { total: 0, allow: 0, block: 0, ok: 0, error: 0 }

type JudgeDecision = {
  id: string
  tool: string
  args: Record<string, unknown>
  verdict: "allow" | "block"
  reason: string
  outcome: "ok" | "error"
  model: string
  provider_id: string
  session_id: string | null
  time_created: number
  time_updated: number
}

type JudgeConfig = {
  enabled?: boolean
  model?: string
  prompt?: string
  timeout?: number
  fail_open?: boolean
  tools?: string[]
  exclude?: string[]
}

const TIME_OPTIONS = [
  { value: 8000, label: "8 秒" },
  { value: 15000, label: "15 秒" },
  { value: 30000, label: "30 秒" },
]

/** One-line summary of what was actually called (the key argument(s)). */
const callSummary = (args: Record<string, unknown>): string => {
  const priority = ["command", "url", "path", "prompt", "query", "method", "content", "body", "text"]
  const parts: string[] = []
  for (const k of priority) {
    const v = args[k]
    if (v === undefined || v === null) continue
    const s = typeof v === "string" ? v : JSON.stringify(v)
    parts.push(k + ": " + s)
    if (parts.length >= 2) break
  }
  if (parts.length === 0) {
    for (const [k, v] of Object.entries(args)) {
      const s = typeof v === "string" ? v : JSON.stringify(v)
      parts.push(k + ": " + s)
      if (parts.length >= 2) break
    }
  }
  const text = parts.join("   ")
  return text.length > 160 ? text.slice(0, 157) + "…" : text
}

const formatTime = (ms: number | string): string => {
  const n = Number(ms)
  if (!n || Number.isNaN(n)) return ""
  try {
    return new Date(n).toLocaleString()
  } catch {
    return ""
  }
}

const SettingsRow: Component<{ title: string; description?: string; children: any }> = (props) => {
  return (
    <div class="flex flex-wrap items-center justify-between gap-4 py-3 border-b border-border-weak-base last:border-none">
      <div class="flex flex-col gap-0.5 min-w-0">
        <span class="text-14-medium text-text-strong">{props.title}</span>
        <Show when={props.description}>
          <span class="text-12-regular text-text-weak">{props.description}</span>
        </Show>
      </div>
      <div class="flex-shrink-0">{props.children}</div>
    </div>
  )
}

/** Confirmation dialog for wiping the judge decision history. */
const DialogClearJudgeHistory: Component<{ total: number; onConfirm: () => Promise<void> }> = (props) => {
  const dialog = useDialog()
  const language = useLanguage()
  const [busy, setBusy] = createSignal(false)

  return (
    <Dialog
      title={language.t("settings.judge.clear.title")}
      description={language.t("settings.judge.clear.description", { count: props.total })}
    >
      <div class="flex justify-end gap-2 p-3 min-w-[380px]">
        <Button variant="ghost" onClick={() => dialog.close()}>
          {language.t("common.cancel")}
        </Button>
        <Button
          variant="primary"
          disabled={busy()}
          onClick={async () => {
            setBusy(true)
            try {
              await props.onConfirm()
              dialog.close()
            } finally {
              setBusy(false)
            }
          }}
        >
          {language.t("settings.judge.clear.confirm")}
        </Button>
      </div>
    </Dialog>
  )
}

export const SettingsJudge: Component = () => {
  const language = useLanguage()
  const sdk = useGlobalSDK()
  const server = useServer()
  const dialog = useDialog()

  const [globalConfig, { refetch: refetchConfig }] = createResource(async () => {
    const res = await sdk.client.global.config.get().catch(() => null)
    return (res?.data ?? {}) as Record<string, unknown>
  })

  const judgeConfig = createMemo(() => (globalConfig()?.llm_judge ?? {}) as JudgeConfig)
  const enabled = createMemo(() => judgeConfig().enabled ?? false)
  const currentModel = createMemo(() => judgeConfig().model ?? "")
  const failOpen = createMemo(() => judgeConfig().fail_open ?? true)
  const currentTimeout = createMemo(() => judgeConfig().timeout ?? 8000)

  const saveConfig = async (patch: JudgeConfig) => {
    try {
      // llm_judge is newer than the generated SDK Config type, hence the cast.
      const config = { llm_judge: { ...judgeConfig(), ...patch } } as never
      await sdk.client.global.config.update({ config })
      await refetchConfig()
    } catch (err) {
      showToast({
        variant: "error",
        title: language.t("settings.judge.save.error"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  // ---- model picker: two-level (provider → its configured models) ----
  // Data comes from the same sources as the model settings page:
  // useProviders().connected() lists only providers the user has configured,
  // and useModels().list() enumerates each connected provider's models.
  const { connected, default: providerDefaults } = useProviders()
  const models = useModels()

  const currentProviderID = createMemo(() => {
    const model = currentModel()
    if (!model) return ""
    return model.split("/")[0]!
  })
  const currentModelID = createMemo(() => {
    const model = currentModel()
    if (!model) return ""
    return model.split("/").slice(1).join("/")
  })

  const providerModels = createMemo(() =>
    models
      .list()
      .filter((m) => m.provider.id === currentProviderID())
      .map((m) => ({ id: m.id, name: m.name })),
  )

  const defaultModelFor = (providerID: string): string | undefined => {
    const fromDefault = providerDefaults()[providerID]
    if (fromDefault) return fromDefault
    return models
      .list()
      .find((m) => m.provider.id === providerID)?.id
  }

  const selectProvider = async (providerID: string) => {
    if (!providerID) {
      // Store "" rather than undefined: the config merge skips undefined
      // values, so the previously selected model would stick. The backend
      // treats an empty model the same as unset (falls back to small_model).
      await saveConfig({ model: "" })
      return
    }
    const modelID = defaultModelFor(providerID)
    if (!modelID) {
      showToast({
        variant: "error",
        title: language.t("settings.judge.save.error"),
        description: language.t("settings.judge.row.model.empty"),
      })
      return
    }
    await saveConfig({ model: `${providerID}/${modelID}` })
  }

  const selectModel = async (modelID: string) => {
    const providerID = currentProviderID()
    if (!providerID || !modelID) return
    await saveConfig({ model: `${providerID}/${modelID}` })
  }

  // Solid assigns select.value only when the bound memo changes. The provider
  // list loads asynchronously, so the assignment can happen before the matching
  // <option> exists — the select then silently falls back to the first option
  // ("auto") and never retries. Replay the assignment whenever either the
  // stored value or the option list settles.
  let providerSelect!: HTMLSelectElement
  let modelSelect!: HTMLSelectElement
  createEffect(() => {
    const pid = currentProviderID()
    void connected().map((p) => p.id)
    queueMicrotask(() => {
      if (providerSelect && providerSelect.value !== pid) providerSelect.value = pid
    })
  })
  createEffect(() => {
    const mid = currentModelID()
    void providerModels().map((m) => m.id)
    queueMicrotask(() => {
      if (modelSelect && modelSelect.value !== mid) modelSelect.value = mid
    })
  })

  // ---- judge rules (custom gatekeeper prompt) ----
  // An empty stored prompt means "use the built-in default" (the backend
  // treats "" as unset), which keeps the toggle in sync without needing to
  // delete keys from the config file.
  const customRule = createMemo(() => !!judgeConfig().prompt)
  const [ruleDraft, setRuleDraft] = createSignal("")
  const [ruleSaving, setRuleSaving] = createSignal(false)
  const [defaultPrompt, setDefaultPrompt] = createSignal("")

  const loadDefaultPrompt = async (): Promise<string> => {
    try {
      const res = await fetch(`${server.url}/judge/prompt`, { headers: authHeaders(server) })
      if (!res.ok) return ""
      const d = (await res.json()) as { prompt?: string }
      return d.prompt ?? ""
    } catch {
      return ""
    }
  }
  void loadDefaultPrompt().then(setDefaultPrompt)

  const toggleCustomRule = async (checked: boolean) => {
    if (checked) {
      const start = judgeConfig().prompt || defaultPrompt()
      setRuleDraft(start)
      await saveConfig({ prompt: start })
    } else {
      setRuleDraft("")
      await saveConfig({ prompt: "" })
    }
  }

  const saveRule = async () => {
    setRuleSaving(true)
    try {
      await saveConfig({ prompt: ruleDraft().trim() })
      showToast({ variant: "success", title: language.t("settings.judge.rule.saved") })
    } finally {
      setRuleSaving(false)
    }
  }

  const resetRule = async () => {
    setRuleDraft("")
    await saveConfig({ prompt: "" })
  }

  // ---- exempt tools (llm_judge.exclude, comma-separated wildcards) ----
  const [excludeDraft, setExcludeDraft] = createSignal("")
  createEffect(() => {
    setExcludeDraft((judgeConfig().exclude ?? []).join(", "))
  })
  const saveExclude = async () => {
    const items = excludeDraft()
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
    await saveConfig({ exclude: items })
  }

  // ---- stats + history (fetched directly from the server) ----
  const [stats, { refetch: refetchStats }] = createResource<JudgeStats>(async () => {
    try {
      const res = await fetch(`${server.url}/judge/stats`, { headers: authHeaders(server) })
      if (!res.ok) return EMPTY_STATS
      const d = (await res.json()) as JudgeStats
      return {
        total: Number(d.total) || 0,
        allow: Number(d.allow) || 0,
        block: Number(d.block) || 0,
        ok: Number(d.ok) || 0,
        error: Number(d.error) || 0,
      }
    } catch {
      return EMPTY_STATS
    }
  }, { initialValue: EMPTY_STATS })

  const [verdictFilter, setVerdictFilter] = createSignal<"" | "allow" | "block">("")
  const [toolFilter, setToolFilter] = createSignal("")
  const [searchFilter, setSearchFilter] = createSignal("")
  const [expandedId, setExpandedId] = createSignal<string | undefined>(undefined)

  const filters = createMemo(() => ({
    verdict: verdictFilter(),
    tool: toolFilter().trim(),
    search: searchFilter().trim(),
  }))

  const [list, { refetch: refetchList }] = createResource(
    filters,
    async (f): Promise<JudgeDecision[]> => {
      try {
        const params = new URLSearchParams()
        if (f.verdict) params.set("verdict", f.verdict)
        if (f.tool) params.set("tool", f.tool)
        if (f.search) params.set("search", f.search)
        params.set("limit", "100")
        const res = await fetch(`${server.url}/judge?${params.toString()}`, { headers: authHeaders(server) })
        if (!res.ok) return []
        const data = (await res.json()) as { data?: JudgeDecision[] }
        return data.data ?? []
      } catch {
        return []
      }
    },
    { initialValue: [] },
  )

  const refresh = () => {
    void refetchStats()
    void refetchList()
    void refetchConfig()
  }

  const clearHistory = async () => {
    try {
      const res = await fetch(`${server.url}/judge`, { method: "DELETE", headers: authHeaders(server) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      showToast({ variant: "success", title: language.t("settings.judge.clear.done") })
      refresh()
    } catch (err) {
      showToast({
        variant: "error",
        title: language.t("common.requestFailed"),
        description: err instanceof Error ? err.message : String(err),
      })
    }
  }

  const confirmClearHistory = () => {
    dialog.show(() => <DialogClearJudgeHistory total={stats().total} onConfirm={clearHistory} />)
  }

  const healthPct = createMemo(() => {
    const s = stats()
    if (!s.total) return 0
    return Math.round((s.ok / s.total) * 100)
  })
  const blockPct = createMemo(() => {
    const s = stats()
    if (!s.total) return 0
    return Math.round((s.block / s.total) * 100)
  })

  const StatCard = (props: { label: string; value: number | string; tone?: "ok" | "block" }) => (
    <div class="flex flex-col gap-0.5 px-3 py-2.5 rounded-lg bg-surface-raised-base border border-border-weak-base">
      <span
        class="text-20-medium leading-tight"
        classList={{ "text-text-success-base": props.tone === "ok", "text-text-critical-base": props.tone === "block" }}
      >
        {props.value}
      </span>
      <span class="text-11-regular text-text-weak">{props.label}</span>
    </div>
  )

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10 sm:pb-10">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex flex-col gap-1 pt-6 pb-8">
          <h2 class="text-16-medium text-text-strong">{language.t("settings.judge.title")}</h2>
        </div>
      </div>

      <div class="flex flex-col gap-8 w-full">
        {/* ---- Configuration ---- */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">{language.t("settings.judge.section.config")}</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title={language.t("settings.judge.row.enabled.title")}
              description={language.t("settings.judge.row.enabled.description")}
            >
              <div data-action="settings-judge-enabled">
                <Switch checked={enabled()} onChange={(checked) => void saveConfig({ enabled: checked })} />
              </div>
            </SettingsRow>

            <SettingsRow
              title={language.t("settings.judge.row.model.title")}
              description={language.t("settings.judge.row.model.description")}
            >
              <div class="flex items-center gap-2">
                <select
                  ref={providerSelect}
                  data-action="settings-judge-provider"
                  value={currentProviderID()}
                  onChange={(e) => void selectProvider(e.currentTarget.value)}
                  class="max-w-[200px] px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
                >
                  <option value="">{language.t("settings.judge.row.model.auto")}</option>
                  <For each={connected()}>
                    {(p) => <option value={p.id}>{p.name ?? p.id}</option>}
                  </For>
                  {/* Keep the stored selection visible even if it is not in the
                      connected list (e.g. provider since disconnected). */}
                  <Show when={currentProviderID() && !connected().some((p) => p.id === currentProviderID())}>
                    <option value={currentProviderID()}>{currentProviderID()}</option>
                  </Show>
                </select>
                <select
                  ref={modelSelect}
                  data-action="settings-judge-model"
                  value={currentModelID()}
                  disabled={!currentProviderID()}
                  onChange={(e) => void selectModel(e.currentTarget.value)}
                  class="max-w-[220px] px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong disabled:opacity-50"
                >
                  <Show when={currentProviderID()} fallback={
                    <option value="">{language.t("settings.judge.row.model.pickFirst")}</option>
                  }>
                    <For each={providerModels()}>
                      {(m) => <option value={m.id}>{m.name || m.id}</option>}
                    </For>
                    <Show when={currentModelID() && !providerModels().some((m) => m.id === currentModelID())}>
                      <option value={currentModelID()}>{currentModelID()}</option>
                    </Show>
                  </Show>
                </select>
              </div>
            </SettingsRow>

            <SettingsRow
              title={language.t("settings.judge.row.failopen.title")}
              description={language.t("settings.judge.row.failopen.description")}
            >
              <div data-action="settings-judge-failopen">
                <Switch checked={failOpen()} onChange={(checked) => void saveConfig({ fail_open: checked })} />
              </div>
            </SettingsRow>

            <SettingsRow
              title={language.t("settings.judge.row.timeout.title")}
              description={language.t("settings.judge.row.timeout.description")}
            >
              <select
                data-action="settings-judge-timeout"
                value={String(currentTimeout())}
                onChange={(e) => void saveConfig({ timeout: Number(e.currentTarget.value) })}
                class="px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
              >
                <For each={TIME_OPTIONS}>{(t) => <option value={String(t.value)}>{t.label}</option>}</For>
              </select>
            </SettingsRow>
          </div>
        </div>

        {/* ---- Judge rules ---- */}
        <div class="flex flex-col gap-2">
          <h3 class="text-14-medium text-text-strong pb-2">{language.t("settings.judge.section.rules")}</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title={language.t("settings.judge.row.custom.title")}
              description={language.t("settings.judge.row.custom.description")}
            >
              <div data-action="settings-judge-custom-rule">
                <Switch checked={customRule()} onChange={(checked) => void toggleCustomRule(checked)} />
              </div>
            </SettingsRow>
          </div>

          <Show
            when={customRule()}
            fallback={
              <div class="px-4 py-3 rounded-lg bg-surface-raised-base border border-border-weak-base text-12-regular text-text-weak">
                {language.t("settings.judge.rule.defaultNotice")}
              </div>
            }
          >
            <div class="flex flex-col gap-2 px-4 py-3 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <textarea
                data-action="settings-judge-rule-editor"
                value={ruleDraft()}
                onInput={(e) => setRuleDraft(e.currentTarget.value)}
                rows={14}
                spellcheck={false}
                class="w-full p-3 rounded bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-12-regular font-mono text-text-strong resize-y"
                placeholder={language.t("settings.judge.rule.placeholder")}
              />
              <div class="flex flex-wrap items-center justify-between gap-2">
                <span class="text-11-regular text-text-weak">{language.t("settings.judge.rule.hint")}</span>
                <div class="flex items-center gap-2">
                  <span class="text-11-regular text-text-weak tabular-nums">
                    {language.t("settings.judge.rule.chars", { count: ruleDraft().length })}
                  </span>
                  <Button size="small" variant="ghost" onClick={() => void resetRule()}>
                    {language.t("settings.judge.rule.reset")}
                  </Button>
                  <Button size="small" variant="primary" disabled={ruleSaving()} onClick={() => void saveRule()}>
                    {language.t("settings.judge.rule.save")}
                  </Button>
                </div>
              </div>
            </div>
          </Show>

          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title={language.t("settings.judge.row.exclude.title")}
              description={language.t("settings.judge.row.exclude.description")}
            >
              <TextField
                data-action="settings-judge-exclude"
                value={excludeDraft()}
                onChange={setExcludeDraft}
                onBlur={() => void saveExclude()}
                placeholder="read, grep, *mcp_*"
                class="w-72"
              />
            </SettingsRow>
          </div>
        </div>

        {/* ---- Stats ---- */}
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between pb-2">
            <h3 class="text-14-medium text-text-strong">{language.t("settings.judge.section.stats")}</h3>
            <Button size="small" variant="secondary" onClick={refresh}>
              {language.t("settings.judge.action.refresh")}
            </Button>
          </div>
          <div class="grid grid-cols-2 sm:grid-cols-5 gap-2">
            <StatCard label={language.t("settings.judge.stats.total")} value={stats().total} />
            <StatCard label={language.t("settings.judge.stats.allow")} value={stats().allow} tone="ok" />
            <StatCard label={language.t("settings.judge.stats.block")} value={stats().block} tone="block" />
            <StatCard label={language.t("settings.judge.stats.health")} value={`${healthPct()}%`} />
            <StatCard label={language.t("settings.judge.stats.blockRate")} value={`${blockPct()}%`} />
          </div>
        </div>

        {/* ---- History ---- */}
        <div class="flex flex-col gap-1">
          <div class="flex items-center justify-between pb-2">
            <h3 class="text-14-medium text-text-strong">{language.t("settings.judge.section.history")}</h3>
            <Button size="small" variant="ghost" disabled={stats().total === 0} onClick={() => void confirmClearHistory()}>
              {language.t("settings.judge.action.clear")}
            </Button>
          </div>

          <div class="flex flex-wrap gap-2 mb-2">
            <select
              data-action="settings-judge-filter-verdict"
              value={verdictFilter()}
              onChange={(e) => setVerdictFilter(e.currentTarget.value as "" | "allow" | "block")}
              class="px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
            >
              <option value="">{language.t("settings.judge.filter.verdict.all")}</option>
              <option value="allow">{language.t("settings.judge.filter.verdict.allow")}</option>
              <option value="block">{language.t("settings.judge.filter.verdict.block")}</option>
            </select>
            <TextField
              data-action="settings-judge-filter-tool"
              value={toolFilter()}
              onChange={setToolFilter}
              placeholder={language.t("settings.judge.filter.toolPlaceholder")}
              class="w-44"
            />
            <TextField
              data-action="settings-judge-filter-search"
              value={searchFilter()}
              onChange={setSearchFilter}
              placeholder={language.t("settings.judge.filter.searchPlaceholder")}
              class="w-56"
            />
          </div>

          <div class="flex flex-col gap-1">
            <Show when={!list.loading} fallback={
              <div class="py-8 flex flex-col items-center justify-center gap-2 text-text-weak">
                <Spinner class="size-6" />
                <span class="text-13-regular">{language.t("settings.judge.history.loading")}</span>
              </div>
            }>
              <Show when={list().length > 0} fallback={
                <div class="py-8 text-center text-13-regular text-text-weak">
                  {language.t("settings.judge.history.empty")}
                </div>
              }>
                <For each={list()}>
                  {(row) => {
                    const open = () => expandedId() === row.id
                    return (
                      <div
                        class="flex flex-col rounded-lg bg-surface-raised-base border border-border-weak-base text-12-regular overflow-hidden"
                        data-verdict={row.verdict}
                        data-expanded={open()}
                        classList={{ "border-border-strong-base": open() }}
                      >
                        <div
                          class="flex items-center gap-2 px-3 py-2 cursor-pointer min-w-0"
                          onClick={() => setExpandedId(open() ? undefined : row.id)}
                        >
                          <span
                            class="flex-shrink-0 px-1.5 py-0.5 rounded text-10-medium font-semibold uppercase text-white"
                            classList={{
                              "bg-icon-critical-base": row.verdict === "block",
                              "bg-icon-success-base": row.verdict === "allow",
                            }}
                          >
                            {row.verdict === "block"
                              ? language.t("settings.judge.verdict.block")
                              : language.t("settings.judge.verdict.allow")}
                          </span>
                          <span class="flex-shrink-0 font-medium text-text-strong">{row.tool}</span>
                          <span class="flex-1 min-w-0 truncate opacity-80 font-mono">
                            {callSummary(row.args)}
                          </span>
                          <Show when={row.outcome === "error"}>
                            <span class="flex-shrink-0 text-10-medium font-semibold text-icon-critical-base">
                              {language.t("settings.judge.history.errorBadge")}
                            </span>
                          </Show>
                          <span class="flex-shrink-0 text-10-regular opacity-50">{formatTime(row.time_created)}</span>
                        </div>

                        <Show when={open()}>
                          <div class="flex flex-col gap-2 px-3 pb-3 pt-1 border-t border-border-weak-base">
                            <Show when={row.verdict === "block" && row.reason}>
                              <div class="text-12-regular text-text-critical-base">{row.reason}</div>
                            </Show>
                            <pre class="p-2 rounded bg-surface-inset-base text-11-regular font-mono overflow-x-auto text-text-strong">
                              {JSON.stringify(row.args, null, 2)}
                            </pre>
                            <div class="text-11-regular text-text-weak">
                              <Show when={row.model}>{row.model} · </Show>
                              {formatTime(row.time_created)}
                            </div>
                          </div>
                        </Show>
                      </div>
                    )
                  }}
                </For>
              </Show>
            </Show>
          </div>
        </div>
      </div>
    </div>
  )
}
