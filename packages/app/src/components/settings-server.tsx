import { createMemo, createResource, createSignal, For, Show } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { ServerConnection, useServer } from "@/context/server"
import { DialogSelectServer } from "@/components/dialog-select-server"
import { authHeaders } from "@/utils/server"

export function SettingsServer() {
  const server = useServer()
  const dialog = useDialog()

  const items = createMemo(() => {
    const current = server.current
    const list = server.list
    if (!current) return list
    const currentKey = ServerConnection.key(current)
    if (!list.find((x) => ServerConnection.key(x) === currentKey)) return [current, ...list]
    return [current, ...list.filter((x) => ServerConnection.key(x) !== currentKey)]
  })

  const openManageDialog = () => {
    dialog.show(() => <DialogSelectServer />)
  }

  return (
    <div class="flex h-full w-full overflow-hidden">
      {/* 左侧：服务器列表 */}
      <aside class="shrink-0 w-[280px] border-r border-border-weak-base bg-surface-panel overflow-y-auto">
        <div class="px-3 pt-3 pb-2 flex items-center justify-between gap-2">
          <span class="text-[11px] font-semibold uppercase tracking-wider text-text-weaker">服务器列表</span>
          <Button variant="ghost" class="h-6 px-1.5" onClick={openManageDialog}>
            <Icon name="plus-small" size="small" />
            <span class="text-[12px]">添加</span>
          </Button>
        </div>
        <Show
          when={items().length > 0}
          fallback={
            <div class="p-6 text-center">
              <div class="text-[13px] text-text-weak mb-3">尚未配置任何服务器</div>
              <Button onClick={openManageDialog}>添加服务器</Button>
            </div>
          }
        >
          <div class="flex flex-col gap-1 px-3 pb-3">
            <For each={items()}>
              {(conn) => {
                const key = () => ServerConnection.key(conn)
                const active = () => server.key === key()
                const name = () => conn.displayName || conn.http.url
                const url = () => conn.http.url
                return (
                  <button
                    type="button"
                    classList={{
                      "flex flex-col gap-1 rounded-lg px-3 py-2.5 text-left transition-colors cursor-pointer w-full":
                        true,
                      "bg-surface-brand-base/15 border border-border-brand-base/30": active(),
                      "hover:bg-surface-base-hover border border-transparent": !active(),
                    }}
                    onClick={() => server.setActive(key())}
                  >
                    <div class="flex items-center gap-2">
                      <span
                        classList={{
                          "size-1.5 rounded-full shrink-0": true,
                          "bg-icon-success-base": active() && server.healthy() === true,
                          "bg-icon-critical-base": active() && server.healthy() === false,
                          "bg-border-weak-base": !active() || server.healthy() === undefined,
                        }}
                      />
                      <span class="text-[13px] font-medium text-text-strong truncate">{name()}</span>
                      <Show when={active()}>
                        <span class="ml-auto text-[10px] px-1.5 py-0.5 rounded bg-surface-brand-base/20 text-text-interactive-base shrink-0">
                          当前
                        </span>
                      </Show>
                    </div>
                    <span class="text-[11px] text-text-weaker truncate">{url()}</span>
                  </button>
                )
              }}
            </For>
          </div>
        </Show>
      </aside>
      {/* 右侧：当前服务器详情 */}
      <div class="flex-1 min-w-0 overflow-y-auto p-6">
        <Show
          when={server.current}
          fallback={
            <div class="h-full flex flex-col items-center justify-center text-center gap-3">
              <Icon name="server" size="large" class="text-icon-weak" />
              <div class="text-[14px] text-text-weak">请在左侧选择或添加服务器</div>
            </div>
          }
        >
          {(current) => {
            const conn = current()
            return (
              <div class="flex flex-col gap-6 max-w-2xl">
                <div class="flex flex-col gap-2">
                  <span class="text-[11px] font-semibold uppercase tracking-wider text-text-weaker">当前服务器</span>
                  <div class="text-[18px] font-bold text-text-strong">{conn.displayName || conn.http.url}</div>
                  <div class="text-[13px] text-text-weak font-mono">{conn.http.url}</div>
                </div>

                <div class="grid grid-cols-2 gap-4">
                  <div class="flex flex-col gap-1 p-4 bg-surface-raised-strong rounded-lg">
                    <span class="text-[11px] text-text-weaker">连接状态</span>
                    <div class="flex items-center gap-2">
                      <span
                        classList={{
                          "size-2 rounded-full": true,
                          "bg-icon-success-base": server.healthy() === true,
                          "bg-icon-critical-base": server.healthy() === false,
                          "bg-border-weak-base": server.healthy() === undefined,
                        }}
                      />
                      <span class="text-[14px] font-semibold text-text-strong">
                        {server.healthy() === true ? "正常" : server.healthy() === false ? "不可达" : "检查中"}
                      </span>
                    </div>
                  </div>
                  <div class="flex flex-col gap-1 p-4 bg-surface-raised-strong rounded-lg">
                    <span class="text-[11px] text-text-weaker">位置</span>
                    <div class="text-[14px] font-semibold text-text-strong">
                      {server.isLocal() ? "本地" : "远端"}
                    </div>
                  </div>
                </div>

                <Show when={conn.http.username}>
                  <div class="flex flex-col gap-2 p-4 bg-surface-raised-strong rounded-lg">
                    <span class="text-[11px] text-text-weaker">用户名</span>
                    <div class="text-[13px] text-text-base font-mono">{conn.http.username}</div>
                  </div>
                </Show>

                <div class="flex gap-2 pt-2">
                  <Button onClick={openManageDialog}>
                    <Icon name="edit" size="small" />
                    <span>编辑 / 管理</span>
                  </Button>
                  <Show when={server.list.length > 1}>
                    <Button
                      variant="secondary"
                      onClick={() => {
                        if (confirm(`确定要移除服务器 "${conn.displayName || conn.http.url}" 吗？`)) {
                          server.remove(ServerConnection.key(conn))
                        }
                      }}
                    >
                      <Icon name="trash" size="small" />
                      <span>移除</span>
                    </Button>
                  </Show>
                </div>

                <WebAuthSection />
              </div>
            )
          }}
        </Show>
      </div>
    </div>
  )
}

function WebAuthSection() {
  const server = useServer()

  type AuthStatus = { enabled: boolean; username: string; source: "config" | "env" | "none" }

  const [status, { refetch }] = createResource<AuthStatus>(async () => {
    const res = await fetch(`${server.url}/auth/web`, {
      headers: authHeaders(server),
    })
    if (!res.ok) throw new Error("failed")
    return res.json()
  })

  const [password, setPassword] = createSignal("")
  const [username, setUsername] = createSignal("")
  const [saving, setSaving] = createSignal(false)
  const [error, setError] = createSignal("")

  const handleSet = async () => {
    if (!password()) return
    setSaving(true)
    setError("")
    try {
      const body: Record<string, string> = { password: password() }
      if (username()) body.username = username()
      const res = await fetch(`${server.url}/auth/web`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        setError("设置失败")
        return
      }
      setPassword("")
      setUsername("")
      refetch()
    } catch {
      setError("请求失败")
    } finally {
      setSaving(false)
    }
  }

  const handleClear = async () => {
    if (!confirm("确定要关闭 Web 密码登录吗？")) return
    setSaving(true)
    setError("")
    try {
      await fetch(`${server.url}/auth/web`, {
        method: "DELETE",
        headers: authHeaders(server),
      })
      refetch()
    } catch {
      setError("请求失败")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div class="flex flex-col gap-3 pt-4 border-t border-border-weak-base">
      <div class="flex items-center gap-2">
        <Icon name="shield-alert" size="small" class="text-icon-weak" />
        <span class="text-[14px] font-semibold text-text-strong">Web 密码登录</span>
      </div>

      <Show when={status.loading}>
        <div class="text-[12px] text-text-weaker">加载中...</div>
      </Show>

      <Show when={!status.loading && status()}>
        {(s) => (
          <>
            <div class="flex items-center gap-2 p-3 bg-surface-raised-strong rounded-lg">
              <span
                classList={{
                  "size-2 rounded-full": true,
                  "bg-icon-success-base": s().enabled,
                  "bg-border-weak-base": !s().enabled,
                }}
              />
              <span class="text-[13px] text-text-base">
                {s().enabled
                  ? `已启用 (${s().source === "env" ? "环境变量" : "配置文件"}, 用户名: ${s().username})`
                  : "未启用"}
              </span>
            </div>

            <Show when={s().source === "env" && s().enabled}>
              <div class="text-[11px] text-text-weaker">
                当前密码由环境变量设置，如需通过界面管理请设置新密码覆盖。
              </div>
            </Show>

            <div class="flex flex-col gap-2">
              <div class="flex gap-2">
                <input
                  type="text"
                  placeholder="用户名 (默认 hivehack)"
                  value={username()}
                  onInput={(e) => setUsername(e.currentTarget.value)}
                  class="flex-1 px-3 py-1.5 text-[13px] bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
                />
                <input
                  type="password"
                  placeholder="输入新密码"
                  value={password()}
                  onInput={(e) => setPassword(e.currentTarget.value)}
                  onKeyDown={(e) => { if (e.key === "Enter") handleSet() }}
                  class="flex-1 px-3 py-1.5 text-[13px] bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
                />
              </div>
              <div class="flex gap-2">
                <Button disabled={!password() || saving()} onClick={handleSet}>
                  {saving() ? "保存中..." : "设置密码"}
                </Button>
                <Show when={s().enabled && s().source === "config"}>
                  <Button variant="secondary" disabled={saving()} onClick={handleClear}>
                    关闭密码
                  </Button>
                </Show>
              </div>
              <Show when={error()}>
                <div class="text-[12px] text-text-critical-base">{error()}</div>
              </Show>
            </div>
          </>
        )}
      </Show>
    </div>
  )
}

