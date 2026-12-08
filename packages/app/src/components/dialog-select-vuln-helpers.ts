import type { Vulnerability } from "@hivehack-io/sdk/v2/client"

export const SEVERITY_LABEL: Record<string, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
  info: "Info",
}

export const SEVERITY_COLOR: Record<string, string> = {
  critical: "var(--icon-critical-base)",
  high: "#f97316",
  medium: "var(--icon-warning-base)",
  low: "var(--icon-success-base)",
  info: "var(--border-base)",
}

export const STATUS_LABEL: Record<string, string> = {
  open: "Open",
  fixed: "Fixed",
  ignored: "Ignored",
}

export const SEV_ORDER: Record<string, number> = {
  critical: 0,
  high: 1,
  medium: 2,
  low: 3,
  info: 4,
}

export function buildVulnLabel(v: Vulnerability) {
  const target = v.endpoint || v.file
  const suffix = target ? ` · ${target}` : ""
  return `${SEVERITY_LABEL[v.severity] ?? v.severity} · ${v.title}${suffix}`
}

export function buildVulnContextText(v: Vulnerability): string {
  const lines: string[] = []
  lines.push(`## Vulnerability context: ${v.title}`)
  lines.push("")
  lines.push(
    `**Severity**: ${SEVERITY_LABEL[v.severity] ?? v.severity}  **Status**: ${
      STATUS_LABEL[v.status ?? "open"] ?? v.status
    }`,
  )
  if (v.cwe_id) lines.push(`**CWE**: ${v.cwe_id}`)
  if (v.endpoint) lines.push(`**Endpoint**: ${v.endpoint}`)
  if (v.file) {
    const loc =
      v.line_start
        ? `${v.file}:${v.line_start}${v.line_end && v.line_end !== v.line_start ? "-" + v.line_end : ""}`
        : v.file
    lines.push(`**Location**: \`${loc}\``)
  }
  if (v.attack_vector) lines.push(`**Attack vector**: ${v.attack_vector}`)
  lines.push("")
  lines.push("**Description**:")
  lines.push(v.description?.trim() || "-")
  if (v.steps_to_reproduce?.trim()) {
    lines.push("")
    lines.push("**Steps to reproduce**:")
    lines.push(v.steps_to_reproduce.trim())
  }
  if (v.poc?.trim()) {
    lines.push("")
    lines.push("**PoC**:")
    lines.push("```")
    lines.push(v.poc.trim())
    lines.push("```")
  }
  if (v.business_impact?.trim()) {
    lines.push("")
    lines.push("**Business impact**:")
    lines.push(v.business_impact.trim())
  }
  if (v.recommendation?.trim()) {
    lines.push("")
    lines.push("**Recommendation**:")
    lines.push(v.recommendation.trim())
  }
  return lines.join("\n")
}
