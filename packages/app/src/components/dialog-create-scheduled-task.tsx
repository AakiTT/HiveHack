import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Icon } from "@hivehack-io/ui/icon"
import { showToast } from "@hivehack-io/ui/toast"
import { Spinner } from "@hivehack-io/ui/spinner"
import { For, Show, createEffect, createMemo, createResource, createSignal } from "solid-js"
import { useGlobalSDK } from "@/context/global-sdk"
import { useGlobalSync } from "@/context/global-sync"
import { useServer } from "@/context/server"
import { useLanguage } from "@/context/language"
import { authHeaders } from "@/utils/server"
import { localizeAgentName } from "@/utils/agent-i18n"
import { ProviderModelSelect, ensureProject } from "@/components/dialog-create-task"

type ScheduleType = "once" | "interval" | "daily"

// Format a Date into the value expected by <input type="datetime-local">
function toLocalInput(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function DialogCreateScheduledTask(props: {
  onCreated?: () => void
  defaultDirectory?: string
}) {
  const dialog = useDialog()
  const sdk = useGlobalSDK()
  const sync = useGlobalSync()
  const server = useServer()
  const language = useLanguage()

  const projects = createMemo(() => (sync.data.project ?? []).filter((p) => p.worktree !== "/"))
  const [directory, setDirectory] = createSignal(props.defaultDirectory ?? "")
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

  const [type, setType] = createSignal<ScheduleType>("once")
  // once: a datetime ~10 minutes in the future by default
  const [runAtLocal, setRunAtLocal] = createSignal(toLocalInput(new Date(Date.now() + 10 * 60 * 1000)))
  const [intervalMinutes, setIntervalMinutes] = createSignal(60)
  const [dailyTime, setDailyTime] = createSignal("09:00")

  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")

  const [agents] = createResource(async () => {
    const r = await sdk.client.app.agents().catch(() => null)
    const list = (r?.data ?? []) as Array<{ name: string; mode: string; hidden?: boolean }>
    return list.filter((a) => !a.hidden)
  })

  const valid = createMemo(() => {
    if (name().trim().length === 0 || prompt().trim().length === 0) return false
    if (type() === "once") return !!runAtLocal()
    if (type() === "interval") return intervalMinutes() >= 1
    if (type() === "daily") return /^\d{1,2}:\d{2}$/.test(dailyTime())
    return false
  })

  async function submit(e: SubmitEvent) {
    e.preventDefault()
    if (!valid() || submitting()) return
    setSubmitting(true)
    setError("")
    try {
      const title = name().trim()
      let dir = directory()
      if (!dir || dir === "/") {
        const conn = server.current
        if (!conn) throw new Error("未连接服务")
        dir = await ensureProject({ url: sdk.url, conn, taskName: title })
        setDirectory(dir)
      }

      const body: Record<string, unknown> = {
        name: title,
        prompt: prompt().trim(),
        directory: dir,
        agent: agent(),
        type: type(),
        enabled: true,
      }
      if (providerID() && modelID()) body.model = { providerID: providerID(), modelID: modelID() }
      if (minMessages() > 0) body.minMessages = minMessages()
      if (type() === "once") {
        const ts = new Date(runAtLocal()).getTime()
        if (isNaN(ts)) throw new Error("执行时间无效")
        body.runAt = ts
      } else if (type() === "interval") {
        body.intervalMinutes = intervalMinutes()
      } else {
        body.dailyTime = dailyTime()
      }

      const res = await fetch(`${server.url}/global/schedule`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { errors?: Array<{ message?: string }> } | null
        throw new Error(data?.errors?.[0]?.message ?? `创建定时任务失败 (${res.status})`)
      }

      showToast({ variant: "success", title: "定时任务已创建", description: title })
      props.onCreated?.()
      dialog.close()
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      setError(message)
      showToast({ variant: "error", title: "创建定时任务失败", description: message })
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <Dialog title="新建定时任务" class="w-full max-w-[580px] mx-auto">
      <form onSubmit={submit} class="flex flex-col h-full min-h-0">
        <div class="flex-1 min-h-0 overflow-y-auto">
          {/* Basic Info */}
          <div class="flex flex-col gap-4 px-6 pb-5">
            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">任务名称</label>
              <input
                type="text"
                class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base placeholder:text-text-weaker transition-colors"
                placeholder="例如：每日扫描登录接口"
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

          {/* Scheduling */}
          <div class="border-t border-border-weak-base mx-6" />
          <div class="flex flex-col gap-4 px-6 py-5">
            <div class="flex items-center gap-1.5 text-11-medium text-text-weaker uppercase tracking-wider">
              <Icon name="refresh" size="small" />
              <span>定时设置</span>
            </div>

            <div class="flex flex-col gap-1.5">
              <label class="text-12-medium text-text-base">触发方式</label>
              <select
                class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                value={type()}
                onChange={(e) => setType(e.currentTarget.value as ScheduleType)}
              >
                <option value="once">一次性（指定时间执行一次）</option>
                <option value="interval">周期间隔（每隔 N 分钟）</option>
                <option value="daily">每天定时（指定时刻）</option>
              </select>
            </div>

            <Show when={type() === "once"}>
              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">执行时间</label>
                <input
                  type="datetime-local"
                  class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                  value={runAtLocal()}
                  onInput={(e) => setRunAtLocal(e.currentTarget.value)}
                />
              </div>
            </Show>

            <Show when={type() === "interval"}>
              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">间隔（分钟）</label>
                <div class="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="10080"
                    value={intervalMinutes()}
                    onInput={(e) => setIntervalMinutes(parseInt(e.currentTarget.value) || 1)}
                    class="w-24 px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors tabular-nums"
                  />
                  <span class="text-12-regular text-text-weak">每隔该分钟数重复执行一次。</span>
                </div>
              </div>
            </Show>

            <Show when={type() === "daily"}>
              <div class="flex flex-col gap-1.5">
                <label class="text-12-medium text-text-base">每天执行时刻</label>
                <input
                  type="time"
                  class="w-32 px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded-lg outline-none focus:border-border-interactive-base transition-colors"
                  value={dailyTime()}
                  onInput={(e) => setDailyTime(e.currentTarget.value)}
                />
              </div>
            </Show>
          </div>

          {/* Configuration */}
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

        {/* Footer */}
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
                <Show when={submitting()} fallback={<span>创建定时任务</span>}>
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

type ScheduledTask = {
  id: string
  name: string
  directory: string
  type: ScheduleType
  runAt?: number
  intervalMinutes?: number
  dailyTime?: string
  enabled: boolean
  nextRun: number
  lastRun?: number
  lastError?: string
  runCount: number
}

function describeSchedule(t: ScheduledTask): string {
  if (t.type === "once") return `一次性 · ${t.runAt ? new Date(t.runAt).toLocaleString("zh-CN", { hour12: false }) : "-"}`
  if (t.type === "interval") return `每隔 ${t.intervalMinutes ?? "-"} 分钟`
  return `每天 ${t.dailyTime ?? "-"}`
}

export function DialogScheduledTasks(props: { onChanged?: () => void }) {
  const server = useServer()

  const [tasks, { refetch }] = createResource(async () => {
    const res = await fetch(`${server.url}/global/schedule`, { headers: authHeaders(server) })
    if (!res.ok) throw new Error(`加载失败 (${res.status})`)
    return (await res.json()) as ScheduledTask[]
  })

  const patch = async (id: string, body: Record<string, unknown>) => {
    await fetch(`${server.url}/global/schedule/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify(body),
    }).catch(() => {})
    await refetch()
    props.onChanged?.()
  }

  const runNow = async (id: string) => {
    await fetch(`${server.url}/global/schedule/${id}/run`, {
      method: "POST",
      headers: authHeaders(server),
    }).catch(() => {})
    showToast({ variant: "success", title: "已触发执行" })
    await refetch()
    props.onChanged?.()
  }

  const remove = async (id: string) => {
    await fetch(`${server.url}/global/schedule/${id}`, {
      method: "DELETE",
      headers: authHeaders(server),
    }).catch(() => {})
    await refetch()
    props.onChanged?.()
  }

  return (
    <Dialog title="定时任务" class="w-full max-w-[640px] mx-auto">
      <div class="flex flex-col h-full min-h-0">
        <div class="flex-1 min-h-0 overflow-y-auto px-6 py-4">
          <Show
            when={(tasks() ?? []).length > 0}
            fallback={
              <div class="flex flex-col items-center gap-3 py-16 text-text-weaker">
                <Icon name="refresh" size="large" />
                <span class="text-13-regular">暂无定时任务</span>
              </div>
            }
          >
            <div class="flex flex-col gap-2">
              <For each={tasks() ?? []}>
                {(t) => (
                  <div class="flex items-center gap-3 px-4 py-3 bg-surface-raised-base rounded-lg border border-border-weak-base">
                    <div class="flex-1 min-w-0">
                      <div class="flex items-center gap-2">
                        <span class="text-13-medium text-text-strong truncate">{t.name}</span>
                        <Show when={!t.enabled}>
                          <span class="text-11-regular text-text-weaker px-1.5 py-0.5 rounded bg-surface-inset-base">已停用</span>
                        </Show>
                      </div>
                      <div class="text-12-regular text-text-weak mt-0.5 truncate">
                        {describeSchedule(t)}
                        <Show when={t.enabled}>
                          <span> · 下次 {new Date(t.nextRun).toLocaleString("zh-CN", { hour12: false })}</span>
                        </Show>
                        <Show when={t.runCount > 0}>
                          <span> · 已运行 {t.runCount} 次</span>
                        </Show>
                      </div>
                      <Show when={t.lastError}>
                        <div class="text-12-regular text-text-critical mt-0.5 truncate">错误：{t.lastError}</div>
                      </Show>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                      <Button variant="ghost" size="small" onClick={() => runNow(t.id)}>
                        立即运行
                      </Button>
                      <Button variant="ghost" size="small" onClick={() => patch(t.id, { enabled: !t.enabled })}>
                        {t.enabled ? "停用" : "启用"}
                      </Button>
                      <Button variant="ghost" size="small" onClick={() => remove(t.id)}>
                        删除
                      </Button>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </div>
      </div>
    </Dialog>
  )
}
