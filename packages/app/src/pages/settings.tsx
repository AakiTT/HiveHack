import { createMemo, Show, Suspense } from "solid-js"
import { useLocation, useNavigate } from "@solidjs/router"
import { Tabs } from "@hivehack-io/ui/tabs"
import { Icon } from "@hivehack-io/ui/icon"
import { Spinner } from "@hivehack-io/ui/spinner"
import { useLanguage } from "@/context/language"
import { usePlatform } from "@/context/platform"
import { SettingsGeneral } from "@/components/settings-general"
import { SettingsPet } from "@/components/settings-pet"
import { SettingsProviders } from "@/components/settings-providers"
import { SettingsServer } from "@/components/settings-server"
import { SettingsTokens } from "@/components/settings-tokens"
import { SettingsAgents } from "@/components/settings-agents"
import { SettingsToolsStatus } from "@/components/settings-tools-status"
import { SettingsWeChat } from "@/components/settings-wechat"
import { SettingsWorkflows } from "@/components/settings-workflows"
import { SettingsJudge } from "@/components/settings-judge"

const VALID_TABS = new Set(["general", "pets", "tools", "judge", "server", "providers", "tokens", "agents", "wechat", "workflows"])

const isMobileUA = () => {
  if (typeof navigator === "undefined") return false
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(navigator.userAgent)
}

export default function SettingsPage() {
  const language = useLanguage()
  const platform = usePlatform()
  const location = useLocation()
  const navigate = useNavigate()

  const isMobile = isMobileUA()

  const activeTab = createMemo(() => {
    const hash = location.hash.replace(/^#/, "")
    return VALID_TABS.has(hash) ? hash : "general"
  })

  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      <div class="shrink-0 px-4 py-3 sm:px-6 sm:py-4 border-b border-border-weak-base">
        <h1 class="text-[20px] font-bold text-text-strong leading-tight">{language.t("sidebar.settings")}</h1>
        <p class="text-[13px] text-text-weak mt-0.5 hidden sm:block">{language.t("settings.section.desktop")}</p>
      </div>
      <div class="flex-1 min-h-0 w-full overflow-hidden">
        <Tabs
          orientation={isMobile ? "horizontal" : "vertical"}
          variant="settings"
          value={activeTab()}
          onChange={(value) => navigate(`/settings#${value}`, { replace: true })}
          class="h-full settings-dialog"
        >
          <Tabs.List classList={{ "overflow-x-auto whitespace-nowrap scrollbar-none flex-row border-b border-border-weak-base px-4": isMobile }}>
            <div classList={{ "flex flex-col justify-between h-full w-full": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
              <div classList={{ "flex flex-col gap-3 w-full pt-3": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
                <div classList={{ "flex flex-col gap-3": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
                  <div classList={{ "flex flex-col gap-1.5": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
                    <Show when={!isMobile}>
                      <Tabs.SectionTitle>{language.t("settings.section.desktop")}</Tabs.SectionTitle>
                    </Show>
                    <div classList={{ "flex flex-col gap-1.5 w-full": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
                      <Tabs.Trigger value="general">
                        <Icon name="sliders" />
                        {language.t("settings.tab.general")}
                      </Tabs.Trigger>
                      <Tabs.Trigger value="pets">
                        <Icon name="photo" />
                        桌面宠物
                      </Tabs.Trigger>
                    </div>
                  </div>

                  <div classList={{ "flex flex-col gap-1.5": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
                    <Show when={!isMobile}>
                      <Tabs.SectionTitle>{language.t("settings.section.server")}</Tabs.SectionTitle>
                    </Show>
                    <div classList={{ "flex flex-col gap-1.5 w-full": !isMobile, "flex flex-row items-center gap-1.5": isMobile }}>
                      <Tabs.Trigger value="server">
                        <Icon name="server" />
                        服务器
                      </Tabs.Trigger>
                      <Tabs.Trigger value="tools">
                        <Icon name="console" />
                        工具状态检测
                      </Tabs.Trigger>
                      <Tabs.Trigger value="judge">
                        <Icon name="shield-alert" />
                        {language.t("settings.judge.tab")}
                      </Tabs.Trigger>
                      <Tabs.Trigger value="providers">
                        <Icon name="providers" />
                        {language.t("settings.providers.title")}
                      </Tabs.Trigger>
                      <Tabs.Trigger value="tokens">
                        <Icon name="code-lines" />
                        Token 统计
                      </Tabs.Trigger>
                      <Tabs.Trigger value="agents">
                        <Icon name="brain" />
                        智能体管理
                      </Tabs.Trigger>
                      <Tabs.Trigger value="wechat">
                        <Icon name="bubble-5" />
                        微信机器人
                      </Tabs.Trigger>
                      <Tabs.Trigger value="workflows">
                        <Icon name="checklist" />
                        {language.t("settings.workflows.title")}
                      </Tabs.Trigger>
                    </div>
                  </div>

                </div>
              </div>
            </div>
          </Tabs.List>
          <Tabs.Content value="general" class="no-scrollbar">
            <SettingsGeneral />
          </Tabs.Content>
          <Tabs.Content value="pets" class="no-scrollbar">
            <SettingsPet />
          </Tabs.Content>
          <Tabs.Content value="server" class="no-scrollbar p-0">
            <SettingsServer />
          </Tabs.Content>
          <Tabs.Content value="tools" class="no-scrollbar">
            <SettingsToolsStatus />
          </Tabs.Content>
          <Tabs.Content value="judge" class="no-scrollbar">
            <SettingsJudge />
          </Tabs.Content>
          <Tabs.Content value="providers" class="no-scrollbar">
            <SettingsProviders />
          </Tabs.Content>
          <Tabs.Content value="tokens" class="no-scrollbar">
            <Suspense fallback={
              <div class="size-full flex flex-col items-center justify-center bg-background-base gap-3 min-h-[360px]">
                <Spinner class="size-8 text-icon-brand-base" />
                <span class="text-12-regular text-text-weaker animate-pulse">正在加载 Token 统计数据…</span>
              </div>
            }>
              <SettingsTokens />
            </Suspense>
          </Tabs.Content>
          <Tabs.Content value="agents" class="no-scrollbar">
            <SettingsAgents />
          </Tabs.Content>
          <Tabs.Content value="wechat" class="no-scrollbar">
            <SettingsWeChat />
          </Tabs.Content>
          <Tabs.Content value="workflows" class="no-scrollbar">
            <SettingsWorkflows />
          </Tabs.Content>
        </Tabs>
      </div>
    </div>
  )
}
