import { SettingsMcp } from "@/components/settings-mcp"

export default function McpPage() {
  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      <div class="shrink-0 px-6 py-4 border-b border-border-weak-base">
        <h1 class="text-[20px] font-bold text-text-strong leading-tight">MCP</h1>
        <p class="text-[13px] text-text-weak mt-0.5">连接外部工具与数据源，扩展智能体能力。</p>
      </div>
      <div class="flex-1 min-h-0 w-full overflow-hidden">
        <SettingsMcp />
      </div>
    </div>
  )
}
