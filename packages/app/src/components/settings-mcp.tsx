import { Component, For, Match, Show, Switch as Cond, createEffect, createMemo, createResource, createSignal } from "solid-js"
import { createStore, reconcile } from "solid-js/store"
import { useGlobalSDK } from "@/context/global-sdk"
import { Switch } from "@hivehack-io/ui/switch"
import { TextField } from "@hivehack-io/ui/text-field"
import { Button } from "@hivehack-io/ui/button"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { Icon } from "@hivehack-io/ui/icon"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useLanguage } from "@/context/language"

type Step =
  | "list"
  | "add-type"
  | "local-command"
  | "local-env"
  | "remote-url"
  | "json-input"
  | "name"
  | "connecting"
  | "done"
  | "edit"

type JsonImportResult = { name: string; status: string; error?: string }

type JsonServerEntry = {
  type?: string
  command?: string
  args?: string[]
  env?: Record<string, string>
  environment?: Record<string, string>
  url?: string
}

const JSON_PLACEHOLDER = `{
  "mcpServers": {
    "chrome-devtools": {
      "command": "npx",
      "args": ["chrome-devtools-mcp@latest"]
    }
  }
}`

type McpServerConfig = {
  type: string
  command?: string[]
  environment?: Record<string, string>
  url?: string
}
type McpStatus = { status: string; error?: string; config?: McpServerConfig; builtin?: boolean }
type McpStore = Record<string, McpStatus>

const statusLabels = {
  connected: "mcp.status.connected",
  failed: "mcp.status.failed",
  needs_auth: "mcp.status.needs_auth",
  disabled: "mcp.status.disabled",
} as const

function deriveName(command: string[]): string {
  const runner = command[0]
  if ((runner === "npx" || runner === "bunx") && command.length > 1) return command[1].replace(/^@[^/]+\//, "")
  if (runner === "bun" && command[1] === "run" && command.length > 2) return nameFromPath(command[2])
  if (runner === "node" && command.length > 1) return nameFromPath(command[1])
  if (command.length === 1) return nameFromPath(runner)
  const file = command.slice(1).find((a) => !a.startsWith("-"))
  return file ? nameFromPath(file) : nameFromPath(runner)
}

function nameFromPath(filepath: string): string {
  const parts = filepath.replace(/\\/g, "/").split("/").filter(Boolean)
  const filename = parts[parts.length - 1] ?? filepath
  const base = filename.replace(/\.[^.]+$/, "")
  if (["index", "main", "server", "app"].includes(base) && parts.length > 1) {
    const skip = new Set(["src", "dist", "lib", "bin", "build"])
    for (let i = parts.length - 2; i >= 0; i--) {
      if (!skip.has(parts[i])) return parts[i]
    }
  }
  return base
}

function parseEnvVars(input: string): Record<string, string> {
  const env: Record<string, string> = {}
  if (!input.trim()) return env
  const pairs = input.split(",").map((s) => s.trim()).filter(Boolean)
  for (const pair of pairs) {
    const eq = pair.indexOf("=")
    if (eq > 0) env[pair.slice(0, eq).trim()] = pair.slice(eq + 1).trim()
  }
  return env
}

function sanitizeName(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-|-$/g, "")
}

export const SettingsMcp: Component = () => {
  const sdk = useGlobalSDK()
  const language = useLanguage()
  const [mcp, setMcp] = createStore<McpStore>({})
  const [loading, setLoading] = createSignal<string | null>(null)
  const [step, setStep] = createSignal<Step>("list")
  const [error, setError] = createSignal("")
  const [addType, setAddType] = createSignal<"local" | "remote">("local")
  const [command, setCommand] = createSignal("")
  const [env, setEnv] = createSignal("")
  const [url, setUrl] = createSignal("")
  const [serverName, setServerName] = createSignal("")
  const [defaultName, setDefaultName] = createSignal("")
  const [doneInfo, setDoneInfo] = createSignal({ name: "", status: "" })
  const [jsonText, setJsonText] = createSignal("")
  const [jsonResults, setJsonResults] = createSignal<JsonImportResult[]>([])
  const [search, setSearch] = createSignal("")
  const [editTarget, setEditTarget] = createSignal<{ name: string; type: "local" | "remote"; command: string; env: string; url: string; builtin?: boolean } | null>(null)

  const [globalConfig, { refetch: refetchConfig }] = createResource(async () => {
    const res = await sdk.client.global.config.get().catch(() => null)
    return (res?.data ?? {}) as Record<string, unknown>
  })

  const retriesValue = createMemo(() => {
    const exp = globalConfig()?.experimental as Record<string, number> | undefined
    return exp?.mcp_retries ?? 2
  })

  const [initialLoading, setInitialLoading] = createSignal(true)

  const refresh = async () => {
    const result = await sdk.client.mcp.status()
    if (result.data) setMcp(reconcile(result.data as McpStore))
  }

  createEffect(() => {
    void refresh().finally(() => setInitialLoading(false))
  })

  const items = createMemo(() => {
    const q = search().trim().toLowerCase()
    return Object.entries(mcp)
      .map(([name, status]) => ({ name, status: status.status, error: status.error }))
      .filter((i) => !q || i.name.toLowerCase().includes(q) || i.status.toLowerCase().includes(q))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  const enabledCount = createMemo(() => Object.values(mcp).filter((i) => i.status === "connected").length)
  const totalCount = createMemo(() => Object.keys(mcp).length)

  const toggle = async (name: string) => {
    if (loading()) return
    setLoading(name)
    try {
      const status = mcp[name]
      if (status?.status === "connected") {
        await sdk.client.mcp.disconnect({ name })
      } else {
        await sdk.client.mcp.connect({ name })
      }
      await refresh()
    } finally {
      setLoading(null)
    }
  }

  const remove = async (name: string) => {
    if (loading()) return
    setLoading(name)
    try {
      await sdk.client.mcp.remove({ name })
      await refresh()
      refetchConfig()
    } catch (err) {
      showToast({
        variant: "error",
        title: "删除失败",
        description: err instanceof Error ? err.message : String(err),
      })
    } finally {
      setLoading(null)
    }
  }

  const saveRetries = async (val: number) => {
    await sdk.client.global.config.update({
      config: { experimental: { mcp_retries: val } },
    })
    refetchConfig()
  }

  const startEdit = (name: string) => {
    const mcpCfg = (globalConfig()?.mcp ?? {}) as Record<string, McpServerConfig>
    // Servers registered as code built-ins are absent from the user's global
    // config file — fall back to the effective config reported by /mcp status.
    const statusEntry = mcp[name]
    const cfg = (mcpCfg[name] ?? statusEntry?.config) as McpServerConfig | undefined
    if (!cfg) return
    if (cfg.type === "local") {
      setEditTarget({
        name,
        type: "local",
        command: cfg.command?.join(" ") ?? "",
        env: Object.entries(cfg.environment ?? {}).map(([k, v]) => `${k}=${v}`).join(", "),
        url: "",
        builtin: !(name in mcpCfg),
      })
    } else {
      setEditTarget({
        name,
        type: "remote",
        command: "",
        env: "",
        url: cfg.url ?? "",
        builtin: !(name in mcpCfg),
      })
    }
    setStep("edit")
  }

  const handleUpdate = async () => {
    const target = editTarget()
    if (!target) return
    const name = target.name
    let config: { type: "local"; command: string[]; environment?: Record<string, string> } | { type: "remote"; url: string }

    if (target.type === "local") {
      const parts = target.command.trim().split(/\s+/)
      const envMap = parseEnvVars(target.env)
      config = { type: "local", command: parts, environment: Object.keys(envMap).length > 0 ? envMap : undefined }
    } else {
      config = { type: "remote", url: target.url.trim() }
    }

    setLoading(name)
    try {
      await sdk.client.mcp.update({ name, config })
      await refresh()
      refetchConfig()
      setEditTarget(null)
      setStep("list")
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setLoading(null)
    }
  }

  const resetForm = () => {
    setAddType("local")
    setCommand("")
    setEnv("")
    setUrl("")
    setServerName("")
    setDefaultName("")
    setError("")
    setJsonText("")
    setJsonResults([])
  }

  const startAdd = () => {
    resetForm()
    setStep("add-type")
  }

  const back = () => {
    setError("")
    const s = step()
    if (s === "add-type") return setStep("list")
    if (s === "local-command") return setStep("add-type")
    if (s === "local-env") return setStep("local-command")
    if (s === "remote-url") return setStep("add-type")
    if (s === "json-input") return setStep("add-type")
    if (s === "name") return setStep(addType() === "local" ? "local-env" : "remote-url")
    if (s === "done") return setStep("list")
    if (s === "edit") {
      setEditTarget(null)
      return setStep("list")
    }
    setStep("list")
  }

  const handleLocalCommand = () => {
    const val = command().trim()
    if (!val) return
    setDefaultName(deriveName(val.split(/\s+/)))
    setStep("local-env")
  }

  const handleLocalEnv = () => setStep("name")

  const handleRemoteUrl = () => {
    const val = url().trim()
    if (!val) return
    try {
      const parsed = new URL(val)
      setDefaultName(parsed.hostname.replace(/\./g, "-"))
      setError("")
      setStep("name")
    } catch {
      setError("URL 不合法")
    }
  }

  // Parse a Claude-Desktop-style JSON config and add each server.
  // Accepts both `{ mcpServers: { ... } }` (Claude/Cursor format) and a flat
  // `{ name: { command, args, env } }` map. URLs trigger remote MCP.
  const handleJsonImport = async () => {
    const raw = jsonText().trim()
    if (!raw) {
      setError("请粘贴 MCP 配置 JSON")
      return
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (e) {
      setError(`JSON 解析失败: ${e instanceof Error ? e.message : String(e)}`)
      return
    }

    const root = parsed as { mcpServers?: Record<string, JsonServerEntry> } & Record<string, JsonServerEntry>
    const servers: Record<string, JsonServerEntry> = (root && typeof root === "object" && root.mcpServers) || (root as Record<string, JsonServerEntry>)

    if (!servers || typeof servers !== "object" || Array.isArray(servers)) {
      setError("未找到服务器定义（期待 mcpServers 字段或平铺的名称→配置映射）")
      return
    }

    const entries = Object.entries(servers).filter(
      (entry): entry is [string, JsonServerEntry] => !!entry[1] && typeof entry[1] === "object",
    )
    if (entries.length === 0) {
      setError("配置中没有可导入的服务器")
      return
    }

    setError("")
    setStep("connecting")
    const results: JsonImportResult[] = []

    for (const [rawName, cfg] of entries) {
      const name = sanitizeName(rawName) || sanitizeName(rawName.replace(/[^a-z0-9]/gi, "-"))
      if (!name) {
        results.push({ name: rawName, status: "failed", error: "名称不合法" })
        continue
      }
      if (mcp[name]) {
        results.push({ name, status: "failed", error: `“${name}” 已存在` })
        continue
      }

      let serverConfig: { type: "local"; command: string[]; environment?: Record<string, string> } | { type: "remote"; url: string }
      const url = typeof cfg.url === "string" ? cfg.url.trim() : ""
      const explicitlyRemote = cfg.type === "remote" || cfg.type === "http" || cfg.type === "sse"

      if (url && (explicitlyRemote || !cfg.command)) {
        serverConfig = { type: "remote", url }
      } else if (typeof cfg.command === "string" && cfg.command.trim()) {
        const command = [cfg.command.trim(), ...(Array.isArray(cfg.args) ? cfg.args.map(String) : [])]
        const environment = cfg.env ?? cfg.environment
        serverConfig = {
          type: "local",
          command,
          environment: environment && Object.keys(environment).length > 0 ? environment : undefined,
        }
      } else {
        results.push({ name, status: "failed", error: "缺少 command 或 url 字段" })
        continue
      }

      try {
        const addResult = await sdk.client.mcp.add({ name, config: serverConfig })
        const data = addResult.data as Record<string, { status: string; error?: string }> | undefined
        const entry = data?.[name]
        const serverStatus = entry?.status ?? "unknown"

        if (serverStatus !== "connected") {
          await sdk.client.mcp.remove({ name }).catch(() => {})
          results.push({ name, status: "failed", error: entry?.error ?? `连接失败 (${serverStatus})` })
          continue
        }

        results.push({ name, status: serverStatus })
      } catch (e) {
        await sdk.client.mcp.remove({ name }).catch(() => {})
        results.push({ name, status: "failed", error: e instanceof Error ? e.message : String(e) })
      }
    }

    await refresh()
    refetchConfig()
    setJsonResults(results)
    setStep("done")
  }

  const handleName = async () => {
    const name = sanitizeName(serverName() || defaultName())
    if (!name) return

    if (mcp[name]) {
      setError(`"${name}" 已存在`)
      return
    }

    setStep("connecting")
    const parts = command().trim().split(/\s+/)
    const envMap = parseEnvVars(env())
    const config =
      addType() === "local"
        ? { type: "local" as const, command: parts, environment: Object.keys(envMap).length > 0 ? envMap : undefined }
        : { type: "remote" as const, url: url() }

    try {
      const addResult = await sdk.client.mcp.add({ name, config })
      const serverStatus = (addResult.data as Record<string, { status: string }>)?.[name]?.status ?? "unknown"

      if (serverStatus !== "connected") {
        await sdk.client.mcp.remove({ name }).catch(() => {})
        const errMsg =
          (addResult.data as Record<string, { error?: string }>)?.[name]?.error ?? `连接失败 (${serverStatus})`
        setError(errMsg)
        setStep(addType() === "local" ? "local-command" : "remote-url")
        return
      }

      await refresh()
      refetchConfig()
      setDoneInfo({ name, status: serverStatus })
      setStep("done")
    } catch (e) {
      await sdk.client.mcp.remove({ name }).catch(() => {})
      setError(e instanceof Error ? e.message : String(e))
      setStep(addType() === "local" ? "local-command" : "remote-url")
    }
  }

  const failedCount = createMemo(() => Object.values(mcp).filter((i) => i.status === "failed").length)

  const statusDot = (s?: string) => {
    if (s === "connected") return "bg-icon-success-base"
    if (s === "failed") return "bg-icon-critical-base"
    if (s === "needs_auth") return "bg-icon-warning-base"
    return "bg-icon-weaker"
  }

  return (
    <div class="flex flex-col h-full overflow-hidden">
      {/* Toolbar — chip-style stats + add button (consistent with skills page) */}
      <div class="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-8 py-3 border-b border-border-weak-base">
        <div class="flex items-center gap-2 text-12-regular flex-wrap">
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-surface-raised-base border border-border-weak-base">
            <span class="text-text-weaker">共</span>
            <span class="text-text-strong font-semibold tabular-nums">{totalCount()}</span>
            <span class="text-text-weaker">项</span>
          </span>
          <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-icon-success-base/10 border border-icon-success-base/20">
            <span class="size-1.5 rounded-full bg-icon-success-base" />
            <span class="text-icon-success-base font-medium tabular-nums">{enabledCount()}</span>
            <span class="text-icon-success-base/80">已连接</span>
          </span>
          <Show when={failedCount() > 0}>
            <span class="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md bg-icon-critical-base/10 border border-icon-critical-base/20">
              <span class="size-1.5 rounded-full bg-icon-critical-base" />
              <span class="text-icon-critical-base font-medium tabular-nums">{failedCount()}</span>
              <span class="text-icon-critical-base/80">异常</span>
            </span>
          </Show>
        </div>
        <div class="flex items-center gap-2 shrink-0">
          <Show when={step() === "list"}>
            <Button variant="primary" size="small" onClick={startAdd}>
              <Icon name="plus-small" size="small" />
              <span>添加 MCP</span>
            </Button>
          </Show>
        </div>
      </div>

      <div class="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-4">
        <div class="flex flex-col gap-4 w-full max-w-[1200px] mx-auto">
        <Show when={initialLoading() && step() === "list"}>
          <div class="flex flex-col items-center justify-center gap-3 py-24 text-text-weaker">
            <Spinner />
            <span class="text-13-regular">正在加载 MCP 服务列表…</span>
          </div>
        </Show>
        <Cond>
          <Match when={!initialLoading() && step() === "list"}>
            {/* Retry setting */}
            <div class="flex items-center gap-3 px-3 py-2 rounded-md bg-surface-raised-base border border-border-weak-base">
              <span class="text-13-regular text-text-strong">MCP 调用重试次数</span>
              <input
                type="number"
                min={0}
                max={10}
                value={retriesValue()}
                onChange={(e) => {
                  const val = parseInt(e.currentTarget.value, 10)
                  if (!Number.isNaN(val) && val >= 0 && val <= 10) saveRetries(val)
                }}
                class="w-16 px-2 py-1 text-13-regular bg-surface-inset-base border border-border-weak-base rounded-md outline-none focus:border-border-base text-center"
              />
              <span class="text-11-regular text-text-weaker">次（默认 2 次，针对超时错误自动重试）</span>
            </div>

            {/* Search box */}
            <div class="relative">
              <div class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-text-weaker">
                <Icon name="magnifying-glass" size="small" />
              </div>
              <input
                type="text"
                placeholder={language.t("common.search.placeholder")}
                value={search()}
                onInput={(e) => setSearch(e.currentTarget.value)}
                class="w-full pl-9 pr-3 py-2 text-13-regular bg-surface-inset-base border border-border-weak-base rounded-md outline-none focus:border-border-base placeholder:text-text-weaker"
              />
            </div>

            <Show
              when={items().length > 0}
              fallback={
                <div class="flex flex-col items-center gap-2 py-16 text-text-weaker">
                  <Icon name="link" size="large" />
                  <span class="text-13-regular">{search() ? "未匹配到 MCP" : language.t("dialog.mcp.empty")}</span>
                  <Show when={!search() && totalCount() === 0}>
                    <Button variant="ghost" size="small" onClick={startAdd}>
                      <Icon name="plus-small" size="small" />
                      <span>添加第一个 MCP 服务器</span>
                    </Button>
                  </Show>
                </div>
              }
            >
              <ul class="flex flex-col gap-2">
                <For each={items()}>
                  {(i) => {
                    const status = () => mcp[i.name]?.status
                    const statusLabel = () => {
                      const key = status() ? statusLabels[status() as keyof typeof statusLabels] : undefined
                      if (!key) return
                      return language.t(key)
                    }
                    const err = () => {
                      const s = mcp[i.name]
                      return s?.status === "failed" ? s.error : undefined
                    }
                    const enabled = () => status() === "connected"
                    return (
                      <li class="group flex items-center justify-between gap-x-3 px-4 py-3 rounded-lg bg-surface-raised-base border border-border-weak-base hover:border-border-base transition-colors">
                        <div class="flex items-center gap-3 min-w-0 flex-1">
                          <span class={`size-2 rounded-full shrink-0 ${statusDot(status())}`} />
                          <div class="flex flex-col gap-0.5 min-w-0">
                            <div class="flex items-center gap-2">
                              <span class="truncate text-13-medium text-text-strong">{i.name}</span>
                              <Show when={statusLabel()}>
                                <span class="text-11-regular text-text-weaker">{statusLabel()}</span>
                              </Show>
                              <Show when={loading() === i.name}>
                                <Spinner />
                              </Show>
                            </div>
                            <Show when={err()}>
                              <span class="text-11-regular text-icon-critical-base/80 truncate">{err()}</span>
                            </Show>
                          </div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                          <IconButton
                            icon="pencil-line"
                            variant="ghost"
                            size="small"
                            aria-label="编辑"
                            onClick={() => startEdit(i.name)}
                          />
                          <IconButton
                            icon="trash"
                            variant="ghost"
                            size="small"
                            aria-label="删除"
                            onClick={() => remove(i.name)}
                          />
                          <Switch
                            checked={enabled()}
                            disabled={loading() === i.name}
                            onChange={() => toggle(i.name)}
                          />
                        </div>
                      </li>
                    )
                  }}
                </For>
              </ul>
            </Show>
          </Match>

          <Match when={step() === "add-type"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[720px] w-full mx-auto">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">选择 MCP 添加方式</div>
                <div class="text-11-regular text-text-weaker">本地命令、远程 HTTP/SSE，或从 JSON 批量导入</div>
              </div>
              <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <button
                  class="text-left p-3 rounded-md border border-border-weak-base bg-surface-inset-base hover:border-border-interactive-base hover:bg-surface-base-hover transition-colors flex flex-col gap-1"
                  onClick={() => {
                    setAddType("local")
                    setStep("local-command")
                  }}
                >
                  <div class="flex items-center gap-2">
                    <Icon name="console" size="small" />
                    <span class="text-13-medium text-text-strong">本地</span>
                  </div>
                  <div class="text-11-regular text-text-weaker">npx · bunx · 二进制或脚本</div>
                </button>
                <button
                  class="text-left p-3 rounded-md border border-border-weak-base bg-surface-inset-base hover:border-border-interactive-base hover:bg-surface-base-hover transition-colors flex flex-col gap-1"
                  onClick={() => {
                    setAddType("remote")
                    setStep("remote-url")
                  }}
                >
                  <div class="flex items-center gap-2">
                    <Icon name="link" size="small" />
                    <span class="text-13-medium text-text-strong">远程</span>
                  </div>
                  <div class="text-11-regular text-text-weaker">HTTP / SSE URL</div>
                </button>
                <button
                  class="text-left p-3 rounded-md border border-border-weak-base bg-surface-inset-base hover:border-border-interactive-base hover:bg-surface-base-hover transition-colors flex flex-col gap-1"
                  onClick={() => setStep("json-input")}
                >
                  <div class="flex items-center gap-2">
                    <Icon name="code" size="small" />
                    <span class="text-13-medium text-text-strong">JSON</span>
                  </div>
                  <div class="text-11-regular text-text-weaker">粘贴 mcpServers 配置（Claude / Cursor 格式）</div>
                </button>
              </div>
              <div class="flex justify-end">
                <Button variant="ghost" size="small" onClick={back}>
                  {language.t("dialog.mcp.add.back")}
                </Button>
              </div>
            </div>
          </Match>

          <Match when={step() === "json-input"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[720px] w-full mx-auto">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">粘贴 MCP 配置 JSON</div>
                <div class="text-11-regular text-text-weaker">
                  支持 Claude Desktop / Cursor 格式。可一次导入多个服务器。
                </div>
              </div>
              <Show when={error()}>
                <p class="text-12-regular text-icon-critical-base">{error()}</p>
              </Show>
              <textarea
                spellcheck={false}
                placeholder={JSON_PLACEHOLDER}
                value={jsonText()}
                onInput={(e) => {
                  setJsonText(e.currentTarget.value)
                  if (error()) setError("")
                }}
                class="w-full min-h-[260px] px-3 py-2 font-mono text-12-regular bg-surface-inset-base border border-border-weak-base rounded-md outline-none focus:border-border-base placeholder:text-text-weaker resize-y"
              />
              <div class="flex justify-between items-center">
                <span class="text-11-regular text-text-weaker">提示：可接受 <code>{`{ "mcpServers": {...} }`}</code> 或直接的名称→配置映射</span>
                <div class="flex gap-2">
                  <Button variant="ghost" size="small" onClick={back}>
                    {language.t("dialog.mcp.add.back")}
                  </Button>
                  <Button variant="primary" size="small" onClick={handleJsonImport}>
                    导入
                  </Button>
                </div>
              </div>
            </div>
          </Match>

          <Match when={step() === "local-command"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[560px]">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">本地命令</div>
                <div class="text-11-regular text-text-weaker">输入用于启动 MCP 服务器的命令</div>
              </div>
              <Show when={error()}>
                <p class="text-12-regular text-icon-danger-base">{error()}</p>
              </Show>
              <TextField
                placeholder="npx my-mcp-server"
                description={language.t("dialog.mcp.add.commandDescription")}
                value={command()}
                onChange={(v) => {
                  setCommand(v)
                  setError("")
                }}
                autofocus
                onKeyDown={(e: KeyboardEvent) => {
                  if (e.key === "Enter") handleLocalCommand()
                }}
              />
              <div class="flex gap-2">
                <Button variant="ghost" size="small" onClick={back}>
                  {language.t("dialog.mcp.add.back")}
                </Button>
                <Button variant="primary" size="small" onClick={handleLocalCommand}>
                  {language.t("dialog.mcp.add.next")}
                </Button>
              </div>
            </div>
          </Match>

          <Match when={step() === "local-env"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[560px]">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">环境变量（可选）</div>
                <div class="text-11-regular text-text-weaker">使用逗号分隔多个键值对</div>
              </div>
              <TextField
                placeholder="KEY=VALUE, KEY2=VALUE2"
                description={language.t("dialog.mcp.add.envDescription")}
                value={env()}
                onChange={setEnv}
                autofocus
                onKeyDown={(e: KeyboardEvent) => {
                  if (e.key === "Enter") handleLocalEnv()
                }}
              />
              <div class="flex gap-2">
                <Button variant="ghost" size="small" onClick={back}>
                  {language.t("dialog.mcp.add.back")}
                </Button>
                <Button variant="primary" size="small" onClick={handleLocalEnv}>
                  {language.t("dialog.mcp.add.next")}
                </Button>
              </div>
            </div>
          </Match>

          <Match when={step() === "remote-url"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[560px]">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">远程 URL</div>
                <div class="text-11-regular text-text-weaker">支持 HTTP 或 SSE 端点</div>
              </div>
              <Show when={error()}>
                <p class="text-12-regular text-icon-danger-base">{error()}</p>
              </Show>
              <TextField
                placeholder="https://mcp.example.com/sse"
                value={url()}
                onChange={(v) => {
                  setUrl(v)
                  setError("")
                }}
                autofocus
                onKeyDown={(e: KeyboardEvent) => {
                  if (e.key === "Enter") handleRemoteUrl()
                }}
              />
              <div class="flex gap-2">
                <Button variant="ghost" size="small" onClick={back}>
                  {language.t("dialog.mcp.add.back")}
                </Button>
                <Button variant="primary" size="small" onClick={handleRemoteUrl}>
                  {language.t("dialog.mcp.add.next")}
                </Button>
              </div>
            </div>
          </Match>

          <Match when={step() === "name"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[560px]">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">服务器名称</div>
                <div class="text-11-regular text-text-weaker">留空则使用建议名称：{defaultName()}</div>
              </div>
              <Show when={error()}>
                <p class="text-12-regular text-icon-danger-base">{error()}</p>
              </Show>
              <TextField
                placeholder={defaultName()}
                value={serverName()}
                onChange={(v) => {
                  setServerName(v)
                  setError("")
                }}
                autofocus
                onKeyDown={(e: KeyboardEvent) => {
                  if (e.key === "Enter") handleName()
                }}
              />
              <div class="flex gap-2">
                <Button variant="ghost" size="small" onClick={back}>
                  {language.t("dialog.mcp.add.back")}
                </Button>
                <Button variant="primary" size="small" onClick={handleName}>
                  {language.t("dialog.mcp.add.connect")}
                </Button>
              </div>
            </div>
          </Match>

          <Match when={step() === "connecting"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base flex flex-col items-center gap-3 p-10 max-w-[560px]">
              <Spinner />
              <p class="text-13-regular text-text-weak">{language.t("dialog.mcp.add.connectingMessage")}</p>
            </div>
          </Match>

          <Match when={step() === "done"}>
            <Show
              when={jsonResults().length > 0}
              fallback={
                <div class="bg-surface-raised-base rounded-lg border border-icon-success-base/30 p-5 flex flex-col gap-3 max-w-[560px]">
                  <div class="flex items-center gap-2">
                    <span class="size-2 rounded-full bg-icon-success-base" />
                    <p class="text-13-medium text-icon-success-base">
                      {doneInfo().name} — {doneInfo().status}
                    </p>
                  </div>
                  <div class="flex justify-end">
                    <Button variant="primary" size="small" onClick={() => setStep("list")}>
                      {language.t("dialog.mcp.add.finish")}
                    </Button>
                  </div>
                </div>
              }
            >
              <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[720px] w-full mx-auto">
                <div class="flex flex-col gap-0.5">
                  <div class="text-13-medium text-text-strong">导入结果</div>
                  <div class="text-11-regular text-text-weaker">
                    共 {jsonResults().length} 项 · 成功 {jsonResults().filter((r) => r.status === "connected").length} 项 ·
                    失败 {jsonResults().filter((r) => r.status !== "connected").length} 项
                  </div>
                </div>
                <ul class="flex flex-col gap-1">
                  <For each={jsonResults()}>
                    {(r) => (
                      <li class="flex items-start gap-2 px-3 py-2 rounded-md bg-surface-inset-base">
                        <span class={`mt-1.5 size-1.5 shrink-0 rounded-full ${statusDot(r.status)}`} />
                        <div class="flex flex-col min-w-0 flex-1">
                          <div class="flex items-center gap-2">
                            <span class="text-13-medium text-text-strong truncate">{r.name}</span>
                            <span class="text-11-regular text-text-weaker">{r.status}</span>
                          </div>
                          <Show when={r.error}>
                            <span class="text-11-regular text-icon-critical-base/80 break-all">{r.error}</span>
                          </Show>
                        </div>
                      </li>
                    )}
                  </For>
                </ul>
                <div class="flex justify-end">
                  <Button
                    variant="primary"
                    size="small"
                    onClick={() => {
                      setJsonResults([])
                      setStep("list")
                    }}
                  >
                    {language.t("dialog.mcp.add.finish")}
                  </Button>
                </div>
              </div>
            </Show>
          </Match>

          <Match when={step() === "edit"}>
            <div class="bg-surface-raised-base rounded-lg border border-border-weak-base p-5 flex flex-col gap-3 max-w-[560px] w-full mx-auto">
              <div class="flex flex-col gap-0.5">
                <div class="text-13-medium text-text-strong">编辑 MCP 服务器</div>
                <div class="text-11-regular text-text-weaker">{editTarget()?.name}</div>
              </div>
              <Show when={editTarget()?.builtin}>
                <p class="text-11-regular text-text-weaker">
                  该服务器为系统内置，保存后将以这份用户配置覆盖内置定义（优先级更高）。
                </p>
              </Show>
              <Show when={error()}>
                <p class="text-12-regular text-icon-critical-base">{error()}</p>
              </Show>
              <Show when={editTarget()?.type === "local"}>
                <TextField
                  placeholder="npx my-mcp-server"
                  description="启动命令"
                  value={editTarget()?.command ?? ""}
                  onChange={(v) => setEditTarget((prev) => prev ? { ...prev, command: v } : prev)}
                />
                <TextField
                  placeholder="KEY=VALUE, KEY2=VALUE2"
                  description="环境变量（可选）"
                  value={editTarget()?.env ?? ""}
                  onChange={(v) => setEditTarget((prev) => prev ? { ...prev, env: v } : prev)}
                />
              </Show>
              <Show when={editTarget()?.type === "remote"}>
                <TextField
                  placeholder="https://mcp.example.com/sse"
                  description="远程 URL"
                  value={editTarget()?.url ?? ""}
                  onChange={(v) => setEditTarget((prev) => prev ? { ...prev, url: v } : prev)}
                />
              </Show>
              <div class="flex gap-2">
                <Button variant="ghost" size="small" onClick={back}>
                  返回
                </Button>
                <Button variant="primary" size="small" onClick={handleUpdate}>
                  保存
                </Button>
              </div>
            </div>
          </Match>
        </Cond>
        </div>
      </div>
    </div>
  )
}
