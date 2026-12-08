import { Component, Show, For, createResource, createSignal, onCleanup, onMount } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { Switch } from "@hivehack-io/ui/switch"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useServer } from "@/context/server"
import { authHeaders } from "@/utils/server"

interface WeChatStatus {
  enabled: boolean
  bound: boolean
  ilink_bot_id: string
  ilink_user_id: string
  bot_token: string
  base_url: string
  vuln_push_enabled: boolean
}

export const SettingsWeChat: Component = () => {
  const server = useServer()

  // State
  const [status, { refetch }] = createResource<WeChatStatus>(async () => {
    const res = await fetch(`${server.url}/robot/wechat/status`, {
      headers: authHeaders(server),
    })
    if (!res.ok) throw new Error("获取微信机器人状态失败")
    return res.json()
  })

  const [isGenerating, setIsGenerating] = createSignal(false)
  const [sessionKey, setSessionKey] = createSignal("")
  const [qrCodeUrl, setQrCodeUrl] = createSignal("")
  const [qrCodeImage, setQrCodeImage] = createSignal("")
  const [scanStatus, setScanStatus] = createSignal<"none" | "wait" | "scaned" | "need_verifycode" | "scaned_but_redirect" | "binded_redirect" | "confirmed" | "expired">("none")
  const [verifyCodeInput, setVerifyCodeInput] = createSignal("")
  const [statusMessage, setScanStatusMessage] = createSignal("")

  let pollInterval: any = undefined

  // Toggle WeChat Robot
  const handleToggle = async (enabled: boolean) => {
    try {
      const res = await fetch(`${server.url}/robot/wechat/toggle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify({ enabled }),
      })
      if (res.ok) {
        await refetch()
        showToast({
          title: enabled ? "微信机器人已启用" : "微信机器人已禁用",
          description: enabled ? "您现在可以通过手机微信与机器人进行对话了。" : "微信机器人已停止工作。",
        })
      }
    } catch (e) {
      showToast({
        title: "操作失败",
        description: String(e),
      })
    }
  }

  // Toggle Vulnerability Push
  const handleVulnPushToggle = async (enabled: boolean) => {
    try {
      const res = await fetch(`${server.url}/robot/wechat/vuln-push/toggle`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify({ enabled }),
      })
      if (res.ok) {
        await refetch()
        showToast({
          title: enabled ? "漏洞推送已开启" : "漏洞推送已关闭",
          description: enabled ? "发现新漏洞时将自动推送到微信。" : "新漏洞将不再自动推送到微信。",
        })
      }
    } catch (e) {
      showToast({
        title: "操作失败",
        description: String(e),
      })
    }
  }

  // Generate QR Code and Start Bonding
  const handleGenerateQr = async () => {
    setIsGenerating(true)
    setScanStatus("none")
    setQrCodeUrl("")
    setQrCodeImage("")
    setSessionKey("")

    try {
      const res = await fetch(`${server.url}/robot/wechat/qrcode`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify({ bot_type: "3" }),
      })
      if (!res.ok) throw new Error("请求二维码失败")
      const data = await res.json()
      
      setSessionKey(data.session_key || "")
      setQrCodeUrl(data.qrcode || "")
      setQrCodeImage(data.qrcode_image_data_url || "")
      setScanStatus("wait")
      setScanStatusMessage("请使用微信扫描二维码并确认绑定")

      startPolling(data.session_key)
    } catch (e) {
      showToast({
        title: "生成二维码失败",
        description: String(e),
      })
    } finally {
      setIsGenerating(false)
    }
  }

  // Start Polling Status
  const startPolling = (key: string) => {
    if (pollInterval) clearInterval(pollInterval)

    pollInterval = setInterval(async () => {
      try {
        const res = await fetch(`${server.url}/robot/wechat/qrcode/status?session_key=${key}`, {
          headers: authHeaders(server),
        })
        if (!res.ok) return
        const data = await res.json()

        setScanStatus(data.status || "none")
        if (data.message) {
          setScanStatusMessage(data.message)
        }

        if (data.status === "confirmed") {
          stopPolling()
          await refetch()
          showToast({
            title: "绑定成功",
            description: "微信机器人已成功启用并保存配置！",
          })
        } else if (data.status === "expired") {
          stopPolling()
        } else if (data.status === "binded_redirect") {
          stopPolling()
          setScanStatusMessage("该微信已绑定过，无需重复绑定")
        }
        // scaned_but_redirect: auto-continue polling, backend updates baseUrl
      } catch (e) {
        console.error("轮询扫码状态失败", e)
      }
    }, 1500)
  }

  const stopPolling = () => {
    if (pollInterval) {
      clearInterval(pollInterval)
      pollInterval = undefined
    }
  }

  onCleanup(() => {
    stopPolling()
  })

  // Submit Verify Code (If WeChat triggers safety code)
  const handleSubmitVerifyCode = async () => {
    if (!verifyCodeInput()) return
    try {
      const res = await fetch(`${server.url}/robot/wechat/qrcode/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify({
          session_key: sessionKey(),
          verify_code: verifyCodeInput(),
        }),
      })
      if (res.ok) {
        // Per official doc: only store verify_code, next status poll will carry it to Tencent gateway
        showToast({
          title: "验证码已提交",
          description: "正在等待微信服务端最终确认...",
        })
      }
    } catch (e) {
      showToast({
        title: "提交验证码失败",
        description: String(e),
      })
    }
  }

  // Unbind / Reset Connection
  const handleUnbind = async () => {
    if (!confirm("确定要解除当前绑定的微信机器人吗？")) return
    try {
      const res = await fetch(`${server.url}/robot/wechat/reset`, {
        method: "POST",
        headers: authHeaders(server),
      })
      if (res.ok) {
        await refetch()
        setScanStatus("none")
        setQrCodeUrl("")
        setQrCodeImage("")
        setSessionKey("")
        showToast({
          title: "已解除绑定",
          description: "微信机器人绑定已重置。",
        })
      }
    } catch (e) {
      showToast({
        title: "解绑失败",
        description: String(e),
      })
    }
  }

  // Per official iLink doc: scan and confirm happen on the mobile WeChat app,
  // not via frontend simulation. The frontend only polls status.

  const [chatInput, setChatInput] = createSignal("")
  const [isBotTyping, setIsBotTyping] = createSignal(false)
  const [history, setHistory] = createSignal<any[]>([])

  const fetchHistorySilent = async () => {
    try {
      const res = await fetch(`${server.url}/robot/wechat/history`, {
        headers: authHeaders(server)
      })
      if (!res.ok) return
      const data = await res.json()
      if (data && data.history) {
        setHistory(data.history)
      }
    } catch (e) {
      console.error("Failed to load wechat history", e)
    }
  }

  let historyInterval: any = undefined
  onMount(() => {
    void fetchHistorySilent()
    historyInterval = setInterval(() => {
      void fetchHistorySilent()
    }, 3000)
  })

  onCleanup(() => {
    if (historyInterval) clearInterval(historyInterval)
  })

  const handleSendSandboxMessage = async () => {
    const text = chatInput().trim()
    if (!text) return
    
    setChatInput("")
    setIsBotTyping(true)

    try {
      const res = await fetch(`${server.url}/robot/wechat/message`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...authHeaders(server) },
        body: JSON.stringify({ text })
      })
      if (!res.ok) throw new Error("向微信助手发送消息失败")
      await fetchHistorySilent()
    } catch (e) {
      showToast({
        title: "交互异常",
        description: String(e),
      })
    } finally {
      setIsBotTyping(false)
    }
  }

  return (
    <div class="flex flex-col h-full overflow-y-auto no-scrollbar">
      {/* Header section */}
      <div class="sticky top-0 z-10 bg-[linear-gradient(to_bottom,var(--surface-raised-stronger-non-alpha)_calc(100%_-_24px),transparent)]">
        <div class="flex items-center justify-between gap-4 px-4 py-8 sm:p-8 max-w-[720px] mx-auto w-full">
          <div class="flex flex-col gap-1">
            <h2 class="text-16-medium text-text-strong">微信 / iLink 机器人</h2>
            <p class="text-14-regular text-text-weak">
              扫码绑定个人微信，在手机端直接与 HiveHack 进行命令交互与安全测试对话。
            </p>
          </div>
          <Show when={status()?.bound}>
            <span class="px-2.5 py-1 rounded text-12-medium bg-surface-success-base/10 text-text-success-base border border-border-success-base/20 shrink-0">
              绑定中...
            </span>
          </Show>
        </div>
      </div>

      <div class="flex flex-col gap-6 px-4 py-6 sm:p-8 sm:pt-0 max-w-[720px] mx-auto w-full">
        {/* Main interactive state section */}
        <div class="flex flex-col gap-4 p-5 border border-border-weak-base rounded-lg bg-surface-raised-base">
          
          <div class="flex items-center justify-between">
            <div class="flex flex-col gap-1">
              <span class="text-15-semibold text-text-strong">启用微信机器人</span>
              <span class="text-13-regular text-text-weak">开启后，微信助手会常驻后台轮询接收并执行用户的指令</span>
            </div>
            <Switch
              checked={status()?.enabled || false}
              onChange={handleToggle}
              disabled={!status()?.bound}
            />
          </div>

          <Show when={status()?.bound}>
            <div class="flex items-center justify-between">
              <div class="flex flex-col gap-1">
                <span class="text-15-semibold text-text-strong">漏洞详情自动推送</span>
                <span class="text-13-regular text-text-weak">开启后，当发现新漏洞时将自动推送到绑定的微信</span>
              </div>
              <Switch
                checked={status()?.vuln_push_enabled ?? true}
                onChange={handleVulnPushToggle}
                disabled={!status()?.bound}
              />
            </div>
          </Show>

          <div class="border-t border-border-weak-base/40 my-2" />

          {/* Binding state manager */}
          <Show
            when={status()?.bound}
            fallback={
              <div class="flex flex-col items-center justify-center p-6 bg-surface-base rounded-lg border border-border-weak-base/50">
                <Show when={scanStatus() === "none"}>
                  <div class="flex flex-col items-center gap-4 text-center max-w-[400px]">
                    <Icon name="bubble-5" class="size-12 text-icon-brand-base opacity-80" />
                    <div class="flex flex-col gap-1">
                      <span class="text-14-medium text-text-strong">未绑定微信机器人</span>
                      <span class="text-12-regular text-text-weaker leading-relaxed">
                        您需要先使用微信扫描临时二维码绑定当前会话。微信扫码确认后，系统会自动保存绑定配置并启用。
                      </span>
                    </div>
                    <Button
                      variant="primary"
                      onClick={handleGenerateQr}
                      disabled={isGenerating()}
                      class="flex items-center gap-2 mt-2 px-6"
                    >
                      <Show when={isGenerating()} fallback={<Icon name="refresh" class="size-4" />}>
                        <Spinner class="size-4 text-current" />
                      </Show>
                      <span>生成二维码并绑定</span>
                    </Button>
                  </div>
                </Show>

                <Show when={scanStatus() !== "none" && qrCodeImage()}>
                  <div class="flex flex-col items-center gap-5 w-full max-w-[420px]">
                    {/* Status Message */}
                    <div class="flex items-center gap-2 text-13-medium text-text-brand-base bg-surface-brand-base/5 px-3 py-1.5 rounded-full border border-border-brand-base/15">
                      <Spinner class="size-3.5" />
                      <span>{statusMessage()}</span>
                    </div>

                    {/* QR Code Canvas */}
                    <div class="p-4 bg-white rounded-xl border border-border-weak-base shadow-sm relative overflow-hidden flex items-center justify-center size-[220px]">
                      <img src={qrCodeImage()} alt="微信扫码绑定" class="size-[200px]" />
                    </div>

                    {/* Status info bar - per official doc, scan/confirm happens on mobile WeChat */}
                    <div class="flex items-center gap-2 bg-surface-raised-strong p-1 rounded-lg border border-border-weak-base/50 w-full justify-around text-12-medium text-text-weak mt-1">
                      <button 
                        onClick={handleGenerateQr} 
                        class="px-3 py-1.5 rounded-md hover:bg-surface-base hover:text-text-strong transition-colors flex-1 text-center"
                      >
                        生成二维码
                      </button>
                      <div classList={{
                        "text-text-brand-base": scanStatus() === "scaned",
                        "text-text-success-base": scanStatus() === "confirmed",
                        "text-text-critical-base": scanStatus() === "need_verifycode",
                        "text-text-weak": scanStatus() === "wait" || scanStatus() === "none"
                      }} class="px-3 py-1.5 flex-1 text-center"
                      >
                        {scanStatus() === "wait" ? "等待扫码..." : scanStatus() === "scaned" ? "已扫码，请确认" : scanStatus() === "need_verifycode" ? "需输入配对码" : scanStatus() === "scaned_but_redirect" ? "网关重定向中..." : scanStatus() === "binded_redirect" ? "已绑定" : scanStatus() === "confirmed" ? "绑定成功" : "--"}
                      </div>
                    </div>

                    {/* Submit verify code if needed */}
                    <Show when={scanStatus() === "need_verifycode"}>
                      <div class="flex flex-col gap-2 w-full p-3 rounded-lg border border-border-critical-base/15 bg-surface-critical-base/5">
                        <span class="text-12-medium text-text-critical-base">请输入微信手机端配对码：</span>
                        <div class="flex gap-2">
                          <input
                            type="text"
                            placeholder="4位配对验证码"
                            value={verifyCodeInput()}
                            onInput={(e) => setVerifyCodeInput(e.currentTarget.value)}
                            class="flex-1 px-3 py-1.5 text-13-regular bg-surface-base border border-border-weak-base rounded-md focus:outline-none focus:border-border-brand-base"
                          />
                          <Button variant="primary" size="small" onClick={handleSubmitVerifyCode}>
                            提交绑定
                          </Button>
                        </div>
                      </div>
                    </Show>

                    <div class="flex flex-col items-center gap-1.5 text-center text-11-regular text-text-weaker mt-1">
                      <a href={qrCodeUrl()} target="_blank" class="text-text-brand-base hover:underline flex items-center gap-1">
                        无法显示二维码？点击用手机微信打开链接
                        <Icon name="chevron-right" class="size-3" />
                      </a>
                      <span>请使用微信扫描二维码并确认绑定</span>
                    </div>
                  </div>
                </Show>
              </div>
            }
          >
            {/* Bound Success UI */}
            <div class="flex flex-col items-center justify-center p-6 bg-surface-base rounded-lg border border-border-weak-base/50 text-center gap-4">
              <div class="flex items-center justify-center size-12 rounded-full bg-surface-success-base/10 text-text-success-base border border-border-success-base/20">
                <Icon name="check" class="size-6 text-text-success-base" />
              </div>
              <div class="flex flex-col gap-1">
                <span class="text-15-semibold text-text-success-base">绑定成功，微信机器人已启用。</span>
                <div class="flex flex-col gap-1 mt-2 text-13-regular font-mono text-text-weak bg-surface-raised-strong p-3 rounded-md border border-border-weak-base/40 text-left select-all">
                  <div><span class="text-text-weaker uppercase text-[10px] font-sans mr-2">已绑定 Bot ID:</span> {status()?.ilink_bot_id}</div>
                  <div class="mt-1"><span class="text-text-weaker uppercase text-[10px] font-sans mr-2">已绑定 User ID:</span> {status()?.ilink_user_id}</div>
                </div>
              </div>

              <Button
                variant="secondary"
                size="small"
                onClick={handleUnbind}
                class="mt-1 text-text-critical-base hover:bg-surface-critical-base/15"
              >
                解除绑定 / 重置通道
              </Button>
            </div>
          </Show>

        </div>

        {/* WeChat Message Interactive History Panel */}
        <div class="flex flex-col gap-4 p-5 border border-border-weak-base rounded-lg bg-surface-raised-base">
          <div class="flex flex-col gap-1">
            <h3 class="text-14-medium text-text-strong flex items-center gap-1.5">
              <Icon name="bubble-5" class="text-icon-brand-base size-4" />
              微信消息交互历史记录
            </h3>
            <p class="text-12-regular text-text-weak leading-relaxed">
              实时查看并监控已绑定微信号与 HiveHack 的安全指令交互流水。该列表每 3 秒自动同步，您可以清晰掌握用户在手机端发送的所有调试命令以及助手的实际应答反馈。您亦可在下方输入模拟消息直接发送以测试通道。
            </p>
          </div>

          <div class="border-t border-border-weak-base/40" />

          {/* Chat Window Container */}
          <div class="flex flex-col h-[360px] bg-surface-base border border-border-weak-base/50 rounded-lg overflow-hidden shadow-inner">
            <div class="flex-1 overflow-y-auto p-4 flex flex-col gap-4 no-scrollbar">
              
              {/* Empty state when no history */}
              <Show when={!history() || history().length === 0}>
                <div class="flex flex-col items-center justify-center h-full text-center p-6 text-text-weaker gap-2">
                  <Icon name="bubble-5" class="size-8 opacity-40 animate-pulse text-icon-brand-base" />
                  <span class="text-13-medium">暂无消息交互历史记录</span>
                  <p class="text-11-regular max-w-[280px]">
                    您可以通过手机微信向机器人发送指令（如“帮助”），或者在下方输入测试消息发送，即可在此查看实时反馈。
                  </p>
                </div>
              </Show>

              {/* Message history bubbles */}
              <Show when={history() && history().length > 0}>
                <For each={history().slice().reverse()}>
                  {(msg) => (
                    <div class="flex flex-col gap-3">
                      {/* 1. User Message (Right alignment) */}
                      <div class="flex w-full justify-end">
                        <div class="flex flex-col gap-1 max-w-[85%] items-end">
                          <span class="text-[10px] text-text-weaker uppercase tracking-wider font-medium">
                            微信用户 ({msg.fromUser === "sandbox_user" ? "模拟测试" : `ID: ${msg.fromUser.substring(0, 8)}`})
                          </span>
                          <div class="bg-surface-brand-base text-text-strong border border-border-brand-base/20 px-3.5 py-2 rounded-xl text-13-regular leading-relaxed whitespace-pre-wrap select-text shadow-sm">
                            {msg.text}
                          </div>
                          <span class="text-[9px] text-text-weaker px-1">{msg.time}</span>
                        </div>
                      </div>

                      {/* 2. Bot Response (Left alignment) */}
                      <div class="flex w-full justify-start">
                        <div class="flex flex-col gap-1 max-w-[85%] items-start">
                          <span class="text-[10px] text-text-weaker uppercase tracking-wider font-medium">
                            微信助手 (HiveHack)
                          </span>
                          <div class="bg-surface-raised-strong text-text-strong border border-border-weak-base/50 px-3.5 py-2 rounded-xl text-13-regular leading-relaxed whitespace-pre-wrap select-text shadow-sm">
                            {msg.reply}
                          </div>
                          <span class="text-[9px] text-text-weaker px-1">{msg.time}</span>
                        </div>
                      </div>
                    </div>
                  )}
                </For>
              </Show>

              {/* Bot is typing loader */}
              <Show when={isBotTyping()}>
                <div class="flex justify-start w-full animate-pulse">
                  <div class="flex flex-col gap-1 max-w-[85%] items-start">
                    <span class="text-[10px] text-text-weaker uppercase tracking-wider font-medium">微信助手 (HiveHack)</span>
                    <div class="bg-surface-raised-strong px-4 py-2.5 rounded-xl border border-border-weak-base/50 flex items-center gap-1.5 shadow-sm">
                      <Spinner class="size-3 text-icon-brand-base" />
                      <span class="text-12-regular text-text-weak animate-pulse">助手正在分析或执行安全指令，请稍候…</span>
                    </div>
                  </div>
                </div>
              </Show>
            </div>

            {/* Input Bar */}
            <div class="bg-surface-raised-strong border-t border-border-weak-base px-3 py-2 flex items-center gap-2">
              <input
                type="text"
                placeholder="输入模拟指令（如：帮助），回车发送测试..."
                value={chatInput()}
                onInput={(e) => setChatInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !isBotTyping()) {
                    e.preventDefault()
                    void handleSendSandboxMessage()
                  }
                }}
                disabled={isBotTyping()}
                class="flex-1 bg-surface-base px-3 py-1.5 text-13-regular border border-border-weak-base/60 rounded-md focus:outline-none focus:border-border-brand-base disabled:opacity-50 text-text-strong"
              />
              <Button
                variant="primary"
                size="small"
                onClick={handleSendSandboxMessage}
                disabled={!chatInput().trim() || isBotTyping()}
                class="px-4 shrink-0"
              >
                发送
              </Button>
            </div>
          </div>
        </div>

        {/* Command Guides Table section */}
        <div class="flex flex-col gap-3">
          <h3 class="text-14-medium text-text-strong">微信助手指令集（人机协同）</h3>
          <p class="text-12-regular text-text-weak">
            绑定微信机器人后，您可在手机微信上直接向微信助手发送以下指令，以完成对 HiveHack 的状态查询与测试任务控制。
          </p>

          <div class="border border-border-weak-base rounded-lg overflow-hidden bg-surface-raised-base">
            <table class="w-full border-collapse text-left text-13-regular">
              <thead>
                <tr class="bg-surface-raised-strong border-b border-border-weak-base text-text-weak text-[11px] font-medium uppercase font-sans tracking-wider">
                  <th class="px-4 py-3 font-semibold">指令格式 (中文 / 英文)</th>
                  <th class="px-4 py-3 font-semibold">功能描述</th>
                </tr>
              </thead>
              <tbody class="divide-y divide-border-weak-base/40">
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">帮助 / help</td>
                  <td class="px-4 py-3 text-text-weak">查看可用命令说明</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">所有任务 [页码] [数量] / list</td>
                  <td class="px-4 py-3 text-text-weak">分页查看所有任务会话，按最新活跃倒序（默认每页15个。如：所有任务 2 5）</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">新对话 / new</td>
                  <td class="px-4 py-3 text-text-weak">开启全新 Agent 安全分析上下文会话</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">切换 &lt;对话ID&gt;</td>
                  <td class="px-4 py-3 text-text-weak">在指定的对话中继续对话</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">停止 / stop</td>
                  <td class="px-4 py-3 text-text-weak">中断当前后台正在执行的高危/扫描任务</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">智能体 &lt;名称&gt;</td>
                  <td class="px-4 py-3 text-text-weak">切换预设智能体，如 “Web扫描”（默认是 hivehack 主智能体）</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">所有漏洞 [页码] [数量] / all_vuln</td>
                  <td class="px-4 py-3 text-text-weak">分页查看当前会话已发现的所有安全漏洞列表（默认每页20个。如：所有漏洞 2 10）</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">任务漏洞 &lt;任务ID/序号&gt; [页码] / task_vuln</td>
                  <td class="px-4 py-3 text-text-weak">查看指定任务下发现的所有漏洞列表（默认每页20个。如：任务漏洞 1）</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">漏洞详情 &lt;序号/漏洞ID&gt; / vuln info</td>
                  <td class="px-4 py-3 text-text-weak">查看具体安全漏洞的PoC、复现步骤及修复建议（支持序号或漏洞ID，如：漏洞详情 vulnerability_xxxx）</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">任务漏洞详情 &lt;任务ID/序号&gt; [页码] / task_vuln_detail</td>
                  <td class="px-4 py-3 text-text-weak">查看指定任务下所有漏洞的完整详情报告，每页10个（如：任务漏洞详情 1）</td>
                </tr>
                <tr class="hover:bg-surface-base/30 transition-colors">
                  <td class="px-4 py-3 font-mono text-text-strong font-semibold">任务 [页码] / task [页码]</td>
                  <td class="px-4 py-3 text-text-weak">分页查看当前会话正在执行的任务清单，默认每页10个（如：任务 2）</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

      </div>
    </div>
  )
}
