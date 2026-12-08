import { Component, For, Show, createResource } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"

type ToolStatus = {
  name: string
  description: string
  linuxInstall: string
  macInstall: string
  winSuggestion: string
  isInstalled: boolean
  path: string
  platform: string
}

export const SettingsToolsStatus: Component = () => {
  const server = useServer()

  const [tools, { refetch }] = createResource<ToolStatus[]>(async () => {
    const res = await fetch(`${server.url}/config/tools/status`, {
      headers: authHeaders(server),
    })
    if (!res.ok) throw new Error("获取工具状态失败")
    return res.json()
  })

  const copyText = (text: string) => {
    navigator.clipboard.writeText(text)
    showToast({
      title: "已复制到剪贴板",
      description: text,
    })
  }

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex items-center justify-between gap-4 px-4 py-8 sm:p-8 max-w-[720px] mx-auto w-full">
          <div class="flex flex-col gap-1">
            <h2 class="text-16-medium text-text-strong">工具状态检测</h2>
            <p class="text-14-regular text-text-weak">
              检测当前系统环境中的常用安全测试工具安装状态
            </p>
          </div>
          <Button
            variant="secondary"
            size="small"
            onClick={() => refetch()}
            disabled={tools.loading}
            class="flex items-center gap-1.5 shrink-0"
          >
            <Show when={tools.loading} fallback={<Icon name="refresh" size="small" />}>
              <Spinner class="size-3.5" />
            </Show>
            <span>刷新</span>
          </Button>
        </div>
      </div>

      <div class="flex flex-col gap-6 px-4 py-6 sm:p-8 sm:pt-0 max-w-[720px] mx-auto w-full">
        <Show
          when={!tools.error}
          fallback={
            <div class="p-6 text-center border border-border-weak-base rounded-lg bg-surface-raised-base">
              <Icon name="shield-alert" size="large" class="text-icon-critical-base mx-auto mb-2" />
              <div class="text-[14px] text-text-weak mb-1">无法连接到服务器以检测工具状态</div>
              <div class="text-[12px] text-text-weaker font-mono">{String(tools.error)}</div>
            </div>
          }
        >
          <Show
            when={!tools.loading || tools()}
            fallback={
              <div class="size-full flex flex-col items-center justify-center min-h-[200px] gap-3">
                <Spinner class="size-8 text-icon-brand-base" />
                <span class="text-12-regular text-text-weaker animate-pulse">正在检测工具状态…</span>
              </div>
            }
          >
            <div class="flex flex-col gap-4">
              <For each={tools()}>
                {(tool) => {
                  const installCmd = () => {
                    if (tool.platform === "darwin") return tool.macInstall
                    return tool.linuxInstall
                  }

                  return (
                    <div class="flex flex-col gap-3 p-4 border border-border-weak-base rounded-lg bg-surface-raised-base transition-colors hover:border-border-brand-base/20">
                      <div class="flex items-start justify-between gap-4">
                        <div class="flex flex-col gap-1 min-w-0">
                          <div class="flex items-center gap-2">
                            <span class="text-15-semibold text-text-strong font-mono">{tool.name}</span>
                            <Show
                              when={tool.isInstalled}
                              fallback={
                                <span class="px-2 py-0.5 rounded text-[11px] font-medium bg-surface-critical-base/10 text-text-critical-base border border-border-critical-base/20 shrink-0">
                                  未安装 / 未找到
                                </span>
                              }
                            >
                              <span class="px-2 py-0.5 rounded text-[11px] font-medium bg-surface-success-base/10 text-text-success-base border border-border-success-base/20 shrink-0">
                                已安装
                              </span>
                            </Show>
                          </div>
                          <span class="text-13-regular text-text-weak">{tool.description}</span>
                        </div>
                      </div>

                      <Show
                        when={tool.isInstalled}
                        fallback={
                          <div class="mt-1 flex flex-col gap-2 p-3 rounded bg-surface-base border border-border-weak-base/50">
                            <Show
                              when={tool.platform === "win32"}
                              fallback={
                                <>
                                  <div class="flex items-center justify-between gap-2">
                                    <span class="text-12-medium text-text-weak">检测到 {tool.platform} 系统，安装命令：</span>
                                    <Button
                                      variant="ghost"
                                      size="small"
                                      class="h-6 px-1.5 text-11-medium"
                                      onClick={() => copyText(installCmd())}
                                    >
                                      复制命令
                                    </Button>
                                  </div>
                                  <div class="px-2 py-1.5 rounded bg-surface-raised-strong text-12-regular text-text-strong font-mono break-all select-all">
                                    {installCmd()}
                                  </div>
                                </>
                              }
                            >
                              <div class="flex flex-col gap-1 text-12-regular text-text-weak">
                                <span class="text-12-medium text-text-critical-base">Windows 系统提示：</span>
                                <p class="leading-relaxed">{tool.winSuggestion}</p>
                              </div>
                            </Show>
                          </div>
                        }
                      >
                        <div class="flex flex-col gap-1 p-2.5 rounded bg-surface-base/50 border border-border-weak-base/30 text-11-regular text-text-weaker font-mono truncate">
                          <span class="text-[10px] text-text-weaker uppercase font-sans">可执行文件路径</span>
                          <span class="text-text-weak truncate select-all">{tool.path}</span>
                        </div>
                      </Show>
                    </div>
                  )
                }}
              </For>
            </div>
          </Show>
        </Show>
      </div>
    </div>
  )
}
