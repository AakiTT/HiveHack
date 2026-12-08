import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { Dialog } from "@hivehack-io/ui/dialog"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { ProviderIcon } from "@hivehack-io/ui/provider-icon"
import { Spinner } from "@hivehack-io/ui/spinner"
import { TextField } from "@hivehack-io/ui/text-field"
import { showToast } from "@hivehack-io/ui/toast"
import { For, Match, Switch as Cond, createSignal } from "solid-js"
import { createStore } from "solid-js/store"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLanguage } from "@/context/language"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"
import { DialogSelectProvider } from "./dialog-select-provider"

const PROVIDER_ID = /^[a-z0-9][a-z0-9-_]*$/
const OPENAI_COMPATIBLE = "@ai-sdk/openai-compatible"

// Accept "host:port" shorthand by defaulting to the http:// scheme.
function normalizeProxy(value: string) {
  const trimmed = value.trim()
  if (!trimmed) return ""
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`
}

type Translator = ReturnType<typeof useLanguage>["t"]

type HeaderRow = {
  key: string
  value: string
}

type FormState = {
  providerID: string
  name: string
  baseURL: string
  apiKey: string
  proxy: string
  headers: HeaderRow[]
  customModels: string
  saving: boolean
}

type FormErrors = {
  providerID: string | undefined
  name: string | undefined
  baseURL: string | undefined
  headers: Array<{ key?: string; value?: string }>
}

type ValidateArgs = {
  form: FormState
  t: Translator
  disabledProviders: string[]
  existingProviderIDs: Set<string>
  editingProviderID?: string
}

function validateCustomProvider(input: ValidateArgs) {
  const providerID = input.form.providerID.trim()
  const name = input.form.name.trim()
  const baseURL = input.form.baseURL.trim()
  const apiKey = input.form.apiKey.trim()
  const proxy = normalizeProxy(input.form.proxy)

  const env = apiKey.match(/^\{env:([^}]+)\}$/)?.[1]?.trim()
  const key = apiKey && !env ? apiKey : undefined

  const idError = !providerID
    ? input.t("provider.custom.error.providerID.required")
    : !PROVIDER_ID.test(providerID)
      ? input.t("provider.custom.error.providerID.format")
      : undefined

  const nameError = !name ? input.t("provider.custom.error.name.required") : undefined
  const urlError = !baseURL
    ? input.t("provider.custom.error.baseURL.required")
    : !/^https?:\/\//.test(baseURL)
      ? input.t("provider.custom.error.baseURL.format")
      : undefined

  const disabled = input.disabledProviders.includes(providerID)
  const existsError = idError
    ? undefined
    : input.existingProviderIDs.has(providerID) && !disabled && providerID !== input.editingProviderID
      ? input.t("provider.custom.error.providerID.exists")
      : undefined

  const seenHeaders = new Set<string>()
  const headerErrors = input.form.headers.map((h) => {
    const key = h.key.trim()
    const value = h.value.trim()

    if (!key && !value) return {}
    const keyError = !key
      ? input.t("provider.custom.error.required")
      : seenHeaders.has(key.toLowerCase())
        ? input.t("provider.custom.error.duplicate")
        : (() => {
            seenHeaders.add(key.toLowerCase())
            return undefined
          })()
    const valueError = !value ? input.t("provider.custom.error.required") : undefined
    return { key: keyError, value: valueError }
  })
  const headersValid = headerErrors.every((h) => !h.key && !h.value)
  const headers = Object.fromEntries(
    input.form.headers
      .map((h) => ({ key: h.key.trim(), value: h.value.trim() }))
      .filter((h) => !!h.key && !!h.value)
      .map((h) => [h.key, h.value]),
  )

  const errors: FormErrors = {
    providerID: idError ?? existsError,
    name: nameError,
    baseURL: urlError,
    headers: headerErrors,
  }

  const ok = !idError && !existsError && !nameError && !urlError && headersValid
  if (!ok) return { errors }

  const options = {
    baseURL,
    ...(proxy ? { proxy } : {}),
    ...(Object.keys(headers).length ? { headers } : {}),
  }

  return {
    errors,
    result: {
      providerID,
      name,
      key,
      config: {
        npm: OPENAI_COMPATIBLE,
        name,
        ...(env ? { env: [env] } : {}),
        options,
        models: {},
      },
    },
  }
}

type Props = {
  back?: "providers" | "close"
  initial?: {
    providerID: string
    name: string
    baseURL: string
    apiKey: string
    proxy: string
    headers: HeaderRow[]
    customModels: string
  }
}

export function DialogCustomProvider(props: Props) {
  const dialog = useDialog()
  const globalSync = useGlobalSync()
  const globalSDK = useGlobalSDK()
  const language = useLanguage()
  const server = useServer()

  const [form, setForm] = createStore<FormState>({
    providerID: props.initial?.providerID ?? "",
    name: props.initial?.name ?? "",
    baseURL: props.initial?.baseURL ?? "",
    apiKey: props.initial?.apiKey ?? "",
    proxy: props.initial?.proxy ?? "",
    headers: props.initial?.headers.length ? props.initial.headers : [{ key: "", value: "" }],
    customModels: props.initial?.customModels ?? "",
    saving: false,
  })

  const [errors, setErrors] = createStore<FormErrors>({
    providerID: undefined,
    name: undefined,
    baseURL: undefined,
    headers: [{}],
  })

  type TestState =
    | { kind: "idle" }
    | { kind: "testing" }
    | { kind: "success"; message: string }
    | { kind: "error"; message: string }
  const [testState, setTestState] = createSignal<TestState>({ kind: "idle" })
  const [discoveredModels, setDiscoveredModels] = createSignal<Record<string, { name: string }>>({})

  // Fetch /models via the backend proxy to avoid browser CORS restrictions.
  const fetchModels = async (_timeoutMs = 10_000): Promise<Record<string, { name: string }>> => {
    const baseURL = form.baseURL.trim()
    const apiKey = form.apiKey.trim()
    const envMatch = apiKey.match(/^\{env:([^}]+)\}$/)
    const key = apiKey && !envMatch ? apiKey : undefined

    const extraHeaders: Record<string, string> = {}
    for (const h of form.headers) {
      const k = h.key.trim()
      const v = h.value.trim()
      if (k && v) extraHeaders[k] = v
    }

    const res = await fetch(`${server.url}/provider/test-connection`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({ baseURL, apiKey: key, headers: extraHeaders, proxy: normalizeProxy(form.proxy) || undefined }),
    })
    const json = (await res.json()) as { ok: boolean; data?: unknown; error?: string }
    if (!json.ok) throw new Error(json.error ?? "连接失败")

    const data = json.data as { data?: Array<{ id?: string; name?: string }>; models?: Array<{ id?: string; name?: string }> } | null
    const list = (data?.data ?? data?.models ?? []).filter((m): m is { id: string; name?: string } => !!m?.id)
    const result: Record<string, { name: string }> = {}
    for (const m of list) {
      result[m.id] = { name: m.name ?? m.id }
    }
    return result
  }

  const testConnection = async () => {
    const baseURL = form.baseURL.trim()
    if (!baseURL) {
      setErrors("baseURL", language.t("provider.custom.error.baseURL.required"))
      return
    }
    if (!/^https?:\/\//.test(baseURL)) {
      setErrors("baseURL", language.t("provider.custom.error.baseURL.format"))
      return
    }

    setErrors("baseURL", undefined)
    setTestState({ kind: "testing" })

    try {
      const models = await fetchModels()
      setDiscoveredModels(models)
      const count = Object.keys(models).length
      setTestState({
        kind: "success",
        message: count > 0 ? `连接成功，发现 ${count} 个模型` : "连接成功（未返回模型列表）",
      })
    } catch (e) {
      const message =
        e instanceof DOMException && e.name === "AbortError"
          ? "请求超时（10s）"
          : e instanceof Error
            ? e.message
            : String(e)
      setTestState({ kind: "error", message })
    }
  }

  const goBack = () => {
    if (props.back === "close") {
      dialog.close()
      return
    }
    dialog.show(() => <DialogSelectProvider />)
  }

  const addHeader = () => {
    setForm("headers", (v) => [...v, { key: "", value: "" }])
    setErrors("headers", (v) => [...v, {}])
  }

  const removeHeader = (index: number) => {
    if (form.headers.length <= 1) return
    setForm("headers", (v) => v.filter((_, i) => i !== index))
    setErrors("headers", (v) => v.filter((_, i) => i !== index))
  }

  const validate = () => {
    const output = validateCustomProvider({
      form,
      t: language.t,
      disabledProviders: globalSync.data.config.disabled_providers ?? [],
      existingProviderIDs: new Set(globalSync.data.provider.all.map((p) => p.id)),
      editingProviderID: props.initial?.providerID,
    })
    setErrors(output.errors)
    return output.result
  }

  const save = async (e: SubmitEvent) => {
    e.preventDefault()
    if (form.saving) return

    const result = validate()
    if (!result) return

    setForm("saving", true)

    // Merge manually specified model IDs with discovered models
    const manualIDs = form.customModels
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean)
    const manualModels: Record<string, { name: string }> = {}
    for (const id of manualIDs) manualModels[id] = { name: id }

    // Backend filters out providers with empty `models`. If the user did not run
    // "测试连接" we discover models on the fly here. If discovery fails we still
    // save with a placeholder model so the provider stays visible.
    let models = { ...discoveredModels(), ...manualModels }
    if (Object.keys(models).length === 0) {
      models = await fetchModels(8_000).catch(() => ({}) as Record<string, { name: string }>)
      if (Object.keys(models).length === 0) {
        models = { default: { name: "default" } }
      }
      setDiscoveredModels(models)
    }
    result.config.models = models

    const disabledProviders = globalSync.data.config.disabled_providers ?? []
    const nextDisabled = disabledProviders.filter((id) => id !== result.providerID)

    const auth = result.key
      ? globalSDK.client.auth.set({
          providerID: result.providerID,
          auth: {
            type: "api",
            key: result.key,
          },
        })
      : Promise.resolve()

    auth
      .then(() =>
        globalSync.updateConfig({ provider: { [result.providerID]: result.config }, disabled_providers: nextDisabled }),
      )
      .then(() => {
        dialog.close()
        showToast({
          variant: "success",
          icon: "circle-check",
          title: language.t("provider.connect.toast.connected.title", { provider: result.name }),
          description: language.t("provider.connect.toast.connected.description", { provider: result.name }),
        })
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err)
        showToast({ title: language.t("common.requestFailed"), description: message })
      })
      .finally(() => {
        setForm("saving", false)
      })
  }

  return (
    <Dialog
      title={
        <IconButton
          tabIndex={-1}
          icon="arrow-left"
          variant="ghost"
          onClick={goBack}
          aria-label={language.t("common.goBack")}
        />
      }
      transition
    >
      <div class="flex justify-center w-full overflow-y-auto max-h-[60vh]"><div class="flex flex-col gap-6 px-2.5 pb-3 w-full max-w-[560px]">
        <div class="px-2.5 flex gap-4 items-center">
          <ProviderIcon id="synthetic" class="size-5 shrink-0 icon-strong-base" />
          <div class="text-16-medium text-text-strong">{props.initial ? "编辑提供商" : language.t("provider.custom.title")}</div>
        </div>

        <form onSubmit={save} class="px-2.5 pb-6 flex flex-col gap-6">
          <div class="flex flex-col gap-4">
            <TextField
              autofocus
              label={language.t("provider.custom.field.providerID.label")}
              placeholder={language.t("provider.custom.field.providerID.placeholder")}
              description={language.t("provider.custom.field.providerID.description")}
              value={form.providerID}
              onChange={(v) => setForm("providerID", v)}
              validationState={errors.providerID ? "invalid" : undefined}
              error={errors.providerID}
              disabled={!!props.initial}
            />
            <TextField
              label={language.t("provider.custom.field.name.label")}
              placeholder={language.t("provider.custom.field.name.placeholder")}
              value={form.name}
              onChange={(v) => setForm("name", v)}
              validationState={errors.name ? "invalid" : undefined}
              error={errors.name}
            />
            <TextField
              label={language.t("provider.custom.field.baseURL.label")}
              placeholder={language.t("provider.custom.field.baseURL.placeholder")}
              value={form.baseURL}
              onChange={(v) => setForm("baseURL", v)}
              validationState={errors.baseURL ? "invalid" : undefined}
              error={errors.baseURL}
            />
            <TextField
              label={language.t("provider.custom.field.apiKey.label")}
              placeholder={language.t("provider.custom.field.apiKey.placeholder")}
              description={language.t("provider.custom.field.apiKey.description")}
              value={form.apiKey}
              onChange={(v) => setForm("apiKey", v)}
            />
            <TextField
              label={language.t("provider.custom.field.proxy.label")}
              placeholder={language.t("provider.custom.field.proxy.placeholder")}
              description={language.t("provider.custom.field.proxy.description")}
              value={form.proxy}
              onChange={(v) => setForm("proxy", v)}
            />
          </div>

          <div class="flex flex-col gap-2">
            <label class="text-12-medium text-text-weak">模型 ID（可选）</label>
            <textarea
              class="w-full min-h-[72px] px-3 py-2 rounded-md bg-surface-base border border-border-base text-13-regular text-text-strong placeholder:text-text-weaker resize-y focus:outline-none focus:border-border-strong"
              placeholder="每行一个模型 ID，或用逗号分隔。留空则自动发现。"
              value={form.customModels}
              onInput={(e) => setForm("customModels", e.currentTarget.value)}
              spellcheck={false}
              autocomplete="off"
            />
            <span class="text-11-regular text-text-weaker">手动指定模型 ID，将与自动发现的模型合并</span>
          </div>

          <div class="flex flex-col gap-3">
            <label class="text-12-medium text-text-weak">{language.t("provider.custom.headers.label")}</label>
            <For each={form.headers}>
              {(h, i) => (
                <div class="flex gap-2 items-start">
                  <div class="flex-1">
                    <TextField
                      label={language.t("provider.custom.headers.key.label")}
                      hideLabel
                      placeholder={language.t("provider.custom.headers.key.placeholder")}
                      value={h.key}
                      onChange={(v) => setForm("headers", i(), "key", v)}
                      validationState={errors.headers[i()]?.key ? "invalid" : undefined}
                      error={errors.headers[i()]?.key}
                    />
                  </div>
                  <div class="flex-1">
                    <TextField
                      label={language.t("provider.custom.headers.value.label")}
                      hideLabel
                      placeholder={language.t("provider.custom.headers.value.placeholder")}
                      value={h.value}
                      onChange={(v) => setForm("headers", i(), "value", v)}
                      validationState={errors.headers[i()]?.value ? "invalid" : undefined}
                      error={errors.headers[i()]?.value}
                    />
                  </div>
                  <IconButton
                    type="button"
                    icon="trash"
                    variant="ghost"
                    class="mt-1.5"
                    onClick={() => removeHeader(i())}
                    disabled={form.headers.length <= 1}
                    aria-label={language.t("provider.custom.headers.remove")}
                  />
                </div>
              )}
            </For>
            <Button type="button" size="small" variant="ghost" icon="plus-small" onClick={addHeader} class="self-start">
              {language.t("provider.custom.headers.add")}
            </Button>
          </div>

          {/* Test connection result banner */}
          <Cond>
            <Match when={testState().kind === "testing"}>
              <div class="flex items-center gap-2 px-3 py-2 rounded-md bg-surface-raised-base border border-border-weak-base">
                <Spinner />
                <span class="text-12-regular text-text-weak">正在测试连接…</span>
              </div>
            </Match>
            <Match when={testState().kind === "success" ? testState() : null}>
              {(s) => (
                <div class="flex items-center gap-2 px-3 py-2 rounded-md bg-icon-success-base/10 border border-icon-success-base/30">
                  <span class="size-2 rounded-full bg-icon-success-base shrink-0" />
                  <span class="text-12-regular text-icon-success-base">
                    {(s() as { kind: "success"; message: string }).message}
                  </span>
                </div>
              )}
            </Match>
            <Match when={testState().kind === "error" ? testState() : null}>
              {(s) => (
                <div class="flex items-start gap-2 px-3 py-2 rounded-md bg-icon-critical-base/10 border border-icon-critical-base/30">
                  <span class="size-2 rounded-full bg-icon-critical-base shrink-0 mt-1" />
                  <span class="text-12-regular text-icon-critical-base break-all">
                    {(s() as { kind: "error"; message: string }).message}
                  </span>
                </div>
              )}
            </Match>
          </Cond>

          <div class="flex items-center gap-2">
            <Button
              type="button"
              size="large"
              variant="secondary"
              onClick={() => void testConnection()}
              disabled={testState().kind === "testing" || form.saving}
            >
              {testState().kind === "testing" ? "测试中…" : "测试连接"}
            </Button>
            <Button class="w-auto" type="submit" size="large" variant="primary" disabled={form.saving}>
              {form.saving ? language.t("common.saving") : language.t("common.submit")}
            </Button>
          </div>
        </form>
      </div></div>
    </Dialog>
  )
}
