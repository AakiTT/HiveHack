import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Icon } from "@hivehack-io/ui/icon"
import { showToast } from "@hivehack-io/ui/toast"
import { Spinner } from "@hivehack-io/ui/spinner"
import { Switch as Toggle } from "@hivehack-io/ui/switch"
import { Show, createEffect, createMemo, createResource, createSignal } from "solid-js"
import { useNavigate } from "@solidjs/router"
import { For } from "solid-js"
import { produce } from "solid-js/store"
import { type Session } from "@hivehack-io/sdk/v2/client"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useLayout } from "@/context/layout"
import { useServer } from "@/context/server"
import { basicAuth } from "@/utils/server"
import { localizeAgentName } from "@/utils/agent-i18n"
import { useLanguage } from "@/context/language"

// When no project is chosen, create a
// new project on the fly named after the task. Returns the new directory.
export async function ensureProject(input: {
  url: string
  conn: { http: { username?: string; password?: string } }
  taskName: string
}): Promise<string> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  }
  if (input.conn.http.password) {
    headers.Authorization = basicAuth(input.conn.http.username ?? "hivehack", input.conn.http.password)
  }
  const safe = input.taskName.replace(/[\\/:*?"<>|]/g, " ").trim().slice(0, 60)
  const projectName = safe || `任务 ${new Date().toLocaleString("zh-CN", { hour12: false })}`
  const res = await fetch(input.url.replace(/\/+$/, "") + "/project/create", {
    method: "POST",
    headers,
    body: JSON.stringify({ name: projectName }),
  })
  const data = (await res.json().catch(() => null)) as
    | { directory: string; name: string }
    | { errors?: Array<{ message?: string }> }
    | null
  if (!res.ok) {
    const message =
      (data && "errors" in data && data.errors?.[0]?.message) ||
      (res.status === 400 ? "项目名不合法或已存在" : `创建项目失败 (${res.status})`)
    throw new Error(message)
  }
  if (!data || !("directory" in data)) throw new Error("创建项目返回数据异常")
  return data.directory
}

export type TaskCreated = { sessionID: string; directory: string }

export function ProviderModelSelect(props: {
  providerID: () => string
  modelID: () => string
  setProviderID: (id: string) => void
  setModelID: (id: string) => void
}) {
  const sync = useGlobalSync()
  const language = useLanguage()

  const connectedSet = createMemo(() => new Set(sync.data.provider.connected ?? []))
  const providers = createMemo(() =>
    (sync.data.provider.all ?? []).filter((p) => connectedSet().has(p.id)),
  )
  const currentProvider = createMemo(() => providers().find((p) => p.id === props.providerID()))
  const models = createMemo(() => {
    const p = currentProvider()
    if (!p) return []
    return Object.values(p.models)
  })

  const onProviderChange = (id: string) => {
    props.setProviderID(id)
    const p = providers().find((pp) => pp.id === id)
    const first = p ? (Object.values(p.models)[0]?.id ?? "") : ""
    props.setModelID(first)
  }

  return (
    <div class="grid grid-cols-2 gap-3">
      <div class="flex flex-col gap-1.5">
        <label class="text-12-medium text-text-base">AI 提供商</label>
        <select
          class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
          value={props.providerID()}
          onChange={(e) => onProviderChange(e.currentTarget.value)}
        >
          <option value="">{language.t("common.default")}</option>
          <For each={providers()}>{(p) => <option value={p.id}>{p.name}</option>}</For>
        </select>
      </div>
      <div class="flex flex-col gap-1.5">
        <label class="text-12-medium text-text-base">模型</label>
        <select
          class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
          value={props.modelID()}
          disabled={!props.providerID()}
          onChange={(e) => props.setModelID(e.currentTarget.value)}
        >
          <option value="">{language.t("common.default")}</option>
          <For each={models()}>{(m) => <option value={m.id}>{m.name}</option>}</For>
        </select>
      </div>
    </div>
  )
}

export function DialogCreateTask(props: {
  onCreated?: (info: TaskCreated) => void
  defaultDirectory?: string
}) {
  const dialog = useDialog()
  const sdk = useGlobalSDK()
  const sync = useGlobalSync()
  const layout = useLayout()
  const server = useServer()
  const language = useLanguage()
  const navigate = useNavigate()

  const projects = createMemo(() => (sync.data.project ?? []).filter((p) => p.worktree !== "/"))
  const [directory, setDirectory] = createSignal(props.defaultDirectory ?? "")
  // Auto-select the first project ONCE when the dialog opens, only if no
  // explicit defaultDirectory was supplied. Without the `initialised` guard
  // this would re-fire whenever `directory()` becomes empty again — which
  // means the user could never actually choose "自动新建项目" (value=""),
  // because the effect would immediately overwrite their selection.
  let initialised = false
  createEffect(() => {
    if (initialised) return
    if (props.defaultDirectory) {
      initialised = true
      return
    }
    const list = projects()
    if (list.length === 0) return
    if (!directory()) setDirectory(list[0].worktree)
    initialised = true
  })
  const [agent, setAgent] = createSignal("hivehack")
  const [name, setName] = createSignal("")
  const [prompt, setPrompt] = createSignal("")
  const [providerID, setProviderID] = createSignal("")
  const [modelID, setModelID] = createSignal("")
  const [minMessages, setMinMessages] = createSignal(0)
  const [workflowMode, setWorkflowMode] = createSignal(false)
  const [selectedWorkflow, setSelectedWorkflow] = createSignal("")
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")

  // Filter out hidden internal agents (compaction/title/normalize-request/summary,
  // vuln subagents, etc.) — they are not user-selectable entry points and would
  // otherwise show up in this dropdown but not in the agent picker dialog.
  const [agents] = createResource(async () => {
    const r = await sdk.client.app.agents().catch(() => null)
    const list = (r?.data ?? []) as Array<{ name: string; mode: string; hidden?: boolean }>
    return list.filter((a) => !a.hidden)
  })

  const [workflows] = createResource(async () => {
    const r = await sdk.client.global.workflows.list().catch(() => null)
    const data = (r?.data ?? {}) as Record<string, { name: string; description?: string; steps: string[] }>
    return Object.entries(data)
      .map(([id, w]) => ({ id, ...w }))
      .sort((a, b) => a.name.localeCompare(b.name))
  })

  // Allow submission even with no project selected — we auto-create one in submit().
  const valid = createMemo(() => name().trim().length > 0 && prompt().trim().length > 0)

  async function submit(e: SubmitEvent) {
    e.preventDefault()
    if (!valid() || submitting()) return
    setSubmitting(true)
    setError("")
    try {
      const title = name().trim()
      const body = prompt().trim()
      let dir = directory()
      // No project selected: create one on the fly.
      if (!dir || dir === "/") {
        const conn = server.current
        if (!conn) throw new Error("未连接服务")
        dir = await ensureProject({ url: sdk.url, conn, taskName: title })
        setDirectory(dir)
      }
      const workflowID = workflowMode() && selectedWorkflow() ? selectedWorkflow() : undefined
      const created = await sdk.client.session.create({
        directory: dir,
        title,
        ...(workflowID ? { workflowID } : {}),
      })
      const sessionInfo = created.data as Session | null
      const sessionID = sessionInfo?.id
      if (!sessionID || !sessionInfo) throw new Error("Session creation returned no id")

      // Make sure the workspace appears in the sidebar list (otherwise the
      // sidebar shows the "no conversations" empty state).
      layout.projects.open(dir)

      // Sync into sidebar child store immediately (SSE may be dropped if the
      // store wasn't yet active for this directory).
      const [, setStore] = sync.child(dir, { bootstrap: false })
      setStore(
        "session",
        produce((arr: Session[]) => {
          if (!arr.find((s) => s.id === sessionID)) arr.unshift(sessionInfo)
        }),
      )
      if (!sessionInfo.parentID) {
        setStore("sessionTotal", (v) => v + 1)
      }

      const model = providerID() && modelID() ? { providerID: providerID(), modelID: modelID() } : undefined
      await sdk.client.session.promptAsync({
        sessionID,
        directory: dir,
        agent: agent(),
        ...(model ? { model } : {}),
        ...(minMessages() > 0 ? { minMessages: minMessages() } : {}),
        parts: [{ type: "text", text: body }],
      })

      showToast({ variant: "success", title: "任务已创建", description: title })
      props.onCreated?.({ sessionID, directory: dir })
      dialog.close()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      showToast({
        variant: "error",
        title: language.t("prompt.toast.sessionCreateFailed.title"),
        description: message,
      })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog title="新建任务" class="w-full max-w-[580px] mx-auto">
      <form onSubmit={submit} class="flex flex-col h-full min-h-0">
        {/* ── Scrollable body ── */}
        <div class="flex-1 min-h-0 overflow-y-auto">
          {/* Section 1: Basic Info */}
          <div class="flex flex-col gap-4 px-6 pb-5">
            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">任务名称</label>
              <input
                type="text"
                class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base placeholder:text-text-weaker transition-colors"
                placeholder="例如：扫描登录接口"
                value={name()}
                onInput={(e) => setName(e.currentTarget.value)}
                autofocus
              />
            </div>

            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">任务描述</label>
              <textarea
                class="px-3 py-2.5 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base placeholder:text-text-weaker min-h-[100px] resize-y transition-colors leading-relaxed"
                placeholder={"描述任务目标，例如：\n枚举 https://target.example.com 的 API 端点，识别 OWASP Top 10 风险点。"}
                value={prompt()}
                onInput={(e) => setPrompt(e.currentTarget.value)}
              />
            </div>
          </div>

          {/* Section 2: Configuration */}
          <div class="border-t border-border-weak-base mx-6" />
          <div class="flex flex-col gap-4 px-6 py-5">
            <div class="flex items-center gap-1.5 text-11-medium text-text-weaker uppercase tracking-wider">
              <Icon name="settings-gear" size="small" />
              <span>任务配置</span>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">所属项目</label>
                <select
                  class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                  value={directory()}
                  onChange={(e) => setDirectory(e.currentTarget.value)}
                >
                  <option value="">自动新建项目</option>
                  <For each={projects()}>
                    {(p) => (
                      <option value={p.worktree}>
                        {p.name || p.worktree.split(/[\\/]/).filter(Boolean).pop() || p.worktree}
                      </option>
                    )}
                  </For>
                </select>
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">智能体</label>
                <select
                  class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                  value={agent()}
                  onChange={(e) => setAgent(e.currentTarget.value)}
                >
                  <Show when={agents.loading}>
                    <option value="hivehack">加载中…</option>
                  </Show>
                  <For each={agents() ?? []}>
                    {(a) => <option value={a.name}>{localizeAgentName(a.name, language.locale())}</option>}
                  </For>
                </select>
              </div>
            </div>

            <ProviderModelSelect
              providerID={providerID}
              modelID={modelID}
              setProviderID={setProviderID}
              setModelID={setModelID}
            />

            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">最少消息数（可选）</label>
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={minMessages()}
                  onInput={(e) => setMinMessages(parseInt(e.currentTarget.value) || 0)}
                  class="w-20 px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors tabular-nums"
                  placeholder="0"
                />
                <span class="text-12-regular text-text-weak">设置后，任务需达到该助手消息数才可终止。0 = 不限制。</span>
              </div>
            </div>

            <div class="flex flex-col gap-3">
              <div class="flex items-center gap-2">
                <Toggle
                  checked={workflowMode()}
                  onChange={(checked) => {
                    setWorkflowMode(checked)
                    if (checked && !selectedWorkflow() && workflows() && workflows()!.length > 0) {
                      setSelectedWorkflow(workflows()![0].id)
                    }
                  }}
                />
                <label class="text-12-medium text-text-base">{language.t("task.workflowMode.label")}</label>
              </div>
              <Show when={workflowMode()}>
                <div class="flex flex-col gap-1.5">
                  <label class="text-12-regular text-text-weak">{language.t("task.workflowMode.select")}</label>
                  <select
                    class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                    value={selectedWorkflow()}
                    onChange={(e) => setSelectedWorkflow(e.currentTarget.value)}
                  >
                    <For each={workflows()}>
                      {(w) => <option value={w.id}>{w.name} ({w.steps.length} 步骤)</option>}
                    </For>
                  </select>
                  <Show when={!workflows() || workflows()!.length === 0}>
                    <span class="text-12-regular text-text-weaker">
                      暂无工作流，请先前往
                      <button
                        type="button"
                        class="text-icon-brand-base hover:underline"
                        onClick={() => {
                          dialog.close()
                          navigate("/settings#workflows")
                        }}
                      >
                        设置 → 工作流
                      </button>
                      创建。
                    </span>
                  </Show>
                </div>
              </Show>
            </div>
          </div>
        </div>

        {/* ── Sticky footer ── */}
        <div class="shrink-0 border-t border-border-weak-base">
          <div class="flex items-center justify-between gap-3 px-6 pt-4 pb-3">
            <div class="flex-1 min-w-0">
              <Show when={!directory() || directory() === "/"}>
                <p class="text-12-regular text-text-weaker truncate">未选项目，提交时将自动新建。</p>
              </Show>
              <Show when={error()}>
                <p class="text-12-regular text-text-critical truncate">{error()}</p>
              </Show>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
                取消
              </Button>
              <Button type="submit" variant="primary" size="large" disabled={!valid() || submitting()}>
                <Show when={submitting()} fallback={<span>创建并启动</span>}>
                  <Spinner />
                  <span>提交中…</span>
                </Show>
              </Button>
            </div>
          </div>
        </div>
      </form>
    </Dialog>
  )
}

export function DialogBatchTasks(props: {
  onCreated?: (count: number) => void
  defaultDirectory?: string
}) {
  const dialog = useDialog()
  const sdk = useGlobalSDK()
  const sync = useGlobalSync()
  const layout = useLayout()
  const server = useServer()
  const language = useLanguage()

  const projects = createMemo(() => (sync.data.project ?? []).filter((p) => p.worktree !== "/"))
  const [directory, setDirectory] = createSignal(props.defaultDirectory ?? "")
  createEffect(() => {
    if (!directory() && projects().length > 0) setDirectory(projects()[0].worktree)
  })
  const [agent, setAgent] = createSignal("hivehack")
  const [text, setText] = createSignal("")
  const [providerID, setProviderID] = createSignal("")
  const [modelID, setModelID] = createSignal("")
  const [minMessages, setMinMessages] = createSignal(0)
  const [submitting, setSubmitting] = createSignal(false)
  const [progress, setProgress] = createSignal({ done: 0, total: 0 })
  const [error, setError] = createSignal("")

  const [agents] = createResource(async () => {
    const r = await sdk.client.app.agents().catch(() => null)
    const list = (r?.data ?? []) as Array<{ name: string; mode: string; hidden?: boolean }>
    return list.filter((a) => !a.hidden)
  })

  const prompts = createMemo(() =>
    text()
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean),
  )

  // Allow submission without a project — we auto-create one in submit().
  const valid = createMemo(() => prompts().length > 0)

  async function submit(e: SubmitEvent) {
    e.preventDefault()
    if (!valid() || submitting()) return
    setSubmitting(true)
    setError("")

    const list = prompts()
    setProgress({ done: 0, total: list.length })
    let dir = directory()
    if (!dir || dir === "/") {
      try {
        const conn = server.current
        if (!conn) throw new Error("未连接服务")
        const stamp = new Date().toLocaleString("zh-CN", { hour12: false })
        dir = await ensureProject({ url: sdk.url, conn, taskName: `批量任务 ${stamp}` })
        setDirectory(dir)
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err)
        setError(message)
        showToast({ variant: "error", title: "创建项目失败", description: message })
        setSubmitting(false)
        return
      }
    }
    layout.projects.open(dir)
    let success = 0

    const stamp = new Date()
      .toISOString()
      .replace(/[-:T]/g, "")
      .slice(0, 14)
    for (let i = 0; i < list.length; i++) {
      const text = list[i]
      try {
        const rand = Math.random().toString(36).slice(2, 6)
        const created = await sdk.client.session.create({
          directory: dir,
          title: `批量-${stamp}-${String(i + 1).padStart(2, "0")}-${rand}`,
        })
        const sessionInfo = created.data as Session | null
        const sessionID = sessionInfo?.id
        if (!sessionID || !sessionInfo) throw new Error("Session id missing")

        const [, setStore] = sync.child(dir, { bootstrap: false })
        setStore(
          "session",
          produce((arr: Session[]) => {
            if (!arr.find((s) => s.id === sessionID)) arr.unshift(sessionInfo)
          }),
        )
        if (!sessionInfo.parentID) {
          setStore("sessionTotal", (v) => v + 1)
        }

        const model = providerID() && modelID() ? { providerID: providerID(), modelID: modelID() } : undefined
        await sdk.client.session.promptAsync({
          sessionID,
          directory: dir,
          agent: agent(),
          ...(model ? { model } : {}),
          ...(minMessages() > 0 ? { minMessages: minMessages() } : {}),
          parts: [{ type: "text", text }],
        })
        success++
      } catch (err) {
        // continue with remaining tasks; collect last error for display
        setError(err instanceof Error ? err.message : String(err))
      }
      setProgress({ done: i + 1, total: list.length })
    }

    setSubmitting(false)
    showToast({
      variant: success === list.length ? "success" : "default",
      title: "批量任务已派发",
      description: `${success} / ${list.length} 创建成功`,
    })
    void sync.project.loadSessions(dir)
    props.onCreated?.(success)
    if (success === list.length) dialog.close()
  }

  return (
    <Dialog title="批量任务" class="w-full max-w-[640px] mx-auto">
      <form onSubmit={submit} class="flex flex-col h-full min-h-0">
        {/* ── Scrollable body ── */}
        <div class="flex-1 min-h-0 overflow-y-auto">
          {/* Section 1: Task List */}
          <div class="flex flex-col gap-4 px-6 pb-5">
            <p class="text-13-regular text-text-weak">每行一个任务描述，将并行创建多个会话，任务名自动生成。</p>
            <div class="flex flex-col gap-1.5">
              <div class="flex items-center justify-between">
                <label class="text-12-medium text-text-base">任务列表</label>
                <span class="text-11-regular text-text-weaker tabular-nums">{prompts().length} 条</span>
              </div>
              <textarea
                class="px-3 py-2.5 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base placeholder:text-text-weaker min-h-[160px] resize-y font-mono transition-colors leading-relaxed"
                placeholder={"扫描 https://target1.example.com 的接口\n枚举 target2.example.com 的子域名\n…"}
                value={text()}
                onInput={(e) => setText(e.currentTarget.value)}
                autofocus
              />
            </div>
          </div>

          {/* Section 2: Configuration */}
          <div class="border-t border-border-weak-base mx-6" />
          <div class="flex flex-col gap-4 px-6 py-5">
            <div class="flex items-center gap-1.5 text-11-medium text-text-weaker uppercase tracking-wider">
              <Icon name="settings-gear" size="small" />
              <span>任务配置</span>
            </div>

            <div class="grid grid-cols-2 gap-3">
              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">所属项目</label>
                <select
                  class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                  value={directory()}
                  onChange={(e) => setDirectory(e.currentTarget.value)}
                >
                  <option value="">自动新建项目</option>
                  <For each={projects()}>
                    {(p) => (
                      <option value={p.worktree}>
                        {p.name || p.worktree.split(/[\\/]/).filter(Boolean).pop() || p.worktree}
                      </option>
                    )}
                  </For>
                </select>
              </div>

              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">智能体</label>
                <select
                  class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                  value={agent()}
                  onChange={(e) => setAgent(e.currentTarget.value)}
                >
                  <Show when={agents.loading}>
                    <option value="hivehack">加载中…</option>
                  </Show>
                  <For each={agents() ?? []}>
                    {(a) => <option value={a.name}>{localizeAgentName(a.name, language.locale())}</option>}
                  </For>
                </select>
              </div>
            </div>

            <ProviderModelSelect
              providerID={providerID}
              modelID={modelID}
              setProviderID={setProviderID}
              setModelID={setModelID}
            />

            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">最少消息数（可选）</label>
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  max="100"
                  value={minMessages()}
                  onInput={(e) => setMinMessages(parseInt(e.currentTarget.value) || 0)}
                  class="w-20 px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors tabular-nums"
                  placeholder="0"
                />
                <span class="text-12-regular text-text-weak">设置后，任务需达到该助手消息数才可终止。0 = 不限制。</span>
              </div>
            </div>
          </div>
        </div>

        {/* ── Sticky footer ── */}
        <div class="shrink-0 border-t border-border-weak-base">
          <div class="flex items-center justify-between gap-3 px-6 pt-4 pb-3">
            <div class="flex-1 min-w-0">
              <Show when={!directory() || directory() === "/"}>
                <p class="text-12-regular text-text-weaker truncate">未选项目，提交时将自动新建。</p>
              </Show>
              <Show when={submitting()}>
                <div class="flex items-center gap-2 text-12-regular text-text-weak">
                  <Spinner />
                  <span class="tabular-nums">
                    已派发 {progress().done} / {progress().total}
                  </span>
                </div>
              </Show>
              <Show when={error()}>
                <p class="text-12-regular text-text-critical truncate">{error()}</p>
              </Show>
            </div>
            <div class="flex items-center gap-2 shrink-0">
              <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
                取消
              </Button>
              <Button type="submit" variant="primary" size="large" disabled={!valid() || submitting()}>
                <Show when={submitting()} fallback={<span>派发 {prompts().length} 个任务</span>}>
                  <span>提交中…</span>
                </Show>
              </Button>
            </div>
          </div>
        </div>
      </form>
    </Dialog>
  )
}
