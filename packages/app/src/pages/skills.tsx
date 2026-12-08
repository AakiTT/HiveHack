import { SettingsSkills } from "@/components/settings-skills"

export default function SkillsPage() {
  return (
    <div class="flex-1 min-h-0 w-full h-full flex flex-col bg-background-base">
      <div class="shrink-0 px-6 py-4 border-b border-border-weak-base">
        <h1 class="text-[20px] font-bold text-text-strong leading-tight tracking-wider">SKILL</h1>
        <p class="text-[13px] text-text-weak mt-0.5">管理预置技能（OWASP / WSTG / CIS 等），支持启用 / 禁用 / 删除 / 导入。</p>
      </div>
      <div class="flex-1 min-h-0 w-full overflow-hidden">
        <SettingsSkills />
      </div>
    </div>
  )
}
