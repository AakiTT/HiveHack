// Frontend localization for native agent display names, descriptions, and mode labels.
// Custom (user-defined) agents fall back to backend-provided strings.

const ZH_NAMES: Record<string, string> = {
  hivehack: "HiveHack",
  general: "通用智能体",
  explore: "代码探索",
  "web-application": "Web 应用安全",
  "mobile-application": "移动应用安全",
  "cloud-security": "云安全",
  "internal-network": "内网渗透",
  "proxy-agent": "代理编排",
  "proxy-analyzer": "代理分析",
  "proxy-tester-idor": "IDOR 测试",
  "proxy-tester-authz": "授权绕过测试",
  "proxy-tester-mass-assignment": "批量赋值测试",
  "proxy-tester-injection": "注入测试",
  "proxy-tester-authn": "身份认证测试",
  "proxy-tester-business-logic": "业务逻辑测试",
  "proxy-tester-ssrf": "SSRF 测试",
  "proxy-tester-file-attacks": "文件攻击测试",
}

const ZH_DESCRIPTIONS: Record<string, string> = {
  hivehack: "默认 HiveHack 智能体，AI 驱动的攻击性安全测试，具备完整工具权限。",
  general: "通用智能体，用于研究复杂问题与多步骤任务，可并行执行多个工作单元。",
  explore:
    "代码库探索专家。按模式查找文件、关键字搜索、回答代码相关问题。可指定 quick / medium / very thorough 三种深度。",
  "web-application": "Web 应用安全专家。OWASP Top 10、WSTG 测试方法学、API 安全测试。",
  "mobile-application":
    "移动应用安全专家。Android / iOS 测试，OWASP MASTG / MASVS，静态与动态分析，Frida / Objection。",
  "cloud-security": "云安全专家。AWS、Azure、GCP 安全测试，IAM 与 CIS 基准。",
  "internal-network": "内网与活动目录专家。AD 攻击、Kerberos、横向移动。",
  "proxy-agent": "代理编排智能体。读取会话上下文，按需调度漏洞测试子智能体。",
}

const ZH_MODE: Record<string, string> = {
  primary: "主智能体",
  subagent: "子智能体",
  all: "通用",
}

const isZh = (locale: string) => locale.startsWith("zh")

export function localizeAgentName(name: string, locale: string): string {
  if (isZh(locale)) return ZH_NAMES[name] ?? name
  return name
}

export function localizeAgentDescription(name: string, fallback: string, locale: string): string {
  if (isZh(locale)) return ZH_DESCRIPTIONS[name] ?? fallback
  return fallback
}

export function localizeAgentMode(mode: string, locale: string): string {
  if (isZh(locale)) return ZH_MODE[mode] ?? mode
  return mode
}
