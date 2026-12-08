import { Component, Show, createMemo, createResource, createSignal, onMount, type JSX } from "solid-js"
import { Button } from "@hivehack-io/ui/button"
import { useDialog } from "@hivehack-io/ui/context/dialog"
import { Dialog } from "@hivehack-io/ui/dialog"
import { Icon } from "@hivehack-io/ui/icon"
import { Switch } from "@hivehack-io/ui/switch"
import { Tooltip } from "@hivehack-io/ui/tooltip"
import { showToast } from "@hivehack-io/ui/toast"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { useSettings } from "@/context/settings"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"

export const SettingsGeneral: Component = () => {
  const language = useLanguage()
  const platform = usePlatform()
  const settings = useSettings()
  const server = useServer()
  const dialog = useDialog()

  const linux = createMemo(() => platform.platform === "desktop" && platform.os === "linux")

  // Sync persisted runtime settings to backend on mount (covers server restart)
  onMount(() => {
    const proxy = settings.general.httpProxy()
    if (proxy) {
      void fetch(`${server.url}/config/http-proxy`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify({ proxy }),
      }).catch(() => {})
    }
    void fetch(`${server.url}/config/task-concurrency`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({ max: settings.general.maxTaskConcurrency() }),
    }).catch(() => {})
    void fetch(`${server.url}/config/max-response-size`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({ maxMB: settings.general.maxResponseSize() }),
    }).catch(() => {})
    void fetch(`${server.url}/config/bash-timeout`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
      body: JSON.stringify({
        timeoutMs: settings.general.bashTimeoutMins() * 60 * 1000,
        retryOnTimeout: settings.general.bashRetryOnTimeout(),
        maxRetries: settings.general.bashMaxRetries(),
      }),
    }).catch(() => {})
    void fetch(`${server.url}/config/web-listen`, { headers: authHeaders(server) })
      .then((res) => res.json() as Promise<{ host: string; port: number }>)
      .then((data) => {
        if (data.host) settings.general.setWebHost(data.host)
        if (data.port) settings.general.setWebPort(data.port)
      })
      .catch(() => {})
  })

  const NotificationsSection = () => (
    <div class="flex flex-col gap-1">
      <h3 class="text-14-medium text-text-strong pb-2">{language.t("settings.general.section.notifications")}</h3>

      <div class="bg-surface-raised-base px-4 rounded-lg">
        <SettingsRow
          title={language.t("settings.general.notifications.agent.title")}
          description={language.t("settings.general.notifications.agent.description")}
        >
          <div data-action="settings-notifications-agent">
            <Switch
              checked={settings.notifications.agent()}
              onChange={(checked) => settings.notifications.setAgent(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.notifications.permissions.title")}
          description={language.t("settings.general.notifications.permissions.description")}
        >
          <div data-action="settings-notifications-permissions">
            <Switch
              checked={settings.notifications.permissions()}
              onChange={(checked) => settings.notifications.setPermissions(checked)}
            />
          </div>
        </SettingsRow>

        <SettingsRow
          title={language.t("settings.general.notifications.errors.title")}
          description={language.t("settings.general.notifications.errors.description")}
        >
          <div data-action="settings-notifications-errors">
            <Switch
              checked={settings.notifications.errors()}
              onChange={(checked) => settings.notifications.setErrors(checked)}
            />
          </div>
        </SettingsRow>
      </div>
    </div>
  )


  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar px-4 pb-10 sm:px-10 sm:pb-10">
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex flex-col gap-1 pt-6 pb-8">
          <h2 class="text-16-medium text-text-strong">{language.t("settings.tab.general")}</h2>
        </div>
      </div>

      <div class="flex flex-col gap-8 w-full">
        <NotificationsSection />

        {/* Vulnerability Notification */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">漏洞通知</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="启用漏洞通知"
              description="开启后，发现新漏洞时将按下方选项进行提醒。"
            >
              <div data-action="settings-vuln-notify">
                <Switch
                  checked={settings.notifications.vulnerability()}
                  onChange={(checked) => settings.notifications.setVulnerability(checked)}
                />
              </div>
            </SettingsRow>

            <SettingsRow
              title="右下角弹窗通知"
              description="当发现新漏洞时，在右下角显示弹窗通知。"
            >
              <div data-action="settings-vuln-popup">
                <Switch
                  checked={settings.notifications.vulnerabilityPopup()}
                  onChange={(checked) => settings.notifications.setVulnerabilityPopup(checked)}
                />
              </div>
            </SettingsRow>

            <SettingsRow
              title="最低提醒等级"
              description="仅当漏洞等级 >= 所选等级时才触发通知。"
            >
              <select
                value={settings.notifications.vulnerabilityMinSeverity()}
                onChange={(e) =>
                  settings.notifications.setVulnerabilityMinSeverity(
                    e.currentTarget.value as "critical" | "high" | "medium" | "low" | "info",
                  )
                }
                class="px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
              >
                <option value="critical">严重 (Critical)</option>
                <option value="high">高危 (High)</option>
                <option value="medium">中危 (Medium)</option>
                <option value="low">低危 (Low)</option>
                <option value="info">信息 (Info)</option>
              </select>
            </SettingsRow>

            <SettingsRow
              title="播放声音"
              description="发现漏洞时播放提示音。"
            >
              <div data-action="settings-vuln-sound">
                <Switch
                  checked={settings.sounds.vulnerabilityEnabled()}
                  onChange={(checked) => settings.sounds.setVulnerabilityEnabled(checked)}
                />
              </div>
            </SettingsRow>

            <SettingsRow
              title="测试通知"
              description="发送一条测试通知，验证右下角弹窗是否正常。"
            >
              <div data-action="settings-vuln-test">
                <Button
                  variant="secondary"
                  size="small"
                  onClick={() =>
                    void platform.notify(
                      language.t("notification.vulnerability.found.title"),
                      language.t("notification.vulnerability.found.description", {
                        title: "[HIGH] 测试通知",
                        projectName: "HiveHack",
                        more: "",
                      }),
                      "/",
                      true,
                    )
                  }
                >
                  发送测试通知
                </Button>
              </div>
            </SettingsRow>
          </div>
        </div>

        {/* 权限自动确认 */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">权限确认</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="自动允许一次 (倒计时)"
              description="出现操作权限确认框时，倒计时结束仍未操作则默认自动选择“允许一次”。"
            >
              <div data-action="settings-perm-countdown-enable">
                <Switch
                  checked={settings.permissions.countdownEnabled()}
                  onChange={(checked) => settings.permissions.setCountdownEnabled(checked)}
                />
              </div>
            </SettingsRow>

            <Show when={settings.permissions.countdownEnabled()}>
              <SettingsRow
                title="自定义倒计时"
                description="自动选择“允许一次”的等待秒数。默认为 3 秒。范围：1 ~ 60 秒。"
              >
                <div class="flex items-center gap-2">
                  <input
                    type="number"
                    min="1"
                    max="60"
                    value={settings.permissions.countdownDuration()}
                    onChange={(e) => {
                      const v = parseInt(e.currentTarget.value)
                      if (!isNaN(v) && v >= 1 && v <= 60) {
                        settings.permissions.setCountdownDuration(v)
                      }
                    }}
                    class="w-20 px-2 py-1 text-13-regular text-center bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
                  />
                  <span class="text-12-regular text-text-weak">秒</span>
                </div>
              </SettingsRow>
            </Show>
          </div>
        </div>

        {/* Shell 执行超时 */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">Shell 执行</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="默认超时时间"
              description="Shell 命令的最大执行时间，超时后自动终止。默认 5 分钟。范围：1 ~ 60 分钟。"
            >
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  max="60"
                  value={settings.general.bashTimeoutMins()}
                  onChange={(e) => {
                    const v = parseInt(e.currentTarget.value)
                    if (!isNaN(v) && v >= 1 && v <= 60) {
                      settings.general.setBashTimeoutMins(v)
                      void fetch(`${server.url}/config/bash-timeout`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json", ...authHeaders(server) },
                        body: JSON.stringify({
                          timeoutMs: v * 60 * 1000,
                          retryOnTimeout: settings.general.bashRetryOnTimeout(),
                          maxRetries: settings.general.bashMaxRetries(),
                        }),
                      }).catch(() => {})
                    }
                  }}
                  class="w-20 px-2 py-1 text-13-regular text-center bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
                />
                <span class="text-12-regular text-text-weak">分钟</span>
              </div>
            </SettingsRow>

            <SettingsRow
              title="超时自动重试"
              description="命令超时后自动重新执行，适用于耗时不稳定的任务（如网络扫描）。"
            >
              <div data-action="settings-bash-retry">
                <Switch
                  checked={settings.general.bashRetryOnTimeout()}
                  onChange={(checked) => {
                    settings.general.setBashRetryOnTimeout(checked)
                    void fetch(`${server.url}/config/bash-timeout`, {
                      method: "PUT",
                      headers: { "Content-Type": "application/json", ...authHeaders(server) },
                      body: JSON.stringify({
                        timeoutMs: settings.general.bashTimeoutMins() * 60 * 1000,
                        retryOnTimeout: checked,
                        maxRetries: settings.general.bashMaxRetries(),
                      }),
                    }).catch(() => {})
                  }}
                />
              </div>
            </SettingsRow>

            <Show when={settings.general.bashRetryOnTimeout()}>
              <SettingsRow
                title="最大重试次数"
                description="超时后最多重试的次数（不含首次执行）。范围：1 ~ 10。"
              >
                <div class="flex items-center gap-2">
                  <select
                    value={settings.general.bashMaxRetries()}
                    onChange={(e) => {
                      const v = parseInt(e.currentTarget.value)
                      if (!isNaN(v)) {
                        settings.general.setBashMaxRetries(v)
                        void fetch(`${server.url}/config/bash-timeout`, {
                          method: "PUT",
                          headers: { "Content-Type": "application/json", ...authHeaders(server) },
                          body: JSON.stringify({
                            timeoutMs: settings.general.bashTimeoutMins() * 60 * 1000,
                            retryOnTimeout: settings.general.bashRetryOnTimeout(),
                            maxRetries: v,
                          }),
                        }).catch(() => {})
                      }
                    }}
                    class="px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
                  >
                    <option value="1">1 次</option>
                    <option value="2">2 次</option>
                    <option value="3">3 次</option>
                    <option value="5">5 次</option>
                    <option value="10">10 次</option>
                  </select>
                </div>
              </SettingsRow>
            </Show>
          </div>
        </div>

        {/* Task Concurrency */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">任务并发</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="最大并发数"
              description="同时运行的最大任务数量。超出限制的任务将排队等待。"
            >
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  max="50"
                  value={settings.general.maxTaskConcurrency()}
                  onChange={(e) => {
                    const v = parseInt(e.currentTarget.value)
                    if (!isNaN(v) && v >= 1 && v <= 50) {
                      settings.general.setMaxTaskConcurrency(v)
                      // Sync to server
                      void fetch(`${server.url}/config/task-concurrency`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json", ...authHeaders(server) },
                        body: JSON.stringify({ max: v }),
                      }).catch(() => {})
                    }
                  }}
                  class="w-16 px-2 py-1 text-13-regular text-center bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
                />
              </div>
            </SettingsRow>
          </div>
        </div>

        {/* Max Response Size */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">响应限制</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="最大响应大小 (MB)"
              description="WebFetch 工具允许的最大响应体积。超出此限制的响应将被拒绝。默认 5MB。"
            >
              <div class="flex items-center gap-2">
                <input
                  type="number"
                  min="1"
                  max="100"
                  value={settings.general.maxResponseSize()}
                  onChange={(e) => {
                    const v = parseInt(e.currentTarget.value)
                    if (!isNaN(v) && v >= 1 && v <= 100) {
                      settings.general.setMaxResponseSize(v)
                      // Sync to server
                      void fetch(`${server.url}/config/max-response-size`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json", ...authHeaders(server) },
                        body: JSON.stringify({ maxMB: v }),
                      }).catch(() => {})
                    }
                  }}
                  class="w-16 px-2 py-1 text-13-regular text-center bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong"
                />
                <span class="text-12-regular text-text-weak">MB</span>
              </div>
            </SettingsRow>
          </div>
        </div>

        {/* Web 界面监听地址 */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">Web 界面</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="监听地址"
              description="Web 界面监听的 IP 地址。0.0.0.0 表示所有网卡，127.0.0.1 仅限本机。修改后需重启生效。"
            >
              <div class="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="0.0.0.0"
                  value={settings.general.webHost()}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim()
                    settings.general.setWebHost(v)
                    void fetch(`${server.url}/config/web-listen`, {
                      method: "PUT",
                      headers: { "Content-Type": "application/json", ...authHeaders(server) },
                      body: JSON.stringify({ host: v, port: settings.general.webPort() }),
                    }).catch(() => {})
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur()
                  }}
                  class="w-32 px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong placeholder:text-text-weak"
                />
                <span class="text-text-weak">:</span>
                <input
                  type="number"
                  min="1"
                  max="65535"
                  value={settings.general.webPort()}
                  onBlur={(e) => {
                    const v = parseInt(e.currentTarget.value)
                    if (!isNaN(v) && v >= 1 && v <= 65535) {
                      settings.general.setWebPort(v)
                      void fetch(`${server.url}/config/web-listen`, {
                        method: "PUT",
                        headers: { "Content-Type": "application/json", ...authHeaders(server) },
                        body: JSON.stringify({ host: settings.general.webHost(), port: v }),
                      }).catch(() => {})
                    }
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur()
                  }}
                  class="w-20 px-2 py-1 text-13-regular text-center bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
                />
              </div>
            </SettingsRow>
            <div class="flex items-center gap-1.5 py-2 text-12-regular text-text-weak">
              <Icon name="help" size="small" />
              <span>修改监听地址或端口后，需要重启应用才能生效。</span>
            </div>
          </div>
        </div>

        {/* HTTP Proxy */}
        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">HTTP 代理</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="代理地址"
              description="当 WebFetch / WebSearch 无法直连目标时，自动通过此代理重试。留空则禁用。格式：http://host:port 或 socks5://host:port"
            >
              <div class="flex items-center gap-2">
                <input
                  type="text"
                  placeholder="http://127.0.0.1:7890"
                  value={settings.general.httpProxy()}
                  onBlur={(e) => {
                    const v = e.currentTarget.value.trim()
                    settings.general.setHttpProxy(v)
                    void fetch(`${server.url}/config/http-proxy`, {
                      method: "PUT",
                      headers: { "Content-Type": "application/json", ...authHeaders(server) },
                      body: JSON.stringify({ proxy: v || undefined }),
                    }).catch(() => {})
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") (e.currentTarget as HTMLInputElement).blur()
                  }}
                  class="w-56 px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong placeholder:text-text-weak"
                />
              </div>
            </SettingsRow>
          </div>
        </div>

        {/* HackBrowser */}
        {(() => {
          const [proxyCfg, { refetch: refetchProxy }] = createResource<{ dedupeEnabled: boolean }>(async () => {
            const res = await fetch(`${server.url}/proxy/settings`, { headers: authHeaders(server) })
            if (!res.ok) throw new Error("failed")
            return res.json()
          })
          const [hackbrowserCfg, { refetch: refetchHackbrowser }] = createResource<{ enabled: boolean }>(async () => {
            const res = await fetch(`${server.url}/config/hackbrowser`, { headers: authHeaders(server) })
            if (!res.ok) throw new Error("failed")
            return res.json()
          })
          const toggleDedupe = async (next: boolean) => {
            await fetch(`${server.url}/proxy/settings`, {
              method: "PUT",
              headers: { "Content-Type": "application/json", ...authHeaders(server) },
              body: JSON.stringify({ dedupeEnabled: next }),
            }).catch(() => {})
            refetchProxy()
          }
          const toggleHackbrowser = async (next: boolean) => {
            await fetch(`${server.url}/config/hackbrowser`, {
              method: "PUT",
              headers: { "Content-Type": "application/json", ...authHeaders(server) },
              body: JSON.stringify({ enabled: next }),
            }).catch(() => {})
            refetchHackbrowser()
          }
          return (
            <div class="flex flex-col gap-1">
              <h3 class="text-14-medium text-text-strong pb-2">HackBrowser</h3>
              <div class="bg-surface-raised-base px-4 rounded-lg">
                <SettingsRow
                  title="启用浏览器爬虫"
                  description="开启后，智能体在对话中可调用 hackbrowser 进行浏览器自动化爬取。关闭后该工具不会出现在智能体的可用工具列表中。"
                >
                  <div data-action="settings-hackbrowser-enabled">
                    <Switch
                      checked={hackbrowserCfg()?.enabled ?? false}
                      disabled={hackbrowserCfg.loading}
                      onChange={(checked) => toggleHackbrowser(checked)}
                    />
                  </div>
                </SettingsRow>
                <SettingsRow
                  title="请求去重"
                  description="开启后，浏览器扩展捕获的同一会话中重复接口 (相同方法 + 归一化路径 + 请求体/查询哈希) 将不会再次送入 proxy-agent 分析。"
                >
                  <div data-action="settings-proxy-dedupe">
                    <Switch
                      checked={proxyCfg()?.dedupeEnabled ?? true}
                      disabled={proxyCfg.loading}
                      onChange={(checked) => toggleDedupe(checked)}
                    />
                  </div>
                </SettingsRow>
              </div>
            </div>
          )
        })()}

        {/* 日志记录 */}
        {(() => {
          const [loggingCfg, { refetch: refetchLogging }] = createResource<{ disabled: boolean }>(async () => {
            const res = await fetch(`${server.url}/config/logging`, { headers: authHeaders(server) })
            if (!res.ok) throw new Error("failed")
            return res.json()
          })
          const toggleLogging = async (next: boolean) => {
            await fetch(`${server.url}/config/logging`, {
              method: "PUT",
              headers: { "Content-Type": "application/json", ...authHeaders(server) },
              body: JSON.stringify({ disabled: next }),
            }).catch(() => {})
            refetchLogging()
          }
          return (
            <div class="flex flex-col gap-1">
              <h3 class="text-14-medium text-text-strong pb-2">日志</h3>
              <div class="bg-surface-raised-base px-4 rounded-lg">
                <SettingsRow
                  title="不开启日志记录"
                  description="开启后不会在日志目录下生成任何日志文件。默认开启。关闭后将以文件形式记录运行日志（用于问题排查）。"
                >
                  <div data-action="settings-logging-disabled">
                    <Switch
                      checked={loggingCfg()?.disabled ?? true}
                      disabled={loggingCfg.loading}
                      onChange={(checked) => toggleLogging(checked)}
                    />
                  </div>
                </SettingsRow>
              </div>
            </div>
          )
        })()}

        {/* 项目路径 */}
        {(() => {
          const [draft, setDraft] = createSignal(settings.general.projectsPath())
          const [defaultPath, setDefaultPath] = createSignal("")
          const [envOverride, setEnvOverride] = createSignal(false)
          const [saving, setSaving] = createSignal(false)

          void fetch(`${server.url}/config/projects-path`, { headers: authHeaders(server) })
            .then((res) => res.json() as Promise<{ path: string; default: string; envOverride: boolean }>)
            .then((data) => {
              if (!data?.path) return
              setDraft(data.path)
              setDefaultPath(data.default)
              setEnvOverride(!!data.envOverride)
              settings.general.setProjectsPath(data.path)
            })
            .catch(() => {})

          const save = async (value: string) => {
            if (saving()) return
            setSaving(true)
            const res = await fetch(`${server.url}/config/projects-path`, {
              method: "PUT",
              headers: { "Content-Type": "application/json", ...authHeaders(server) },
              body: JSON.stringify({ path: value }),
            }).catch(() => null)
            setSaving(false)
            if (!res) {
              showToast({ variant: "error", title: "保存项目路径失败", description: "无法连接到服务" })
              return
            }
            const data = (await res.json().catch(() => null)) as
              | { path?: string; default?: string; message?: string }
              | null
            if (!res.ok) {
              showToast({
                variant: "error",
                title: "保存项目路径失败",
                description: data?.message ?? `请求失败 (${res.status})`,
              })
              return
            }
            if (data?.default) setDefaultPath(data.default)
            if (data?.path) {
              setDraft(data.path)
              settings.general.setProjectsPath(data.path)
            }
            showToast({ variant: "success", title: "项目路径已保存", description: "新建项目将保存到新路径，已有项目不受影响。" })
          }

          return (
            <div class="flex flex-col gap-1">
              <h3 class="text-14-medium text-text-strong pb-2">项目路径</h3>
              <div class="bg-surface-raised-base px-4 rounded-lg">
                <div class="flex flex-col gap-2 py-3 border-b border-border-weak-base last:border-none">
                  <div class="flex flex-col gap-0.5">
                    <span class="text-14-medium text-text-strong">存储目录</span>
                    <span class="text-12-regular text-text-weak">
                      任务项目文件夹的保存位置，修改后立即生效并持久保存（重启后仍有效）。
                      {defaultPath() ? ` 默认：${defaultPath()}。` : ""}已有项目不受影响，新建项目将保存到新路径。
                    </span>
                  </div>
                  <div class="flex items-center gap-2" data-action="settings-projects-path">
                    <input
                      type="text"
                      placeholder={defaultPath() || "C:\\Users\\<用户名>\\.local\\share\\hivehack\\projects"}
                      value={draft()}
                      onInput={(e) => setDraft(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && draft().trim() && !envOverride()) void save(draft())
                      }}
                      disabled={envOverride()}
                      class="flex-1 min-w-0 px-2 py-1 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong placeholder:text-text-weak disabled:opacity-50"
                    />
                    <Button
                      variant="primary"
                      size="small"
                      disabled={saving() || envOverride() || !draft().trim() || draft() === settings.general.projectsPath()}
                      onClick={() => void save(draft())}
                    >
                      {saving() ? "保存中..." : "保存"}
                    </Button>
                    <Button
                      variant="ghost"
                      size="small"
                      disabled={saving() || envOverride() || !defaultPath() || draft() === defaultPath()}
                      onClick={() => void save("")}
                    >
                      恢复默认
                    </Button>
                  </div>
                  <Show when={envOverride()}>
                    <div class="flex items-center gap-1.5 text-12-regular text-text-weak">
                      <Icon name="help" size="small" />
                      <span>项目路径已被环境变量 HIVEHACK_PROJECTS_PATH 覆盖，无法通过界面修改。</span>
                    </div>
                  </Show>
                </div>
              </div>
            </div>
          )
        })()}

        <div class="flex flex-col gap-1">
          <h3 class="text-14-medium text-text-strong pb-2">数据</h3>
          <div class="bg-surface-raised-base px-4 rounded-lg">
            <SettingsRow
              title="重置数据库"
              description="清空本机任务、漏洞、会话等数据库数据。执行前会自动备份当前 hivehack.db。"
            >
              <Button
                variant="ghost"
                size="small"
                icon="trash"
                class="text-text-critical-base hover:text-text-critical-base"
                onClick={() => dialog.show(() => <DialogResetDatabase />)}
              >
                重置数据库
              </Button>
            </SettingsRow>
          </div>
        </div>

        <Show when={platform.platform === "desktop" && platform.os === "windows" && platform.getWslEnabled}>
          {(_) => {
            const [enabledResource, actions] = createResource(() => platform.getWslEnabled?.())
            const enabled = () => (enabledResource.state === "pending" ? undefined : enabledResource.latest)

            return (
              <div class="flex flex-col gap-1">
                <h3 class="text-14-medium text-text-strong pb-2">{language.t("settings.desktop.section.wsl")}</h3>

                <div class="bg-surface-raised-base px-4 rounded-lg">
                  <SettingsRow
                    title={language.t("settings.desktop.wsl.title")}
                    description={language.t("settings.desktop.wsl.description")}
                  >
                    <div data-action="settings-wsl">
                      <Switch
                        checked={enabled() ?? false}
                        disabled={enabledResource.state === "pending"}
                        onChange={(checked) => platform.setWslEnabled?.(checked)?.finally(() => actions.refetch())}
                      />
                    </div>
                  </SettingsRow>
                </div>
              </div>
            )
          }}
        </Show>

        <Show when={linux()}>
          {(_) => {
            const [valueResource, actions] = createResource(() => platform.getDisplayBackend?.())
            const value = () => (valueResource.state === "pending" ? undefined : valueResource.latest)

            const onChange = (checked: boolean) =>
              platform.setDisplayBackend?.(checked ? "wayland" : "auto").finally(() => actions.refetch())

            return (
              <div class="flex flex-col gap-1">
                <h3 class="text-14-medium text-text-strong pb-2">{language.t("settings.general.section.display")}</h3>

                <div class="bg-surface-raised-base px-4 rounded-lg">
                  <SettingsRow
                    title={
                      <div class="flex items-center gap-2">
                        <span>{language.t("settings.general.row.wayland.title")}</span>
                        <Tooltip value={language.t("settings.general.row.wayland.tooltip")} placement="top">
                          <span class="text-text-weak">
                            <Icon name="help" size="small" />
                          </span>
                        </Tooltip>
                      </div>
                    }
                    description={language.t("settings.general.row.wayland.description")}
                  >
                    <div data-action="settings-wayland">
                      <Switch checked={value() === "wayland"} onChange={onChange} />
                    </div>
                  </SettingsRow>
                </div>
              </div>
            )
          }}
        </Show>
      </div>
    </div>
  )
}

type ResetDatabaseResponse = {
  path: string
  backup?: string
  resetAt: string
}

const DialogResetDatabase: Component = () => {
  const dialog = useDialog()
  const server = useServer()
  const [text, setText] = createSignal("")
  const [submitting, setSubmitting] = createSignal(false)
  const [error, setError] = createSignal("")
  const [result, setResult] = createSignal<ResetDatabaseResponse | null>(null)
  const valid = createMemo(() => text().trim() === "重置数据库")

  const reset = async () => {
    if (!valid() || submitting()) return
    setSubmitting(true)
    setError("")

    const res = await fetch(`${server.url}/config/database/reset`, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...authHeaders(server) },
    }).catch(() => null)
    if (!res) {
      const message = "无法连接到服务"
      setSubmitting(false)
      setError(message)
      showToast({ variant: "error", title: "重置数据库失败", description: message })
      return
    }
    const data = (await res.json().catch(() => null)) as
      | ResetDatabaseResponse
      | { message?: string; errors?: Array<{ message?: string }> }
      | null

    setSubmitting(false)

    if (!res.ok) {
      const message =
        (data && "errors" in data && data.errors?.[0]?.message) ||
        (data && "message" in data && data.message) ||
        `请求失败 (${res.status})`
      setError(message)
      showToast({ variant: "error", title: "重置数据库失败", description: message })
      return
    }

    if (!data || !("path" in data)) {
      const message = "服务返回数据异常"
      setError(message)
      showToast({ variant: "error", title: "重置数据库失败", description: message })
      return
    }

    setResult(data)
    showToast({ variant: "success", title: "数据库已重置", description: "已创建空数据库，旧数据库已备份。" })
  }

  return (
    <Dialog title="重置数据库" class="w-full max-w-[520px] mx-auto">
      <div class="flex flex-col gap-5 p-6 pt-0">
        <div class="rounded-lg border border-border-base bg-surface-inset-base p-3 text-12-regular text-text-weak">
          此操作会清空本机数据库中的任务、漏洞、会话、消息等数据。执行前会备份当前 hivehack.db，但当前正在运行的页面可能需要刷新或重启应用后才完全同步。
        </div>

        <Show
          when={result()}
          fallback={
            <>
              <div class="flex flex-col gap-2">
                <label class="text-12-medium text-text-strong" for="database-reset-confirm">
                  输入“重置数据库”确认操作
                </label>
                <input
                  id="database-reset-confirm"
                  autofocus
                  value={text()}
                  onInput={(e) => {
                    setText(e.currentTarget.value)
                    setError("")
                  }}
                  class="px-3 py-2 text-13-regular bg-surface-inset-base border border-border-base rounded outline-none focus:border-border-strong text-text-strong"
                />
                <Show when={error()}>
                  {(message) => <p class="text-12-regular text-text-critical-base">{message()}</p>}
                </Show>
              </div>

              <div class="flex justify-end gap-2">
                <Button type="button" variant="ghost" size="large" onClick={() => dialog.close()}>
                  取消
                </Button>
                <Button
                  type="button"
                  variant="primary"
                  size="large"
                  class="bg-surface-critical-base text-text-critical-base hover:text-text-critical-base"
                  disabled={!valid() || submitting()}
                  onClick={reset}
                >
                  {submitting() ? "重置中..." : "确认重置"}
                </Button>
              </div>
            </>
          }
        >
          {(data) => (
            <div class="flex flex-col gap-4">
              <div class="flex flex-col gap-2 text-12-regular text-text-weak">
                <p>数据库已重置为空库。</p>
                <p>
                  当前数据库：
                  <code class="font-mono text-text-strong break-all">{data().path}</code>
                </p>
                <Show when={data().backup}>
                  {(backup) => (
                    <p>
                      备份文件：
                      <code class="font-mono text-text-strong break-all">{backup()}</code>
                    </p>
                  )}
                </Show>
              </div>
              <div class="flex justify-end">
                <Button type="button" variant="primary" size="large" onClick={() => dialog.close()}>
                  完成
                </Button>
              </div>
            </div>
          )}
        </Show>
      </div>
    </Dialog>
  )
}

interface SettingsRowProps {
  title: string | JSX.Element
  description: string | JSX.Element
  children: JSX.Element
}

const SettingsRow: Component<SettingsRowProps> = (props) => {
  return (
    <div class="flex flex-wrap items-center justify-between gap-4 py-3 border-b border-border-weak-base last:border-none">
      <div class="flex flex-col gap-0.5 min-w-0">
        <span class="text-14-medium text-text-strong">{props.title}</span>
        <span class="text-12-regular text-text-weak">{props.description}</span>
      </div>
      <div class="flex-shrink-0">{props.children}</div>
    </div>
  )
}
