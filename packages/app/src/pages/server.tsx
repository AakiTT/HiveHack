import { createMemo, For, Show } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { ServerConnection, useServer } from "@/context/server"
import { DialogSelectServer } from "@/components/dialog-select-server"

export default function ServerPage() {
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
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      <div class="shrink-0 px-6 py-4 border-b border-border-weak-base flex items-start justify-between gap-4">
        <div>
          <h1 class="text-[20px] font-bold text-text-strong leading-tight">服务器</h1>
          <p class="text-[13px] text-text-weak mt-0.5">管理已连接的 HiveHack 服务器</p>
        </div>
        <Button onClick={openManageDialog}>
          <Icon name="plus-small" size="small" />
          <span>添加 / 管理</span>
        </Button>
      </div>
      <div class="flex-1 min-h-0 w-full flex overflow-hidden">
        {/* 左侧：服务器列表 */}
        <aside class="shrink-0 w-[320px] border-r border-border-weak-base bg-surface-panel overflow-y-auto">
          <Show
            when={items().length > 0}
            fallback={
              <div class="p-6 text-center">
                <div class="text-[13px] text-text-weak mb-3">尚未配置任何服务器</div>
                <Button onClick={openManageDialog}>添加服务器</Button>
              </div>
            }
          >
            <div class="flex flex-col gap-1 p-3">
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
                </div>
              )
            }}
          </Show>
        </div>
      </div>
    </div>
  )
}
