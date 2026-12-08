import { Component, For, Show, createMemo, createResource, createSignal } from "solid-js"
import { Icon } from "@hivehack-io/ui/icon"
import { Button } from "@hivehack-io/ui/button"
import { IconButton } from "@hivehack-io/ui/icon-button"
import { TextField } from "@hivehack-io/ui/text-field"
import { Spinner } from "@hivehack-io/ui/spinner"
import { showToast } from "@hivehack-io/ui/toast"
import { useGlobalSDK } from "@/context/global-sdk"
import { useLanguage } from "@/context/language"
import { agentColor } from "@/utils/agent"
import { localizeAgentName, localizeAgentDescription, localizeAgentMode } from "@/utils/agent-i18n"

type AgentInfo = {
  name: string
  description?: string
  mode: "subagent" | "primary" | "all"
  native?: boolean
  hidden?: boolean
  color?: string
  prompt?: string
  temperature?: number
  topP?: number
  maxSteps?: number
  steps?: number
  skills?: string[]
  permission?: { permission: string; pattern: string; action: "allow" | "deny" | "ask" }[]
  model?: { providerID: string; modelID: string }
  options?: Record<string, unknown>
}

type SkillItem = {
  name: string
  description: string
  category?: string
  source?: "builtin" | "external"
}

type EditState = {
  name: string
  description: string
  prompt: string
  mode: "subagent" | "primary" | "all"
  color: string
  temperature: string
  maxSteps: string
  skills: string[]
  permission: Record<string, "allow" | "deny" | "ask">
  isNew: boolean
  native: boolean
}

const MODES: Array<"primary" | "subagent" | "all"> = ["primary", "subagent", "all"]

const PERMISSION_ITEMS = [
  { id: "read", title: "文件读取 (read)", description: "允许读取工作区文件内容" },
  { id: "edit", title: "文件修改 (edit)", description: "允许创建、编辑和重写文件内容" },
  { id: "glob", title: "文件检索 (glob)", description: "允许使用通配符模式搜索文件名" },
  { id: "grep", title: "文本搜索 (grep)", description: "允许在文件内容中搜索特定文本" },
  { id: "list", title: "列出目录 (list)", description: "允许查看文件夹下的文件列表" },
  { id: "bash", title: "命令执行 (bash)", description: "允许执行系统命令行指令" },
  { id: "task", title: "任务管理 (task)", description: "允许管理和执行复合子任务" },
  { id: "skill", title: "技能调用 (skill)", description: "允许发现并执行预设的安全或辅助专项技能" },
  { id: "lsp", title: "代码分析 (lsp)", description: "允许使用语言服务协议分析代码" },
  { id: "todoread", title: "待办读取 (todoread)", description: "允许读取当前项目的待办任务" },
  { id: "todowrite", title: "待办写入 (todowrite)", description: "允许修改和完成待办任务列表" },
  { id: "webfetch", title: "网页抓取 (webfetch)", description: "允许获取外部网页内容" },
  { id: "websearch", title: "网络搜索 (websearch)", description: "允许使用搜索引擎查找互联网信息" },
  { id: "codesearch", title: "代码检索 (codesearch)", description: "允许对整个代码库进行全局语义检索" },
  { id: "external_directory", title: "外部目录 (external_directory)", description: "允许访问当前工作区外的外部文件路径" },
  { id: "doom_loop", title: "死循环检测 (doom_loop)", description: "防止智能体陷入重复调用的死循环保护" },
  { id: "question", title: "向我提问 (question)", description: "允许智能体向你提出单选/多选题" },
  { id: "report_vulnerability", title: "报告漏洞 (report_vulnerability)", description: "允许记录并生成发现的漏洞报告" }
] as const

const ALL_PERMISSION_KEYS = PERMISSION_ITEMS.map(item => item.id)

// 与 settings-skills.tsx 保持一致的分组逻辑
function groupOf(category: string): { id: string; label: string } {
  const c = (category ?? "").toLowerCase()
  if (c.startsWith("cis-")) return { id: "cis", label: "CIS Benchmarks" }
  if (c.startsWith("wstg") || c.startsWith("masvs") || c.startsWith("masvs-") || c.startsWith("mastg")) {
    return { id: "owasp-test", label: "OWASP 测试方法学" }
  }
  if (c.startsWith("cwe-") || c === "cwe") return { id: "cwe", label: "CWE" }
  if (c.startsWith("ad-") || c.startsWith("kerberos") || c.startsWith("ntlm")) {
    return { id: "ad", label: "活动目录 / 内网" }
  }
  if (c.startsWith("aws-") || c.startsWith("azure-") || c.startsWith("gcp-")) {
    return { id: "cloud", label: "云安全" }
  }
  if (
    c === "authentication" ||
    c === "authorization" ||
    c === "injection" ||
    c === "business-logic" ||
    c === "session" ||
    c === "client-api" ||
    c.startsWith("auth")
  ) {
    return { id: "owasp-web", label: "OWASP Web" }
  }
  if (c === "other") return { id: "other", label: "其他" }
  return { id: "misc", label: "其他" }
}

function parsePermissionToMap(
  agentPermission?: { permission: string; pattern: string; action: "allow" | "deny" | "ask" }[],
  cfgPermission?: unknown,
  cfgTools?: Record<string, boolean>
): Record<string, "allow" | "deny" | "ask"> {
  const result: Record<string, "allow" | "deny" | "ask"> = {}

  // 1. Load from default/agent permissions returned by the backend
  if (agentPermission) {
    for (const rule of agentPermission) {
      if (!rule.permission || rule.permission === "*") continue
      result[rule.permission] = rule.action
    }
  }

  // 2. Load from global config overrides (which take higher precedence)
  if (cfgPermission) {
    if (typeof cfgPermission === "string") {
      const action = cfgPermission as "allow" | "ask" | "deny"
      for (const key of ALL_PERMISSION_KEYS) {
        result[key] = action
      }
    } else if (typeof cfgPermission === "object") {
      const map = cfgPermission as Record<string, unknown>
      for (const [key, value] of Object.entries(map)) {
        if (typeof value === "string" && (value === "allow" || value === "ask" || value === "deny")) {
          if (key === "*") {
            for (const pKey of ALL_PERMISSION_KEYS) {
              if (!result[pKey]) {
                result[pKey] = value as "allow" | "ask" | "deny"
              }
            }
          } else {
            result[key] = value as "allow" | "ask" | "deny"
          }
        }
      }
    }
  }

  // 3. Backward compatibility: if cfgTools has values, map true -> allow, false -> deny
  if (cfgTools) {
    for (const [tool, enabled] of Object.entries(cfgTools)) {
      if (tool === "write" || tool === "edit" || tool === "patch" || tool === "multiedit") {
        result["edit"] = enabled ? "allow" : "deny"
      } else if (result[tool] === undefined) {
        result[tool] = enabled ? "allow" : "deny"
      }
    }
  }

  // 4. Fill default value "ask" for any remaining unset permissions
  for (const key of ALL_PERMISSION_KEYS) {
    if (!result[key]) {
      result[key] = "ask"
    }
  }

  return result
}

function getNativeDefaultPermissions(agentName: string): Record<string, "allow" | "deny" | "ask"> {
  const result: Record<string, "allow" | "deny" | "ask"> = {}
  
  // Default values for standard agents
  // defaults contains: doom_loop: ask, external_directory: ask, question: deny, all others: allow
  for (const key of ALL_PERMISSION_KEYS) {
    if (key === "doom_loop" || key === "external_directory") {
      result[key] = "ask"
    } else if (key === "question") {
      result[key] = "deny"
    } else {
      result[key] = "allow"
    }
  }

  if (agentName === "hivehack") {
    result["question"] = "allow"
  } else if (agentName === "general") {
    result["todoread"] = "deny"
    result["todowrite"] = "deny"
    result["report_vulnerability"] = "deny"
  } else if (agentName === "explore") {
    for (const key of ALL_PERMISSION_KEYS) {
      result[key] = "deny"
    }
    const whitelist = ["grep", "glob", "list", "bash", "webfetch", "websearch", "codesearch", "read"]
    for (const key of whitelist) {
      result[key] = "allow"
    }
  } else if (
    agentName === "web-application" ||
    agentName === "mobile-application" ||
    agentName === "cloud-security" ||
    agentName === "internal-network"
  ) {
    result["question"] = "allow"
    result["todowrite"] = "deny"
    result["todoread"] = "deny"
    result["report_vulnerability"] = "allow"
  } else if (agentName === "proxy-agent" || agentName === "web-proxy-agent") {
    for (const key of ALL_PERMISSION_KEYS) {
      result[key] = "deny"
    }
    result["question"] = "allow"
    result["web_get_session_context"] = "allow"
  }

  return result
}

function emptyEdit(isNew: boolean): EditState {
  const defaultPermission: Record<string, "allow" | "deny" | "ask"> = {}
  for (const key of ALL_PERMISSION_KEYS) {
    defaultPermission[key] = "ask"
  }
  return {
    name: "",
    description: "",
    prompt: "",
    mode: "subagent",
    color: "",
    temperature: "",
    maxSteps: "",
    skills: [],
    permission: defaultPermission,
    isNew,
    native: false,
  }
}

export const SettingsAgents: Component = () => {
  const sdk = useGlobalSDK()
  const language = useLanguage()

  const [agents, { refetch }] = createResource(async () => {
    const res = await sdk.client.app.agents().catch(() => null)
    return ((res?.data ?? []) as unknown as AgentInfo[]).filter((a) => !a.hidden)
  })

  const [config, { refetch: refetchConfig }] = createResource(async () => {
    const res = await sdk.client.global.config.get().catch(() => null)
    return (res?.data ?? {}) as Record<string, unknown>
  })

  const [skills] = createResource(async () => {
    const res = await sdk.client.skill.list().catch(() => null)
    return (res?.data ?? []) as SkillItem[]
  })

  const [toolIds] = createResource(async () => {
    const res = await sdk.client.tool.ids().catch(() => null)
    return (res?.data ?? []) as string[]
  })

  const [edit, setEdit] = createSignal<EditState | null>(null)
  const [saving, setSaving] = createSignal(false)
  const [search, setSearch] = createSignal("")
  const [skillSearch, setSkillSearch] = createSignal("")
  const [skillCategory, setSkillCategory] = createSignal<string>("")

  const loc = () => language.locale()

  const configAgents = createMemo(() => {
    const cfg = config.latest as Record<string, unknown> | undefined
    return ((cfg?.agent ?? {}) as Record<string, Record<string, unknown>>)
  })

  const isCustomOverride = (name: string) => !!configAgents()[name]

  const filteredAgents = createMemo(() => {
    const q = search().toLowerCase().trim()
    const list = agents.latest ?? []
    if (!q) return list
    return list.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.description ?? "").toLowerCase().includes(q) ||
        localizeAgentName(a.name, loc()).toLowerCase().includes(q),
    )
  })

  // 按分组及数量聚合所有 skill。用于顶部分类选择器
  const skillGroups = createMemo(() => {
    const list = skills.latest ?? []
    const builtin = list.filter((s) => s.source === "builtin").length
    const external = list.filter((s) => s.source === "external").length
    const map = new Map<string, { id: string; label: string; count: number }>()
    if (builtin > 0) map.set("__builtin", { id: "__builtin", label: "内置技能", count: builtin })
    if (external > 0) map.set("__external", { id: "__external", label: "外置技能", count: external })
    for (const s of list) {
      const g = groupOf(s.category ?? "")
      const cur = map.get(g.id)
      if (cur) cur.count++
      else map.set(g.id, { id: g.id, label: g.label, count: 1 })
    }
    const sourceGroups = []
    if (builtin > 0) sourceGroups.push(map.get("__builtin")!)
    if (external > 0) sourceGroups.push(map.get("__external")!)
    map.delete("__builtin")
    map.delete("__external")
    return [...sourceGroups, ...Array.from(map.values()).sort((a, b) => b.count - a.count)]
  })

  const filteredSkills = createMemo(() => {
    const q = skillSearch().toLowerCase().trim()
    const cat = skillCategory()
    const list = skills.latest ?? []
    const selected = edit()?.skills ?? []
    let filtered = list
    if (cat === "__builtin") filtered = filtered.filter((s) => s.source === "builtin")
    else if (cat === "__external") filtered = filtered.filter((s) => s.source === "external")
    else if (cat) filtered = filtered.filter((s) => groupOf(s.category ?? "").id === cat)
    if (q) {
      filtered = filtered.filter(
        (s) =>
          s.name.toLowerCase().includes(q) ||
          s.description.toLowerCase().includes(q) ||
          (s.category ?? "").toLowerCase().includes(q),
      )
    }
    return [...filtered].sort((a, b) => {
      const aSelected = selected.includes(a.name) ? 0 : 1
      const bSelected = selected.includes(b.name) ? 0 : 1
      if (aSelected !== bSelected) return aSelected - bSelected
      return a.name.localeCompare(b.name)
    })
  })

  const startEdit = (agent: AgentInfo) => {
    const cfgAgent = configAgents()[agent.name] ?? {}
    setEdit({
      name: agent.name,
      description: agent.description ?? "",
      // 内置智能体(native=true)不允许查看 prompt；用户自定义的回填已保存的 prompt
      prompt: agent.native ? "" : ((cfgAgent.prompt as string) ?? agent.prompt ?? ""),
      mode: agent.mode,
      color: agent.color ?? "",
      temperature: agent.temperature != null ? String(agent.temperature) : "",
      maxSteps: agent.maxSteps != null ? String(agent.maxSteps) : "",
      skills: (cfgAgent.skills as string[] ?? agent.skills ?? []),
      permission: parsePermissionToMap(
        agent.permission ?? [],
        cfgAgent.permission,
        cfgAgent.tools as Record<string, boolean> | undefined
      ),
      isNew: false,
      native: !!agent.native,
    })
    setSkillSearch("")
    setSkillCategory("")
  }

  const startAdd = () => {
    setEdit(emptyEdit(true))
    setSkillSearch("")
    setSkillCategory("")
  }

  const cancelEdit = () => setEdit(null)

  const toggleSkill = (name: string) => {
    const e = edit()
    if (!e) return
    const next = e.skills.includes(name) ? e.skills.filter((s) => s !== name) : [...e.skills, name]
    setEdit({ ...e, skills: next })
  }

  const setPermission = (id: string, action: "allow" | "deny" | "ask") => {
    const e = edit()
    if (!e) return
    setEdit({ ...e, permission: { ...e.permission, [id]: action } })
  }

  const setAllPermissions = (action: "allow" | "deny" | "ask") => {
    const e = edit()
    if (!e) return
    const nextPermission: Record<string, "allow" | "deny" | "ask"> = {}
    for (const key of ALL_PERMISSION_KEYS) {
      nextPermission[key] = action
    }
    setEdit({ ...e, permission: nextPermission })
  }

  const resetPermissionsToDefault = () => {
    const e = edit()
    if (!e) return
    const defaultPermissionMap = getNativeDefaultPermissions(e.name)
    setEdit({ ...e, permission: defaultPermissionMap })
  }

  const saveAgent = async () => {
    const e = edit()
    if (!e) return
    if (!e.name.trim()) {
      showToast({ variant: "error", title: "名称不能为空" })
      return
    }
    if (e.isNew && (agents.latest ?? []).some((a) => a.name === e.name.trim())) {
      showToast({ variant: "error", title: "智能体名称已存在" })
      return
    }

    setSaving(true)
    try {
      const patch: Record<string, unknown> = {}
      if (!e.native) {
        if (e.description) patch.description = e.description
        if (e.prompt) patch.prompt = e.prompt
        if (e.mode) patch.mode = e.mode
      }
      const validColors = ["primary", "secondary", "accent", "success", "warning", "error", "info"]
      if (e.color && (/^#[0-9a-fA-F]{6}$/.test(e.color) || validColors.includes(e.color))) patch.color = e.color
      if (e.temperature) patch.temperature = parseFloat(e.temperature)
      if (e.maxSteps) patch.maxSteps = parseInt(e.maxSteps)
      patch.skills = e.skills
      
      // Save permissions and clear legacy tools property
      patch.permission = e.permission
      patch.tools = {}

      const res = await sdk.client.global.config.update({
        config: {
          agent: { [e.name.trim()]: patch },
        } as any,
      }) as unknown as { data?: unknown; error?: unknown }

      if (res.error) {
        const msg = typeof res.error === "string" ? res.error : JSON.stringify(res.error)
        showToast({ variant: "error", title: "保存失败", description: msg })
        return
      }

      showToast({ variant: "success", title: e.isNew ? "智能体已创建" : "智能体已更新" })
      setEdit(null)
      await Promise.all([refetch(), refetchConfig()])
    } catch (err) {
      showToast({
        variant: "error",
        title: "保存失败",
        description: err instanceof Error ? err.message : JSON.stringify(err),
      })
    } finally {
      setSaving(false)
    }
  }

  const disableAgent = async (name: string) => {
    try {
      await sdk.client.global.config.update({
        config: {
          agent: { [name]: { disable: true } },
        } as any,
      })
      showToast({ variant: "success", title: `已禁用 ${name}` })
      await Promise.all([refetch(), refetchConfig()])
    } catch (err) {
      showToast({ variant: "error", title: "操作失败", description: err instanceof Error ? err.message : String(err) })
    }
  }

  const enableAgent = async (name: string) => {
    try {
      await sdk.client.global.config.update({
        config: {
          agent: { [name]: { disable: false } },
        } as any,
      })
      showToast({ variant: "success", title: `已启用 ${name}` })
      await Promise.all([refetch(), refetchConfig()])
    } catch (err) {
      showToast({ variant: "error", title: "操作失败", description: err instanceof Error ? err.message : String(err) })
    }
  }

  const deleteAgent = async (name: string) => {
    try {
      await sdk.client.global.config.update({
        config: {
          agent: { [name]: { disable: true, hidden: true } },
        } as any,
      })
      showToast({ variant: "success", title: `已删除 ${name}` })
      setEdit(null)
      await Promise.all([refetch(), refetchConfig()])
    } catch (err) {
      showToast({ variant: "error", title: "删除失败", description: err instanceof Error ? err.message : JSON.stringify(err) })
    }
  }

  const resetAgent = async (name: string) => {
    try {
      await sdk.client.global.config.update({
        config: {
          agent: { [name]: {} },
        } as any,
      })
      showToast({ variant: "success", title: `已恢复 ${name} 的默认配置` })
      setEdit(null)
      await Promise.all([refetch(), refetchConfig()])
    } catch (err) {
      showToast({ variant: "error", title: "操作失败", description: err instanceof Error ? err.message : JSON.stringify(err) })
    }
  }

  const isDisabled = (name: string) => {
    const cfgAgent = configAgents()[name]
    return cfgAgent?.disable === true
  }

  return (
    <div class="flex flex-col h-full overflow-hidden">
      <Show when={agents.loading && agents.latest === undefined}>
        <div class="flex-1 flex items-center justify-center">
          <Spinner class="size-8 text-icon-brand-base" />
        </div>
      </Show>

      <Show when={!(agents.loading && agents.latest === undefined)}>
        <Show when={!edit()} fallback={
          <EditPanel
            edit={edit()!}
            setEdit={setEdit}
            saving={saving()}
            onSave={saveAgent}
            onCancel={cancelEdit}
            onDelete={deleteAgent}
            onReset={resetAgent}
            skills={filteredSkills()}
            totalSkills={skills.latest?.length ?? 0}
            skillSearch={skillSearch()}
            onSkillSearch={setSkillSearch}
            skillCategory={skillCategory()}
            onSkillCategory={setSkillCategory}
            skillGroups={skillGroups()}
            onToggleSkill={toggleSkill}
            onSetPermission={setPermission}
            onSetAllPermissions={setAllPermissions}
            onResetPermissionsToDefault={resetPermissionsToDefault}
            loc={loc()}
          />
        }>
          {/* Agent List View */}
          <div class="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-8 py-3 border-b border-border-weak-base">
            <div class="flex items-center gap-2">
              <h2 class="text-14-medium text-text-strong">{language.t("settings.agents.title")}</h2>
              <span class="text-12-regular text-text-weaker">
                {(agents.latest ?? []).length} 个智能体
              </span>
            </div>
            <div class="flex items-center gap-2">
              <div class="flex items-center gap-1 px-2 h-7 rounded-md bg-surface-base border border-border-weak-base">
                <Icon name="magnifying-glass" class="text-icon-weak-base" size="small" />
                <TextField
                  variant="ghost"
                  type="text"
                  value={search()}
                  onChange={(v) => setSearch(v)}
                  placeholder="搜索智能体..."
                  class="text-12-regular w-32"
                />
              </div>
              <Button size="small" onClick={startAdd}>
                <Icon name="plus-small" size="small" />
                新建智能体
              </Button>
            </div>
          </div>

          <div class="flex-1 overflow-y-auto no-scrollbar px-4 sm:px-8 pb-6">
            <div class="flex flex-col gap-1 pt-3 max-w-[720px] mx-auto w-full">
              <For each={filteredAgents()}>
                {(agent) => {
                  const idx = () => (agents.latest ?? []).filter((a) => a.mode !== "subagent").findIndex((a) => a.name === agent.name)
                  const color = () => agentColor(agent.name, agent.color, idx() >= 0 ? idx() : (agents.latest ?? []).indexOf(agent))
                  const disabled = () => isDisabled(agent.name)
                  return (
                    <div
                      class="flex items-center gap-3 px-3 py-2.5 rounded-lg border border-border-weak-base hover:bg-surface-raised-base transition-colors cursor-pointer group"
                      style={{
                        "border-left": `3px solid ${disabled() ? "var(--text-dimmed-base)" : color()}`,
                        opacity: disabled() ? "0.5" : undefined,
                      }}
                      onClick={() => startEdit(agent)}
                    >
                      <div
                        class="shrink-0 flex items-center justify-center size-8 rounded-lg text-[11px] font-bold uppercase"
                        style={{
                          background: `color-mix(in srgb, ${color()} 12%, transparent)`,
                          border: `1px solid color-mix(in srgb, ${color()} 25%, transparent)`,
                          color: color(),
                        }}
                      >
                        {agent.name.slice(0, 2)}
                      </div>
                      <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                        <div class="flex items-center gap-2">
                          <span class="text-13-medium text-text-strong truncate">
                            {localizeAgentName(agent.name, loc())}
                          </span>
                          <Show when={agent.native}>
                            <span class="text-[10px] px-1.5 py-0.5 rounded-full bg-surface-raised-base text-text-weaker">内置</span>
                          </Show>
                          <Show when={isCustomOverride(agent.name)}>
                            <span class="text-[10px] px-1.5 py-0.5 rounded-full bg-surface-raised-base text-text-weaker">已自定义</span>
                          </Show>
                        </div>
                        <Show when={agent.description}>
                          <span class="text-11-regular text-text-weaker truncate">
                            {localizeAgentDescription(agent.name, agent.description ?? "", loc())}
                          </span>
                        </Show>
                      </div>
                      <span
                        class="text-[10px] shrink-0 px-2 py-0.5 rounded-full font-medium"
                        style={{
                          background: `color-mix(in srgb, ${color()} 10%, transparent)`,
                          color: color(),
                        }}
                      >
                        {localizeAgentMode(agent.mode, loc())}
                      </span>
                      <div class="shrink-0 flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity" onClick={(e) => e.stopPropagation()}>
                        <Show when={disabled()} fallback={
                          <IconButton
                            icon="circle-ban-sign"
                            variant="ghost"
                            size="small"
                            title="禁用"
                            onClick={() => disableAgent(agent.name)}
                          />
                        }>
                          <IconButton
                            icon="circle-check"
                            variant="ghost"
                            size="small"
                            title="启用"
                            onClick={() => enableAgent(agent.name)}
                          />
                        </Show>
                      </div>
                    </div>
                  )
                }}
              </For>
              <Show when={filteredAgents().length === 0}>
                <div class="flex items-center justify-center py-12 text-text-weaker text-13-regular">
                  {search() ? "未找到匹配的智能体" : "暂无智能体"}
                </div>
              </Show>
            </div>
          </div>
        </Show>
      </Show>
    </div>
  )
}

const EditPanel: Component<{
  edit: EditState
  setEdit: (e: EditState | null) => void
  saving: boolean
  onSave: () => void
  onCancel: () => void
  onDelete: (name: string) => void
  onReset: (name: string) => void
  skills: SkillItem[]
  totalSkills: number
  skillSearch: string
  onSkillSearch: (v: string) => void
  skillCategory: string
  onSkillCategory: (v: string) => void
  skillGroups: { id: string; label: string; count: number }[]
  onToggleSkill: (name: string) => void
  onSetPermission: (id: string, action: "allow" | "deny" | "ask") => void
  onSetAllPermissions: (action: "allow" | "deny" | "ask") => void
  onResetPermissionsToDefault: () => void
  loc: string
}> = (props) => {
  const e = () => props.edit
  const update = (patch: Partial<EditState>) => props.setEdit({ ...e(), ...patch })
  const sdk = useGlobalSDK()
  const [previewSkill, setPreviewSkill] = createSignal<string | null>(null)
  const [previewContent, setPreviewContent] = createSignal<string | null>(null)
  const [previewLoading, setPreviewLoading] = createSignal(false)

  const togglePreview = (name: string) => {
    if (previewSkill() === name) {
      setPreviewSkill(null)
      setPreviewContent(null)
      return
    }
    setPreviewSkill(name)
    setPreviewContent(null)
    setPreviewLoading(true)
    sdk.client.skill
      .get({ name })
      .then((x) => {
        if (previewSkill() !== name) return
        setPreviewContent((x.data as { content?: string } | null)?.content ?? null)
      })
      .catch(() => {})
      .finally(() => setPreviewLoading(false))
  }

  return (
    <div class="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div class="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-8 py-3 border-b border-border-weak-base">
        <div class="flex items-center gap-2">
          <IconButton icon="arrow-left" variant="ghost" size="small" onClick={props.onCancel} />
          <h2 class="text-14-medium text-text-strong">
            {e().isNew ? "新建智能体" : `编辑 · ${localizeAgentName(e().name, props.loc)}`}
          </h2>
        </div>
        <div class="flex items-center gap-2">
          <Show when={!e().isNew && !e().native}>
            <Button size="small" onClick={() => props.onDelete(e().name)} class="text-red-400 hover:text-red-300">
              <Icon name="trash" size="small" />
              删除
            </Button>
          </Show>
          <Show when={e().native && !e().isNew}>
            <Button size="small" onClick={() => props.onReset(e().name)} class="text-amber-400 hover:text-amber-300">
              <Icon name="sliders" size="small" />
              恢复默认
            </Button>
          </Show>
          <Button size="small" onClick={props.onCancel}>取消</Button>
          <Button size="small" variant="primary" onClick={props.onSave} disabled={props.saving}>
            {props.saving ? <Spinner class="size-4" /> : null}
            保存
          </Button>
        </div>
      </div>

      {/* Form */}
      <div class="flex-1 overflow-y-auto no-scrollbar px-4 sm:px-8 pb-8">
        <div class="flex flex-col gap-5 pt-4 max-w-[600px] mx-auto w-full">
          {/* Name */}
          <FieldGroup label="标识名称" hint={e().native ? "内置智能体名称不可修改" : "唯一标识符，仅支持英文和连字符"}>
            <TextField
              value={e().name}
              onChange={(v) => update({ name: v })}
              placeholder="my-agent"
              disabled={!e().isNew}
              class="w-full"
            />
          </FieldGroup>

          {/* Description */}
          <FieldGroup label="描述" hint="描述智能体的用途和能力">
            <TextField
              value={e().description}
              onChange={(v) => update({ description: v })}
              placeholder="描述该智能体的功能..."
              class="w-full"
            />
          </FieldGroup>

          {/* Mode */}
          <FieldGroup label="模式">
            <div class="flex items-center gap-2">
              <For each={MODES}>
                {(m) => (
                  <button
                    class="px-3 py-1.5 text-12-medium rounded-md border transition-colors"
                    classList={{
                      "border-icon-brand-base bg-surface-brand-base text-text-brand-strong": e().mode === m,
                      "border-border-weak-base hover:bg-surface-raised-base text-text-base": e().mode !== m,
                    }}
                    onClick={() => update({ mode: m })}
                  >
                    {localizeAgentMode(m, props.loc)}
                  </button>
                )}
              </For>
            </div>
          </FieldGroup>

          {/* Color */}
          <FieldGroup label="颜色" hint="CSS 颜色值，如 #FF5733、red、cyan 等">
            <div class="flex items-center gap-2">
              <TextField
                value={e().color}
                onChange={(v) => update({ color: v })}
                placeholder="#FF5733"
                class="flex-1"
              />
              <Show when={e().color}>
                <div class="size-7 rounded-md border border-border-weak-base shrink-0" style={{ background: e().color }} />
              </Show>
            </div>
          </FieldGroup>

          {/* Temperature */}
          <div class="flex gap-4">
            <FieldGroup label="Temperature" hint="0~2" class="flex-1">
              <TextField
                value={e().temperature}
                onChange={(v) => update({ temperature: v })}
                placeholder="0.7"
                type="number"
                class="w-full"
              />
            </FieldGroup>
            <FieldGroup label="最大步数" hint="正整数" class="flex-1">
              <TextField
                value={e().maxSteps}
                onChange={(v) => update({ maxSteps: v })}
                placeholder="25"
                type="number"
                class="w-full"
              />
            </FieldGroup>
          </div>

          {/* Prompt — 非内置智能体可编辑（包含新建以及用户自定义） */}
          <Show when={!e().native}>
            <FieldGroup label="System Prompt" hint="智能体的系统提示词">
              <textarea
                value={e().prompt}
                onInput={(ev) => update({ prompt: ev.currentTarget.value })}
                placeholder="输入系统提示词..."
                class="w-full min-h-[160px] px-3 py-2 rounded-lg border border-border-weak-base bg-surface-base text-13-regular text-text-base resize-y focus:outline-none focus:border-icon-brand-base"
              />
            </FieldGroup>
          </Show>
          <Show when={e().native}>
            <div class="flex items-center gap-2 px-3 py-2.5 rounded-lg bg-surface-raised-base border border-border-weak-base">
              <Icon name="eye" class="text-icon-weak-base shrink-0" size="small" />
              <span class="text-12-regular text-text-weaker">内置默认智能体的 Prompt 不可查看或修改</span>
            </div>
          </Show>

          {/* Permissions */}
          <FieldGroup label="权限配置 (Permissions)" hint="配置该智能体可执行的操作权限">
            <div class="border border-border-weak-base rounded-lg p-3 bg-surface-base">
              {/* 一键/批量设置栏 */}
              <div class="flex flex-wrap items-center justify-between gap-2 mb-4 pb-3 border-b border-border-weak-base">
                <span class="text-12-medium text-text-weak">批量设置所有权限：</span>
                <div class="flex items-center gap-2">
                  <button
                    type="button"
                    class="px-2.5 py-1 text-11-medium rounded-md bg-surface-raised-stronger border border-border-weak-base hover:bg-surface-inset-base text-text-weak hover:text-text-base transition-colors cursor-pointer"
                    onClick={() => props.onResetPermissionsToDefault()}
                  >
                    恢复默认
                  </button>
                  <div class="flex items-center gap-1 bg-surface-inset-base p-0.5 rounded-lg border border-border-weak-base">
                    <button
                      type="button"
                      class="px-2.5 py-1 text-11-medium rounded-md hover:bg-emerald-500/10 text-emerald-400 transition-colors"
                      onClick={() => props.onSetAllPermissions("allow")}
                    >
                      一键允许 (放行)
                    </button>
                    <button
                      type="button"
                      class="px-2.5 py-1 text-11-medium rounded-md hover:bg-amber-500/10 text-amber-400 transition-colors"
                      onClick={() => props.onSetAllPermissions("ask")}
                    >
                      一键询问
                    </button>
                    <button
                      type="button"
                      class="px-2.5 py-1 text-11-medium rounded-md hover:bg-red-500/10 text-red-400 transition-colors"
                      onClick={() => props.onSetAllPermissions("deny")}
                    >
                      一键拒绝
                    </button>
                  </div>
                </div>
              </div>

              {/* 搜索过滤栏 */}
              <div class="flex items-center gap-1.5 px-2 py-1.5 mb-3 rounded-md bg-surface-inset-base border border-border-weak-base">
                <Icon name="magnifying-glass" class="text-icon-weak-base" size="small" />
                <input
                  type="text"
                  placeholder="搜索权限..."
                  class="flex-1 text-12-regular bg-transparent border-none outline-none text-text-base placeholder:text-text-weaker"
                  onInput={(ev) => {
                    const v = ev.currentTarget.value.toLowerCase()
                    ev.currentTarget.parentElement!.parentElement!.querySelectorAll('[data-perm-row]').forEach((el) => {
                      const text = (el as HTMLElement).dataset.permRow ?? ""
                      ;(el as HTMLElement).style.display = text.includes(v) ? "flex" : "none"
                    })
                  }}
                />
                <span class="text-11-regular text-text-weaker shrink-0">共 {PERMISSION_ITEMS.length} 项</span>
              </div>

              {/* 权限列表 */}
              <div class="flex flex-col gap-2 max-h-[360px] overflow-y-auto no-scrollbar pr-1">
                <For each={PERMISSION_ITEMS}>
                  {(item) => {
                    const currentAction = () => e().permission[item.id] ?? "ask"
                    const rowSearchText = `${item.id} ${item.title} ${item.description}`.toLowerCase()
                    return (
                      <div
                        data-perm-row={rowSearchText}
                        class="flex items-center justify-between gap-4 p-2 rounded-md hover:bg-surface-raised-base border border-transparent hover:border-border-weak-base transition-all"
                      >
                        <div class="flex flex-col gap-0.5 min-w-0 flex-1">
                          <span class="text-12-medium text-text-strong">{item.title}</span>
                          <span class="text-11-regular text-text-weaker truncate">{item.description}</span>
                        </div>

                        {/* 三态按钮组 */}
                        <div class="shrink-0 flex items-center gap-0.5 bg-surface-inset-base p-0.5 rounded-lg border border-border-weak-base">
                          <For each={["allow", "ask", "deny"]}>
                            {(action) => {
                              const active = () => currentAction() === action
                              return (
                                <button
                                  type="button"
                                  class="px-2 py-1 text-[11px] font-medium rounded-md transition-all cursor-pointer font-sans"
                                  classList={{
                                    "bg-emerald-500/15 text-emerald-400 font-semibold": active() && action === "allow",
                                    "bg-amber-500/15 text-amber-400 font-semibold": active() && action === "ask",
                                    "bg-red-500/15 text-red-400 font-semibold": active() && action === "deny",
                                    "text-text-weaker hover:text-text-weak hover:bg-surface-raised-base": !active(),
                                  }}
                                  onClick={() => props.onSetPermission(item.id, action as "allow" | "ask" | "deny")}
                                >
                                  {action === "allow" ? "允许" : action === "ask" ? "询问" : "拒绝"}
                                </button>
                              )
                            }}
                          </For>
                        </div>
                      </div>
                    )
                  }}
                </For>
              </div>
            </div>
          </FieldGroup>

          {/* Skills */}
          <FieldGroup label="技能 (Skills)" hint="选择该智能体可使用的技能">
            <Show when={e().skills.length > 0}>
              <div class="flex flex-wrap gap-1.5 mb-2">
                <For each={e().skills}>
                  {(name) => (
                    <span class="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-surface-brand-base text-text-brand-strong text-11-medium">
                      {name}
                      <button class="hover:text-text-strong" onClick={() => props.onToggleSkill(name)}>
                        <Icon name="close-small" size="small" />
                      </button>
                    </span>
                  )}
                </For>
              </div>
            </Show>

            <div class="border border-border-weak-base rounded-lg overflow-hidden">
              {/* 分类筛选栏 */}
              <div class="flex flex-wrap items-center gap-1 px-2 py-1.5 border-b border-border-weak-base bg-surface-base">
                <button
                  type="button"
                  class="text-11-regular px-2 py-0.5 rounded transition-colors"
                  classList={{
                    "bg-surface-brand-base text-text-brand-strong": props.skillCategory === "",
                    "text-text-weaker hover:bg-surface-raised-base": props.skillCategory !== "",
                  }}
                  onClick={() => props.onSkillCategory("")}
                >
                  全部 ({props.totalSkills})
                </button>
                <For each={props.skillGroups}>
                  {(g) => (
                    <button
                      type="button"
                      class="text-11-regular px-2 py-0.5 rounded transition-colors"
                      classList={{
                        "bg-surface-brand-base text-text-brand-strong": props.skillCategory === g.id,
                        "text-text-weaker hover:bg-surface-raised-base": props.skillCategory !== g.id,
                      }}
                      onClick={() => props.onSkillCategory(g.id)}
                    >
                      {g.label} ({g.count})
                    </button>
                  )}
                </For>
              </div>
              {/* 搜索框 */}
              <div class="flex items-center gap-1 px-2 py-1.5 border-b border-border-weak-base bg-surface-base">
                <Icon name="magnifying-glass" class="text-icon-weak-base" size="small" />
                <TextField
                  variant="ghost"
                  type="text"
                  value={props.skillSearch}
                  onChange={props.onSkillSearch}
                  placeholder="搜索技能..."
                  class="text-12-regular flex-1"
                />
                <span class="text-11-regular text-text-weaker shrink-0">共 {props.skills.length}</span>
              </div>
              <div class="max-h-[320px] overflow-y-auto">
                <Show when={props.skills.length > 0} fallback={
                  <div class="px-3 py-4 text-center text-12-regular text-text-weaker">
                    {props.skillSearch || props.skillCategory ? "未找到匹配的技能" : "暂无可用技能"}
                  </div>
                }>
                  <For each={props.skills}>
                    {(skill) => {
                      const selected = () => e().skills.includes(skill.name)
                      const previewing = () => previewSkill() === skill.name
                      return (
                        <div class="flex flex-col">
                          <div class="w-full flex items-center gap-2 px-3 py-1.5 hover:bg-surface-raised-base transition-colors">
                            <button
                              type="button"
                              class="flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
                              onClick={() => props.onToggleSkill(skill.name)}
                            >
                              <div
                                class="shrink-0 size-4 rounded border flex items-center justify-center transition-colors"
                                classList={{
                                  "border-icon-brand-base bg-surface-brand-base": selected(),
                                  "border-border-base": !selected(),
                                }}
                              >
                                <Show when={selected()}>
                                  <Icon name="check" size="small" class="text-text-brand-strong" />
                                </Show>
                              </div>
                              <div class="flex flex-col gap-0 min-w-0 flex-1">
                                <span class="text-12-medium text-text-base truncate">{skill.name}</span>
                                <Show when={skill.description}>
                                  <span class="text-11-regular text-text-weaker truncate">{skill.description}</span>
                                </Show>
                              </div>
                            </button>
                            <Show when={skill.category}>
                              <span class="text-[10px] text-text-weaker shrink-0">{skill.category}</span>
                            </Show>
                            <button
                              type="button"
                              class="shrink-0 p-0.5 rounded hover:bg-surface-inset-base transition-colors"
                              classList={{ "text-icon-brand-base": previewing(), "text-icon-weak-base hover:text-icon-base": !previewing() }}
                              onClick={(ev) => { ev.stopPropagation(); togglePreview(skill.name) }}
                              title="预览技能内容"
                            >
                              <Icon name="eye" size="small" />
                            </button>
                          </div>
                          <Show when={previewing()}>
                            <div class="mx-3 mb-1.5 p-2 rounded-md bg-surface-inset-base border border-border-weak-base">
                              <Show when={previewLoading()}>
                                <div class="flex items-center gap-2 text-11-regular text-text-weaker">
                                  <Spinner class="size-3.5" />
                                  加载中…
                                </div>
                              </Show>
                              <Show when={!previewLoading() && previewContent()}>
                                <pre class="text-11-regular text-text-base whitespace-pre-wrap break-words leading-relaxed max-h-[280px] overflow-y-auto">{previewContent()}</pre>
                              </Show>
                              <Show when={!previewLoading() && !previewContent()}>
                                <span class="text-11-regular text-text-weaker">无内容</span>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      )
                    }}
                  </For>
                </Show>
              </div>
            </div>
          </FieldGroup>
        </div>
      </div>
    </div>
  )
}

const FieldGroup: Component<{
  label: string
  hint?: string
  class?: string
  children: any
}> = (props) => (
  <div class={`flex flex-col gap-1.5 ${props.class ?? ""}`}>
    <div class="flex items-baseline gap-2">
      <label class="text-12-medium text-text-strong">{props.label}</label>
      <Show when={props.hint}>
        <span class="text-11-regular text-text-weaker">{props.hint}</span>
      </Show>
    </div>
    {props.children}
  </div>
)
