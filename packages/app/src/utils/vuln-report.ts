// Build a self-contained HTML security report from a list of vulnerability
// rows. The report is a single HTML document — no external assets except a
// CDN-loaded ECharts script — so users can open / share it directly.
//
// Layout:
//   - Hero banner: title, subtitle, severity stat cards, fix-status donut
//   - Sticky sidebar TOC with active-section highlight
//   - Toolbar: severity / status / project chips + title search
//   - Charts: severity donut, fix-status donut, top-files bar, top-CWE bar
//   - Vulnerability cards (collapsible) with copy-link, anchor sync,
//     status color rail, severity / status badges, meta grid, sections
//   - Theme toggle (light/dark), back-to-top FAB, print stylesheet

import { DateTime } from "luxon"

type Severity = "critical" | "high" | "medium" | "low" | "info"
type Status = "open" | "fixed" | "ignored"

export type VulnReportRow = {
  vuln: {
    id?: string
    severity: Severity
    title: string
    description: string
    cwe_id?: string
    file?: string
    line_start?: number
    line_end?: number
    steps_to_reproduce?: string
    business_impact?: string
    recommendation?: string
    poc?: string
    status: Status
    time?: { created: number; updated: number }
  }
  sessionTitle: string
  projectName: string
}

const SEVERITY_ORDER: Severity[] = ["critical", "high", "medium", "low", "info"]

const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "严重",
  high: "高危",
  medium: "中危",
  low: "低危",
  info: "信息",
}

const STATUS_LABEL: Record<Status, string> = {
  open: "未修复",
  fixed: "已修复",
  ignored: "已忽略",
}

const STATUS_ORDER: Status[] = ["open", "fixed", "ignored"]

const SEV_COLORS: Record<Severity, string> = {
  critical: "#dc2626",
  high: "#ef4444",
  medium: "#f97316",
  low: "#22c55e",
  info: "#0ea5e9",
}

const STATUS_COLORS: Record<Status, string> = {
  open: "#ef4444",
  fixed: "#22c55e",
  ignored: "#94a3b8",
}

function esc(s: string | number | undefined | null): string {
  if (s === undefined || s === null) return ""
  return String(s).replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;"
      case "<":
        return "&lt;"
      case ">":
        return "&gt;"
      case '"':
        return "&quot;"
      case "'":
        return "&#39;"
      default:
        return c
    }
  })
}

function escMultiline(s: string): string {
  return esc(s).replace(/\r?\n/g, "<br>")
}

function sevCss(s: Severity): "danger" | "warning" | "ok" | "info" | "low" {
  if (s === "critical" || s === "high") return "danger"
  if (s === "medium") return "warning"
  if (s === "low") return "low"
  return "info"
}

function location(v: VulnReportRow["vuln"]): string {
  if (!v.file) return ""
  if (!v.line_start) return v.file
  if (v.line_end && v.line_end !== v.line_start) return `${v.file}:${v.line_start}-${v.line_end}`
  return `${v.file}:${v.line_start}`
}

function shortFile(p: string): string {
  if (!p) return p
  // Drop everything before the workspace marker if present.
  const m = p.replace(/\\/g, "/").split("/")
  return m.slice(-2).join("/") || p
}

// --- Inline SVG charts (offline / no CDN) ---
// We render charts directly as static SVG/HTML so reports work without
// JavaScript or external assets. Donuts use a single ring with arc paths;
// bars use plain divs (track + fill) for simpler styling.

function polar(cx: number, cy: number, r: number, ang: number) {
  return [cx + r * Math.cos(ang), cy + r * Math.sin(ang)] as const
}

function donutSvg(
  data: { name: string; value: number; color: string }[],
  centerLabel: string,
): string {
  const total = data.reduce((s, d) => s + d.value, 0)
  if (total <= 0) return `<div class="chart-empty">暂无数据</div>`
  const cx = 110
  const cy = 100
  const rOut = 78
  const rIn = 50
  let acc = 0
  const arcs = data
    .filter((d) => d.value > 0)
    .map((d) => {
      const a0 = (acc / total) * Math.PI * 2 - Math.PI / 2
      acc += d.value
      const a1 = (acc / total) * Math.PI * 2 - Math.PI / 2
      // Single 100% slice → render as two concentric circles to avoid the
      // 360° arc collapsing into a zero-length path.
      if (d.value === total) {
        return `<circle cx="${cx}" cy="${cy}" r="${rOut}" fill="${d.color}"/><circle cx="${cx}" cy="${cy}" r="${rIn}" fill="var(--surface)"/>`
      }
      const large = a1 - a0 > Math.PI ? 1 : 0
      const [x1, y1] = polar(cx, cy, rOut, a0)
      const [x2, y2] = polar(cx, cy, rOut, a1)
      const [x3, y3] = polar(cx, cy, rIn, a1)
      const [x4, y4] = polar(cx, cy, rIn, a0)
      return `<path d="M ${x1.toFixed(2)} ${y1.toFixed(2)} A ${rOut} ${rOut} 0 ${large} 1 ${x2.toFixed(2)} ${y2.toFixed(2)} L ${x3.toFixed(2)} ${y3.toFixed(2)} A ${rIn} ${rIn} 0 ${large} 0 ${x4.toFixed(2)} ${y4.toFixed(2)} Z" fill="${d.color}"/>`
    })
    .join("")
  const legend = data
    .filter((d) => d.value > 0)
    .map((d) => {
      const pct = Math.round((d.value / total) * 100)
      return `<div class="legend-row"><span class="legend-dot" style="background:${d.color}"></span><span class="legend-name">${esc(d.name)}</span><span class="legend-val"><b>${d.value}</b> · ${pct}%</span></div>`
    })
    .join("")
  return `<div class="donut">
    <svg viewBox="0 0 220 200" class="donut__svg" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${esc(centerLabel)}">${arcs}
      <text x="110" y="98" text-anchor="middle" class="donut__big">${total}</text>
      <text x="110" y="118" text-anchor="middle" class="donut__small">${esc(centerLabel)}</text>
    </svg>
    <div class="donut__legend">${legend}</div>
  </div>`
}

function barSvg(cats: string[], vals: number[]): string {
  if (cats.length === 0) return `<div class="chart-empty">暂无数据</div>`
  const max = Math.max(1, ...vals)
  const rows = cats
    .map((c, i) => {
      const v = vals[i] ?? 0
      const pct = Math.max(0, Math.min(100, (v / max) * 100))
      const short = c.length > 36 ? c.slice(0, 34) + "…" : c
      return `<div class="bar-row" title="${esc(c)}">
        <div class="bar-label">${esc(short)}</div>
        <div class="bar-track"><div class="bar-fill" style="width:${pct.toFixed(2)}%"></div></div>
        <div class="bar-val">${v}</div>
      </div>`
    })
    .join("")
  return `<div class="bars">${rows}</div>`
}

// One severity stat card.
function statCard(s: Severity, value: number, total: number): string {
  const pct = total > 0 ? Math.round((value / total) * 100) : 0
  return `<button class="stat-card sev-${s}" data-sev-filter="${s}" type="button" aria-label="${esc(SEVERITY_LABEL[s])} ${value} 条">
    <div class="stat-card__hd"><span class="dot"></span><span class="stat-card__lbl">${esc(SEVERITY_LABEL[s])}</span></div>
    <div class="stat-card__val">${value}</div>
    <div class="stat-card__sub">${pct}% · 占比</div>
  </button>`
}

function renderVulnCard(r: VulnReportRow, idx: number): string {
  const v = r.vuln
  const sevLabel = SEVERITY_LABEL[v.severity]
  const sev = sevCss(v.severity)
  const loc = location(v)
  const ts = v.time
    ? DateTime.fromMillis(v.time.updated ?? v.time.created).toFormat("yyyy-MM-dd HH:mm:ss")
    : "—"
  const created = v.time
    ? DateTime.fromMillis(v.time.created).toFormat("yyyy-MM-dd HH:mm:ss")
    : "—"

  const sections: string[] = []
  sections.push(
    `<div class="vc__section"><div class="vc__h">漏洞描述</div><div class="vc__body">${escMultiline(v.description || "—")}</div></div>`,
  )
  if (v.steps_to_reproduce) {
    sections.push(
      `<div class="vc__section"><div class="vc__h">复现步骤</div><pre><code>${esc(v.steps_to_reproduce)}</code></pre></div>`,
    )
  }
  if (v.poc) {
    sections.push(
      `<div class="vc__section"><div class="vc__h">验证依据 (PoC)</div><pre><code>${esc(v.poc)}</code></pre></div>`,
    )
  }
  if (v.business_impact) {
    sections.push(
      `<div class="vc__section"><div class="vc__h">业务影响</div><div class="vc__body">${escMultiline(v.business_impact)}</div></div>`,
    )
  }
  if (v.recommendation) {
    sections.push(
      `<div class="vc__section"><div class="vc__h">修复建议</div><div class="vc__body">${escMultiline(v.recommendation)}</div></div>`,
    )
  }

  const fileShort = loc ? esc(shortFile(loc)) : "—"
  const fileFull = loc ? esc(loc) : ""

  // Pre-build a Markdown export so the in-card copy button just reads it
  // from a data attribute (URL-encoded to survive HTML attribute quoting).
  const md = encodeURIComponent(buildVulnMarkdown(r))
  return `<article class="vc ${sev} status-${v.status}" data-vid="vuln-${idx}" data-sev="${v.severity}" data-status="${v.status}" data-project="${esc(r.projectName)}" id="vuln-${idx}">
  <div class="vc__rail"></div>
  <header class="vc__head">
    <div class="vc__num">#${idx}</div>
    <h4 class="vc__title">${esc(v.title)}</h4>
    <div class="vc__tags">
      <span class="badge ${sev}"><span class="dot"></span>${sevLabel}</span>
      <span class="status-pill status-${v.status}">${STATUS_LABEL[v.status]}</span>
      ${v.cwe_id ? `<span class="cwe-pill">${esc(v.cwe_id)}</span>` : ""}
    </div>
    <div class="vc__actions">
      <button type="button" class="iconbtn copy-md" title="一键复制 Markdown" data-md="${md}" aria-label="一键复制">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
        <span class="iconbtn__lbl">复制</span>
      </button>
    </div>
  </header>
  <div class="vc__meta">
    <div class="vc__meta-cell"><span class="vc__meta-k">项目</span><span class="vc__meta-v">${esc(r.projectName || "—")}</span></div>
    <div class="vc__meta-cell"><span class="vc__meta-k">会话</span><span class="vc__meta-v" title="${esc(r.sessionTitle)}">${esc(r.sessionTitle || "—")}</span></div>
    <div class="vc__meta-cell vc__meta-cell--wide"><span class="vc__meta-k">位置</span>${loc ? `<code class="loc" title="${fileFull}">${fileShort}</code>` : '<span class="vc__meta-v">—</span>'}</div>
    <div class="vc__meta-cell"><span class="vc__meta-k">发现</span><span class="vc__meta-v">${esc(created)}</span></div>
    <div class="vc__meta-cell"><span class="vc__meta-k">更新</span><span class="vc__meta-v">${esc(ts)}</span></div>
  </div>
  <div class="vc__content">
    ${sections.join("\n    ")}
  </div>
</article>`
}

// Build a Markdown document for a single vulnerability row. Used by the
// vulnerability detail dialog's "Export" button.
export function buildVulnMarkdown(row: VulnReportRow): string {
  const v = row.vuln
  const loc = location(v)
  const created = v.time?.created
    ? DateTime.fromMillis(v.time.created).toFormat("yyyy-MM-dd HH:mm:ss")
    : "—"
  const updated = v.time?.updated
    ? DateTime.fromMillis(v.time.updated).toFormat("yyyy-MM-dd HH:mm:ss")
    : "—"

  const lines: string[] = []
  lines.push(`# ${v.title}`)
  lines.push("")
  lines.push(`> **严重程度**：${SEVERITY_LABEL[v.severity]}　**状态**：${STATUS_LABEL[v.status]}`)
  lines.push("")
  lines.push("## 基本信息")
  lines.push("")
  lines.push("| 字段 | 内容 |")
  lines.push("| --- | --- |")
  lines.push(`| 项目 | ${row.projectName || "—"} |`)
  lines.push(`| 会话 | ${row.sessionTitle || "—"} |`)
  lines.push(`| CWE | ${v.cwe_id || "—"} |`)
  lines.push(`| 位置 | ${loc ? "`" + loc + "`" : "—"} |`)
  lines.push(`| 发现时间 | ${created} |`)
  lines.push(`| 更新时间 | ${updated} |`)
  lines.push("")

  lines.push("## 描述")
  lines.push("")
  lines.push(v.description?.trim() || "—")
  lines.push("")

  if (v.steps_to_reproduce?.trim()) {
    lines.push("## 复现步骤")
    lines.push("")
    lines.push(v.steps_to_reproduce.trim())
    lines.push("")
  }

  if (v.poc?.trim()) {
    lines.push("## 验证依据 (PoC)")
    lines.push("")
    lines.push("```")
    lines.push(v.poc.trim())
    lines.push("```")
    lines.push("")
  }

  if (v.business_impact?.trim()) {
    lines.push("## 业务影响")
    lines.push("")
    lines.push(v.business_impact.trim())
    lines.push("")
  }

  if (v.recommendation?.trim()) {
    lines.push("## 处置建议")
    lines.push("")
    lines.push(v.recommendation.trim())
    lines.push("")
  }

  lines.push("---")
  lines.push("")
  lines.push(`*由 HiveHack 于 ${DateTime.now().toFormat("yyyy-MM-dd HH:mm:ss")} 导出*`)
  lines.push("")
  return lines.join("\n")
}

export function buildVulnReportHtml(rows: VulnReportRow[], scope: string): string {
  const sevCounts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 }
  const statusCounts: Record<Status, number> = { open: 0, fixed: 0, ignored: 0 }
  const fileCounts = new Map<string, number>()
  const cweCounts = new Map<string, number>()
  const projectSet = new Set<string>()

  for (const r of rows) {
    sevCounts[r.vuln.severity]++
    statusCounts[r.vuln.status]++
    if (r.projectName) projectSet.add(r.projectName)
    if (r.vuln.file) {
      const k = shortFile(r.vuln.file)
      fileCounts.set(k, (fileCounts.get(k) ?? 0) + 1)
    }
    if (r.vuln.cwe_id) {
      cweCounts.set(r.vuln.cwe_id, (cweCounts.get(r.vuln.cwe_id) ?? 0) + 1)
    }
  }

  const total = rows.length
  const projects = Array.from(projectSet).sort()
  const targets = projects.join("、") || "(未知)"
  const generatedAt = DateTime.now().toFormat("yyyy-MM-dd HH:mm:ss")
  const fixRate = total > 0 ? Math.round((statusCounts.fixed / total) * 100) : 0

  // Group by severity in fixed order.
  const groups = SEVERITY_ORDER.map((s) => ({
    sev: s,
    items: rows.filter((r) => r.vuln.severity === s),
  })).filter((g) => g.items.length > 0)

  // Top files / CWEs (descending).
  const topFiles = Array.from(fileCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)
  const topCwes = Array.from(cweCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 8)

  // === Body ===
  let body = `<h2 id="overview">一、报告概述</h2>`
  body += `<div class="overview-grid">
    <div class="ov-cell"><div class="ov-k">项目 / 目标</div><div class="ov-v">${esc(targets)}</div></div>
    <div class="ov-cell"><div class="ov-k">报告范围</div><div class="ov-v">${esc(scope)}</div></div>
    <div class="ov-cell"><div class="ov-k">生成时间</div><div class="ov-v">${esc(generatedAt)}</div></div>
    <div class="ov-cell"><div class="ov-k">漏洞总数</div><div class="ov-v"><b>${total}</b> 条</div></div>
  </div>`

  body += `<h2 id="stats">二、漏洞统计</h2>`
  body += `<div class="stat-grid">${SEVERITY_ORDER.map((s) => statCard(s, sevCounts[s], total)).join("")}</div>`

  const sevDonutData = SEVERITY_ORDER.filter((s) => sevCounts[s] > 0).map((s) => ({
    name: SEVERITY_LABEL[s],
    value: sevCounts[s],
    color: SEV_COLORS[s],
  }))
  const statusDonutData = STATUS_ORDER.filter((s) => statusCounts[s] > 0).map((s) => ({
    name: STATUS_LABEL[s],
    value: statusCounts[s],
    color: STATUS_COLORS[s],
  }))

  body += `<div class="charts">
    <div class="chart-card"><div class="chart-card__hd">严重度分布</div><div class="chart">${donutSvg(sevDonutData, "共计")}</div></div>
    <div class="chart-card"><div class="chart-card__hd">修复进度 <span class="chart-card__sub">${fixRate}%</span></div><div class="chart">${donutSvg(statusDonutData, "状态")}</div></div>
    ${topFiles.length > 0 ? `<div class="chart-card chart-card--wide"><div class="chart-card__hd">TOP 受影响文件</div><div class="chart">${barSvg(topFiles.map((e) => e[0]), topFiles.map((e) => e[1]))}</div></div>` : ""}
    ${topCwes.length > 0 ? `<div class="chart-card chart-card--wide"><div class="chart-card__hd">TOP CWE 类别</div><div class="chart">${barSvg(topCwes.map((e) => e[0]), topCwes.map((e) => e[1]))}</div></div>` : ""}
  </div>`

  body += `<h2 id="filters">三、漏洞详情</h2>`
  body += `<div class="toolbar" role="region" aria-label="筛选与搜索">
    <div class="toolbar__row">
      <div class="toolbar__lbl">严重度</div>
      <div class="chips">
        <button class="chip chip-active" data-filter-sev="all" type="button">全部 <b>${total}</b></button>
        ${SEVERITY_ORDER.map(
          (s) =>
            `<button class="chip ${sevCss(s)}" data-filter-sev="${s}" type="button"><span class="dot"></span>${SEVERITY_LABEL[s]} <b>${sevCounts[s]}</b></button>`,
        ).join("")}
      </div>
    </div>
    <div class="toolbar__row">
      <div class="toolbar__lbl">状态</div>
      <div class="chips">
        <button class="chip chip-active" data-filter-status="all" type="button">全部</button>
        ${STATUS_ORDER.map(
          (s) =>
            `<button class="chip status-${s}" data-filter-status="${s}" type="button">${STATUS_LABEL[s]} <b>${statusCounts[s]}</b></button>`,
        ).join("")}
      </div>
    </div>
    ${
      projects.length > 1
        ? `<div class="toolbar__row">
            <div class="toolbar__lbl">项目</div>
            <div class="chips">
              <button class="chip chip-active" data-filter-project="all" type="button">全部</button>
              ${projects.map((p) => `<button class="chip" data-filter-project="${esc(p)}" type="button">${esc(p)}</button>`).join("")}
            </div>
          </div>`
        : ""
    }
    <div class="toolbar__row">
      <div class="toolbar__lbl">搜索</div>
      <div class="search">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/></svg>
        <input id="searchInput" type="search" placeholder="按标题、文件、CWE、描述搜索…" autocomplete="off" />
        <span class="search__count" id="searchCount"></span>
      </div>
    </div>
  </div>`

  if (groups.length === 0) {
    body += `<div class="empty">未发现漏洞。</div>`
  } else {
    let counter = 1
    for (const g of groups) {
      body += `<h3 id="sev-${g.sev}" class="sev-section sev-${g.sev}"><span class="sev-section__dot"></span>${SEVERITY_LABEL[g.sev]}漏洞 <span class="sev-section__count">${g.items.length} 条</span></h3>`
      body += `<div class="vlist" data-sev-group="${g.sev}">`
      for (const r of g.items) body += renderVulnCard(r, counter++)
      body += `</div>`
    }
  }

  body += `<h2 id="notes">四、备注</h2>`
  body += `<p class="notes">本报告由 HiveHack 自动汇总当前数据库中的漏洞记录生成，仅供安全测试参考。请遵守相关法律法规。</p>`

  const title = `HiveHack 漏洞报告 - ${scope}`
  const subtitle = `${targets} · 共 ${rows.length} 条`

  return TEMPLATE
    .replace(/__TITLE__/g, esc(title))
    .replace(/__SUBTITLE__/g, esc(subtitle))
    .replace(/__TARGET__/g, esc(targets))
    .replace(/__GENAT__/g, esc(generatedAt))
    .replace(/__TOTAL__/g, String(total))
    .replace(/__FIXRATE__/g, String(fixRate))
    .replace(/__BODY__/g, body)
}

const TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN" data-theme="light">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
<title>__TITLE__</title>
<style>
:root{
  --primary:#2563eb;--primary-2:#60a5fa;
  --bg:#f5f7fb;--bg-2:#eef2f7;--surface:#ffffff;--surface-2:#fbfcfe;
  --text:#0f172a;--text-2:#475569;--muted:#94a3b8;
  --border:#e2e8f0;--border-2:#eef2f7;
  --shadow:0 10px 30px -12px rgba(2,6,23,.10),0 6px 12px -6px rgba(2,6,23,.06);
  --code-bg:#0b1220;--code-fg:#e5e7eb;--code-border:rgba(148,163,184,.20);
  --danger:#ef4444;--warning:#f97316;--info:#0ea5e9;--ok:#22c55e;--low:#22c55e;
  --sev-critical:#dc2626;--sev-high:#ef4444;--sev-medium:#f97316;--sev-low:#22c55e;--sev-info:#0ea5e9;
  --status-open:#ef4444;--status-fixed:#22c55e;--status-ignored:#94a3b8;
}
html[data-theme="dark"]{
  --bg:#0b1220;--bg-2:#0f172a;--surface:#0f172a;--surface-2:#111c2e;
  --text:#e2e8f0;--text-2:#cbd5e1;--muted:#64748b;
  --border:#1e293b;--border-2:#172033;
  --shadow:0 10px 30px -12px rgba(0,0,0,.55),0 6px 12px -6px rgba(0,0,0,.4);
  --code-bg:#020617;--code-fg:#e2e8f0;--code-border:rgba(51,65,85,.6);
}
*{box-sizing:border-box}
html{scroll-behavior:smooth}
body{margin:0;background:linear-gradient(180deg,var(--bg) 0%,var(--bg-2) 100%);color:var(--text);font-family:ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,"PingFang SC","Hiragino Sans GB","Microsoft YaHei","Helvetica Neue",Arial,sans-serif;line-height:1.7;padding:24px 18px 60px;min-height:100vh}
.app{max-width:1200px;margin:0 auto}
a{color:var(--primary)}

/* Hero */
.top{background:radial-gradient(1200px 600px at 20% 0%,rgba(37,99,235,.30),transparent 55%),radial-gradient(900px 500px at 90% 10%,rgba(96,165,250,.22),transparent 55%),linear-gradient(135deg,#0b1220 0%,#0f172a 55%,#111827 100%);color:#fff;border-radius:20px;box-shadow:var(--shadow);padding:24px 28px;position:relative;overflow:hidden}
.top__row{display:flex;align-items:center;gap:14px;flex-wrap:wrap}
.brand{display:flex;align-items:center;gap:14px;min-width:0;flex:1}
.logo{width:48px;height:48px;border-radius:14px;background:linear-gradient(135deg,#84cc16 0%,#a3e635 60%,#bef264 100%);display:grid;place-items:center;box-shadow:0 12px 24px rgba(132,204,22,.35),inset 0 0 0 1px rgba(255,255,255,.18);flex-shrink:0}
.logo svg{width:34px;height:34px;color:#0b1220}
.top-title{margin:0;font-size:22px;font-weight:800;letter-spacing:.3px}
.top-sub{margin:4px 0 0;font-size:13px;color:rgba(226,232,240,.86);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:680px}
.top__tools{display:flex;gap:8px;align-items:center}
.tool-btn{display:inline-flex;align-items:center;gap:6px;padding:8px 12px;border-radius:12px;border:1px solid rgba(148,163,184,.28);background:rgba(15,23,42,.4);color:rgba(226,232,240,.92);font-size:12.5px;cursor:pointer;backdrop-filter:blur(6px);transition:transform .12s,background .12s}
.tool-btn:hover{background:rgba(15,23,42,.6);transform:translateY(-1px)}
.tool-btn svg{width:14px;height:14px}
.meta-row{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:10px 16px;margin-top:16px;padding-top:14px;border-top:1px solid rgba(148,163,184,.22)}
.meta{display:flex;align-items:center;gap:10px;color:rgba(226,232,240,.92);font-size:13px;min-width:0}
.meta svg{width:16px;height:16px;opacity:.8;flex-shrink:0}
.meta .val{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}

/* Layout */
.layout{display:grid;grid-template-columns:240px minmax(0,1fr);gap:18px;margin-top:18px;align-items:start}
.side{position:sticky;top:14px}
.panel{background:var(--surface);border:1px solid var(--border);border-radius:16px;box-shadow:var(--shadow);overflow:hidden}
.panel-hd{padding:13px 16px;border-bottom:1px solid var(--border);font-weight:800;color:var(--text);display:flex;align-items:center;justify-content:space-between;gap:10px}
.panel-hd__sub{font-size:12px;color:var(--muted);font-weight:600}

/* TOC */
.toc{padding:8px 8px 12px;max-height:calc(100vh - 160px);overflow-y:auto;overflow-x:hidden;scrollbar-width:none;-ms-overflow-style:none}
.toc::-webkit-scrollbar{width:0;height:0;display:none}
.toc a{display:block;padding:7px 10px;border-radius:10px;color:var(--text-2);text-decoration:none;font-size:12.5px;border:1px solid transparent;line-height:1.4}
.toc a:hover{background:rgba(37,99,235,.06);border-color:rgba(37,99,235,.18);color:var(--primary)}
.toc a.active{background:rgba(37,99,235,.12);border-color:rgba(37,99,235,.30);color:var(--primary);font-weight:700}
html[data-theme="dark"] .toc a:hover{background:rgba(96,165,250,.10);border-color:rgba(96,165,250,.28);color:var(--primary-2)}
html[data-theme="dark"] .toc a.active{background:rgba(96,165,250,.16);border-color:rgba(96,165,250,.40);color:var(--primary-2)}
.toc .lvl-2{padding-left:14px}
.toc .lvl-3{padding-left:24px;font-size:12px}
.toc .lvl-4{padding-left:34px;font-size:11.5px;color:var(--muted)}

/* Paper */
.paper{padding:0}
.content{padding:20px 24px 14px}

/* Headings */
.markdown{color:var(--text)}
.markdown h1,.markdown h2,.markdown h3,.markdown h4{color:var(--text);margin:24px 0 12px;line-height:1.35;font-weight:800}
.markdown h1{font-size:22px;padding-bottom:10px;border-bottom:1px solid var(--border);margin-top:0}
.markdown h2{font-size:18px;position:relative;padding-left:14px;scroll-margin-top:18px}
.markdown h2::before{content:'';position:absolute;left:0;top:4px;bottom:4px;width:4px;border-radius:2px;background:linear-gradient(180deg,var(--primary),var(--primary-2))}
.markdown h3{font-size:15px;scroll-margin-top:18px}
.markdown h4{font-size:14px}
.markdown p{margin:0 0 12px;color:var(--text-2)}
.markdown ul,.markdown ol{margin:0 0 12px;padding-left:22px;color:var(--text-2)}
.markdown li{margin:5px 0}

/* Overview grid */
.overview-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:10px 18px;margin:8px 0 18px;padding:14px 16px;border:1px solid var(--border);border-radius:14px;background:var(--surface-2)}
@media(max-width:780px){.overview-grid{grid-template-columns:repeat(2,minmax(0,1fr))}}
@media(max-width:480px){.overview-grid{grid-template-columns:1fr}}
.ov-cell{min-width:0}
.ov-k{font-size:12px;color:var(--muted);margin-bottom:4px;font-weight:600}
.ov-v{font-size:14px;color:var(--text);font-weight:600;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ov-v b{font-size:18px;margin-right:2px}

/* Stat cards (severity) */
.stat-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:10px;margin:10px 0 16px}
.stat-card{appearance:none;font:inherit;color:inherit;cursor:pointer;text-align:left;padding:14px 14px 12px;border-radius:14px;background:var(--surface);border:1px solid var(--border);box-shadow:var(--shadow);position:relative;overflow:hidden;transition:transform .12s,box-shadow .12s;display:flex;flex-direction:column;gap:6px}
.stat-card::before{content:'';position:absolute;left:0;right:0;top:0;height:3px;background:var(--c)}
.stat-card.sev-critical{--c:var(--sev-critical)}
.stat-card.sev-high{--c:var(--sev-high)}
.stat-card.sev-medium{--c:var(--sev-medium)}
.stat-card.sev-low{--c:var(--sev-low)}
.stat-card.sev-info{--c:var(--sev-info)}
.stat-card:hover{transform:translateY(-2px)}
.stat-card__hd{display:flex;align-items:center;gap:8px;color:var(--text-2);font-size:12.5px;font-weight:700}
.stat-card__hd .dot{width:8px;height:8px;border-radius:999px;background:var(--c)}
.stat-card__lbl{flex:1}
.stat-card__val{font-size:30px;font-weight:800;letter-spacing:-.5px;color:var(--text)}
.stat-card__sub{font-size:11.5px;color:var(--muted)}

/* Charts (inline SVG / CSS, no external deps) */
.charts{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px;margin:8px 0 18px}
.chart-card{background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow);overflow:hidden;display:flex;flex-direction:column}
.chart-card--wide{grid-column:1 / -1}
.chart-card__hd{padding:12px 16px;border-bottom:1px solid var(--border);font-weight:800;color:var(--text);font-size:13.5px;display:flex;justify-content:space-between;align-items:center}
.chart-card__sub{font-size:12px;color:var(--ok);font-weight:700}
.chart{padding:14px 16px;color:var(--text)}
.chart-empty{padding:30px 14px;text-align:center;color:var(--muted);font-size:13px}
.donut{display:flex;align-items:center;gap:18px;flex-wrap:wrap}
.donut__svg{width:200px;height:180px;flex-shrink:0}
.donut__big{font-size:30px;font-weight:800;fill:var(--text)}
.donut__small{font-size:11px;fill:var(--muted);letter-spacing:.05em}
.donut__legend{flex:1;min-width:180px;display:flex;flex-direction:column;gap:7px}
.legend-row{display:flex;align-items:center;gap:8px;font-size:12.5px;color:var(--text-2)}
.legend-dot{width:10px;height:10px;border-radius:3px;flex-shrink:0;box-shadow:0 0 0 2px rgba(15,23,42,.04)}
.legend-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--text)}
.legend-val{color:var(--muted);font-weight:600;flex-shrink:0;font-size:12px}
.legend-val b{color:var(--text);font-weight:800;margin-right:2px}
.bars{display:flex;flex-direction:column;gap:8px}
.bar-row{display:grid;grid-template-columns:200px 1fr 44px;gap:12px;align-items:center;font-size:12.5px}
.bar-label{color:var(--text-2);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px}
.bar-track{height:14px;background:var(--surface-2);border-radius:7px;overflow:hidden;border:1px solid var(--border)}
.bar-fill{height:100%;background:linear-gradient(90deg,var(--primary),var(--primary-2));border-radius:7px;min-width:2px}
.bar-val{font-weight:800;color:var(--text);text-align:right;font-variant-numeric:tabular-nums}

/* Toolbar */
.toolbar{margin:6px 0 14px;padding:12px;border:1px solid var(--border);border-radius:14px;background:var(--surface);display:flex;flex-direction:column;gap:8px;box-shadow:var(--shadow)}
.toolbar__row{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.toolbar__lbl{flex-shrink:0;width:50px;font-size:12px;color:var(--muted);font-weight:700}
.chips{display:flex;flex-wrap:wrap;gap:6px;flex:1;min-width:0}
.chip{appearance:none;display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border-radius:999px;border:1px solid var(--border);background:var(--surface-2);color:var(--text-2);font-size:12px;cursor:pointer;font:inherit;transition:background .12s,border-color .12s,color .12s}
.chip:hover{border-color:var(--primary);color:var(--primary)}
.chip-active{background:rgba(37,99,235,.10);border-color:rgba(37,99,235,.4);color:var(--primary);font-weight:700}
html[data-theme="dark"] .chip-active{background:rgba(96,165,250,.16);border-color:rgba(96,165,250,.45);color:var(--primary-2)}
.chip .dot{width:7px;height:7px;border-radius:999px}
.chip.danger .dot{background:var(--danger)}
.chip.warning .dot{background:var(--warning)}
.chip.low .dot{background:var(--low)}
.chip.info .dot{background:var(--info)}
.chip b{font-weight:800}
.search{flex:1;min-width:260px;display:flex;align-items:center;gap:6px;padding:6px 10px;border:1px solid var(--border);border-radius:10px;background:var(--surface-2);color:var(--text-2)}
.search:focus-within{border-color:var(--primary);box-shadow:0 0 0 3px rgba(37,99,235,.12)}
.search svg{width:14px;height:14px;flex-shrink:0;opacity:.7}
.search input{flex:1;border:none;outline:none;background:transparent;color:var(--text);font:inherit;font-size:13px;padding:2px 0}
.search__count{font-size:12px;color:var(--muted);flex-shrink:0}

/* Severity section heading */
.sev-section{display:flex;align-items:center;gap:10px;margin:18px 0 10px !important;padding:6px 12px;border-radius:10px;background:var(--surface-2);border:1px solid var(--border);font-size:14px !important}
.sev-section__dot{width:9px;height:9px;border-radius:999px}
.sev-section__count{margin-left:auto;font-size:12px;color:var(--muted);font-weight:600}
.sev-section.sev-critical .sev-section__dot{background:var(--sev-critical)}
.sev-section.sev-high .sev-section__dot{background:var(--sev-high)}
.sev-section.sev-medium .sev-section__dot{background:var(--sev-medium)}
.sev-section.sev-low .sev-section__dot{background:var(--sev-low)}
.sev-section.sev-info .sev-section__dot{background:var(--sev-info)}

/* Vuln list */
.vlist{display:flex;flex-direction:column;gap:10px}

/* Vuln card */
.vc{position:relative;background:var(--surface);border:1px solid var(--border);border-radius:14px;box-shadow:var(--shadow);overflow:hidden;transition:transform .12s,box-shadow .12s}
.vc.is-hidden{display:none}
.vc:hover{transform:translateY(-1px)}
.vc__rail{position:absolute;left:0;top:0;bottom:0;width:4px;background:var(--c,var(--muted))}
.vc.danger{--c:var(--danger)}
.vc.warning{--c:var(--warning)}
.vc.low{--c:var(--low)}
.vc.info{--c:var(--info)}
.vc.status-fixed{--c:var(--ok)}
.vc.status-ignored{--c:var(--muted)}
.vc__head{display:flex;align-items:center;gap:10px;padding:12px 14px 12px 18px;flex-wrap:wrap}
.vc__head:hover{background:var(--surface-2)}
.vc__num{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;color:var(--muted);font-weight:700;flex-shrink:0}
.vc__title{margin:0;font-size:15px;font-weight:700;color:var(--text);flex:1;min-width:200px;line-height:1.45}
.vc__tags{display:flex;align-items:center;gap:6px;flex-wrap:wrap}
.vc__actions{display:flex;align-items:center;gap:4px;margin-left:auto}
.iconbtn{appearance:none;border:1px solid var(--border);background:var(--surface-2);color:var(--text-2);height:28px;padding:0 10px;border-radius:8px;display:inline-flex;align-items:center;gap:6px;cursor:pointer;transition:background .12s,color .12s,border-color .12s;font:inherit;font-size:12px;font-weight:600}
.iconbtn:hover{background:rgba(37,99,235,.10);color:var(--primary);border-color:rgba(37,99,235,.4)}
.iconbtn svg{width:14px;height:14px;flex-shrink:0}
.iconbtn.is-ok{background:rgba(34,197,94,.12);border-color:rgba(34,197,94,.4);color:var(--ok)}
.iconbtn__lbl{line-height:1}
.vc__head{cursor:default}
.vc__head:hover{background:transparent}
.vc__meta{display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:8px 16px;padding:10px 18px;border-top:1px solid var(--border-2);background:var(--surface-2)}
.vc__meta-cell{display:flex;align-items:center;gap:8px;min-width:0;font-size:12.5px}
.vc__meta-cell--wide{grid-column:span 2}
.vc__meta-k{color:var(--muted);font-weight:700;flex-shrink:0;min-width:38px}
.vc__meta-v{color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.loc{font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;font-size:12px;background:rgba(15,23,42,.06);padding:2px 8px;border-radius:6px;color:var(--text);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0;border:1px solid var(--border)}
html[data-theme="dark"] .loc{background:rgba(148,163,184,.10)}
.vc__content{padding:14px 18px 18px;border-top:1px solid var(--border-2);display:flex;flex-direction:column;gap:14px}
.vc__section{display:flex;flex-direction:column;gap:6px}
.vc__h{font-size:12.5px;font-weight:800;color:var(--text);display:flex;align-items:center;gap:6px}
.vc__h::before{content:'';width:3px;height:12px;background:var(--primary);border-radius:2px}
.vc__body{font-size:13.5px;color:var(--text-2);line-height:1.75}

/* Badges & pills */
.badge{display:inline-flex;align-items:center;gap:6px;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;background:rgba(15,23,42,.04);border:1px solid var(--border);color:var(--text)}
.badge .dot{width:8px;height:8px;border-radius:999px}
.badge.danger{background:rgba(239,68,68,.10);border-color:rgba(239,68,68,.30);color:var(--danger)}
.badge.danger .dot{background:var(--danger)}
.badge.warning{background:rgba(249,115,22,.10);border-color:rgba(249,115,22,.30);color:var(--warning)}
.badge.warning .dot{background:var(--warning)}
.badge.low{background:rgba(34,197,94,.10);border-color:rgba(34,197,94,.30);color:var(--ok)}
.badge.low .dot{background:var(--low)}
.badge.info{background:rgba(14,165,233,.10);border-color:rgba(14,165,233,.30);color:var(--info)}
.badge.info .dot{background:var(--info)}
.status-pill{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;font-size:12px;font-weight:700;background:var(--surface-2);border:1px solid var(--border);color:var(--text-2)}
.status-pill.status-open{background:rgba(239,68,68,.10);border-color:rgba(239,68,68,.30);color:var(--danger)}
.status-pill.status-fixed{background:rgba(34,197,94,.10);border-color:rgba(34,197,94,.30);color:var(--ok)}
.status-pill.status-ignored{background:rgba(148,163,184,.16);border-color:rgba(148,163,184,.40);color:var(--muted)}
.cwe-pill{display:inline-flex;align-items:center;padding:3px 9px;border-radius:999px;font-size:11.5px;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,monospace;background:rgba(99,102,241,.10);border:1px solid rgba(99,102,241,.30);color:#6366f1;font-weight:700}
.chip.status-open{color:var(--danger)}
.chip.status-fixed{color:var(--ok)}
.chip.status-ignored{color:var(--muted)}

/* Code */
.markdown :not(pre) > code, code:not(pre code){background:rgba(15,23,42,.06);padding:.16em .36em;border-radius:6px;color:var(--text);font-size:.92em;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace}
html[data-theme="dark"] :not(pre) > code{background:rgba(148,163,184,.12)}
/* pre/pre code is always dark-themed regardless of light/dark page theme.
   We force color via !important to defeat the generic .markdown code rule
   above (otherwise PoC / steps render as dark text on dark pre bg in light
   mode and become invisible). */
pre,.markdown pre{background:var(--code-bg);color:var(--code-fg);padding:14px;border-radius:12px;border:1px solid var(--code-border);overflow:auto;margin:0;position:relative}
pre code,.markdown pre code{background:transparent !important;padding:0;color:var(--code-fg) !important;font-size:12.5px;line-height:1.65;display:block;white-space:pre;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,"Liberation Mono","Courier New",monospace}
.copy-btn{position:absolute;top:8px;right:8px;padding:4px 10px;border-radius:8px;font-size:11.5px;border:1px solid rgba(148,163,184,.22);background:rgba(15,23,42,.55);color:rgba(226,232,240,.92);cursor:pointer;transition:transform .12s,background .12s;font-weight:600}
.copy-btn:hover{background:rgba(15,23,42,.78);transform:translateY(-1px)}

/* Empty / notes */
.empty{padding:24px;text-align:center;color:var(--muted);background:var(--surface-2);border:1px dashed var(--border);border-radius:14px}
.notes{font-size:13px;color:var(--text-2)}

/* Foot */
.foot{border-top:1px solid var(--border);padding:14px 18px;color:var(--muted);font-size:12px;background:var(--surface-2);border-radius:0 0 16px 16px;text-align:center}

/* FAB */
.fab{position:fixed;right:18px;bottom:18px;width:42px;height:42px;border-radius:14px;background:var(--surface);border:1px solid var(--border);box-shadow:var(--shadow);display:grid;place-items:center;cursor:pointer;opacity:0;transform:translateY(10px);transition:opacity .16s,transform .16s;color:var(--text)}
.fab.show{opacity:1;transform:translateY(0)}
.fab svg{width:18px;height:18px}

/* Highlight on anchor */
.vc.is-flash{outline:2px solid var(--primary);outline-offset:2px}

@media(max-width:980px){
  .layout{grid-template-columns:1fr}
  .side{position:static}
  .toc{max-height:none}
  .stat-grid{grid-template-columns:repeat(auto-fit,minmax(140px,1fr))}
  .charts{grid-template-columns:1fr}
}
@media(max-width:560px){
  body{padding:14px 10px 60px}
  .top{padding:18px 18px;border-radius:16px}
  .content{padding:14px}
  .vc__head{padding:10px 12px 10px 16px}
  .vc__meta{padding:8px 14px}
  .vc__content{padding:12px 14px 14px}
  .donut{flex-direction:column;align-items:flex-start}
  .donut__svg{width:100%;max-width:200px;align-self:center}
  .bar-row{grid-template-columns:120px 1fr 36px;gap:8px}
}
@media print{
  body{padding:0;background:#fff;color:#0f172a}
  .top{border-radius:0;box-shadow:none;color:#0f172a;background:#fff;border-bottom:2px solid #1f2937}
  .top-title,.top-sub,.meta,.tool-btn{color:#0f172a !important}
  .panel{box-shadow:none}
  .side,.fab,.copy-btn,.toolbar,.top__tools,.iconbtn{display:none !important}
  .layout{grid-template-columns:1fr}
  .vc{break-inside:avoid;box-shadow:none;border-color:#cbd5e1}
  .charts{break-inside:avoid}
}
</style>
</head>
<body>
<div class="app">
<section class="top">
<div class="top__row">
  <div class="brand">
    <div class="logo"><svg viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" aria-label="HiveHack"><path d="M 57.11 46.50 L 32.00 61.00 L 6.89 46.50 L 6.89 17.50 L 32.00 3.00 L 57.11 17.50 Z M 51.92 43.50 L 32.00 55.00 L 12.08 43.50 L 12.08 20.50 L 32.00 9.00 L 51.92 20.50 Z" fill="currentColor" fill-rule="evenodd"/><path d="M 36.80 15.40 L 24.80 31.80 L 30.40 31.80 L 26.40 45.80 L 39.60 29.00 L 33.60 29.00 Z" fill="currentColor"/></svg></div>
    <div style="min-width:0;flex:1"><h1 class="top-title">HiveHack 漏洞报告</h1><p class="top-sub">__SUBTITLE__</p></div>
  </div>
  <div class="top__tools">
    <button class="tool-btn" id="btnTheme" type="button" aria-label="切换主题">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79z"/></svg>
      <span>主题</span>
    </button>
    <button class="tool-btn" id="btnPrint" type="button" aria-label="打印">
      <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 9V2h12v7"/><path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"/><rect x="6" y="14" width="12" height="8"/></svg>
      <span>打印</span>
    </button>
  </div>
</div>
<div class="meta-row">
  <div class="meta"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15.3 15.3 0 0 1 0 20M12 2a15.3 15.3 0 0 0 0 20"/></svg><span class="val">目标：__TARGET__</span></div>
  <div class="meta"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 6v6l4 2"/></svg><span class="val">生成时间：__GENAT__</span></div>
  <div class="meta"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3h7v7H3zM14 3h7v7h-7zM14 14h7v7h-7zM3 14h7v7H3z"/></svg><span class="val">总数：__TOTAL__ 条 · 修复率 __FIXRATE__%</span></div>
</div>
</section>
<section class="layout">
<aside class="side">
<div class="panel">
<div class="panel-hd"><span>目录</span><span class="panel-hd__sub">自动生成</span></div>
<nav class="toc" id="toc"></nav>
</div>
</aside>
<main class="panel paper">
<div class="content">
<article id="report" class="markdown">__BODY__</article>
</div>
<div class="foot">由 HiveHack 自动生成 · 本报告仅供安全测试参考，请遵守相关法律法规</div>
</main>
</section>
</div>
<button class="fab" id="toTop" aria-label="返回顶部"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5"/><path d="M5 12l7-7 7 7"/></svg></button>
<script>
(function(){
var report=document.getElementById('report');
var toc=document.getElementById('toc');
var toTop=document.getElementById('toTop');
var html=document.documentElement;

// ---- Theme toggle ----
function applyTheme(t){html.setAttribute('data-theme',t);try{localStorage.setItem('hh-report-theme',t)}catch(e){}}
function initTheme(){
  var saved;try{saved=localStorage.getItem('hh-report-theme')}catch(e){}
  var prefersDark=window.matchMedia&&window.matchMedia('(prefers-color-scheme: dark)').matches;
  applyTheme(saved||(prefersDark?'dark':'light'));
  var b=document.getElementById('btnTheme');if(b)b.addEventListener('click',function(){applyTheme(html.getAttribute('data-theme')==='dark'?'light':'dark')});
  var p=document.getElementById('btnPrint');if(p)p.addEventListener('click',function(){window.print()});
}

// ---- TOC ----
function slugify(t){return String(t||'').trim().toLowerCase().replace(/\\s+/g,'-').replace(/[^\\w\\u4e00-\\u9fa5-]+/g,'').replace(/-+/g,'-').replace(/^-|-$/g,'')||'section-'+Math.random().toString(16).slice(2)}
function buildTOC(){
  if(!report||!toc)return;
  var hs=report.querySelectorAll('h1,h2,h3,h4');
  if(!hs||!hs.length){toc.innerHTML='<div style="padding:10px 12px;color:#94a3b8;font-size:13px;">未检测到标题</div>';return}
  var used={},items=[];
  hs.forEach(function(h){
    var lv=Number(h.tagName.replace('H',''));
    var t=(h.textContent||'').trim();if(!t)return;
    var id=h.getAttribute('id')||slugify(t);
    if(used[id]){id=id+'-'+used[id];used[id]=used[id]+1}else{used[id]=1}
    h.setAttribute('id',id);
    items.push({id:id,title:t,level:lv})
  });
  toc.innerHTML=items.map(function(it){var c=it.level===1?'':'lvl-'+it.level;return '<a class="'+c+'" href="#'+it.id+'">'+it.title+'</a>'}).join('');
  var links=toc.querySelectorAll('a'),map={};
  links.forEach(function(a){var h=a.getAttribute('href')||'';map[h.slice(1)]=a});
  var ob=new IntersectionObserver(function(es){es.forEach(function(e){var l=map[e.target.getAttribute('id')];if(!l)return;if(e.isIntersecting){Object.values(map).forEach(function(x){x.classList.remove('active')});l.classList.add('active')}})},{rootMargin:'-20% 0px -70% 0px',threshold:.01});
  hs.forEach(function(h){ob.observe(h)})
}

// ---- Code blocks ----
function enhanceCode(){
  if(!report)return;
  report.querySelectorAll('pre').forEach(function(pre){
    if(pre.querySelector('.copy-btn'))return;
    var btn=document.createElement('button');btn.className='copy-btn';btn.type='button';btn.textContent='复制';
    btn.addEventListener('click',async function(ev){
      ev.stopPropagation();
      try{
        var c=pre.querySelector('code');var text=c?c.innerText:pre.innerText;var ok=false;
        try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);ok=true}}catch(e){ok=false}
        if(!ok){var ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.top='-9999px';document.body.appendChild(ta);ta.select();try{ok=document.execCommand('copy')}catch(e){}document.body.removeChild(ta)}
        btn.textContent=ok?'已复制':'失败';setTimeout(function(){btn.textContent='复制'},1200)
      }catch(e){btn.textContent='失败';setTimeout(function(){btn.textContent='复制'},1200)}
    });
    pre.appendChild(btn);
  })
}

// ---- Back to top ----
function bindTop(){
  if(!toTop)return;
  function u(){if(window.scrollY>300){toTop.classList.add('show')}else{toTop.classList.remove('show')}}
  window.addEventListener('scroll',u,{passive:true});u();
  toTop.addEventListener('click',function(){window.scrollTo({top:0,behavior:'smooth'})})
}

// ---- Filters & search ----
var state={sev:'all',status:'all',project:'all',q:''};
function applyFilters(){
  var cards=document.querySelectorAll('.vc');var visible=0;
  var q=state.q.trim().toLowerCase();
  cards.forEach(function(c){
    var ok=true;
    if(state.sev!=='all'&&c.getAttribute('data-sev')!==state.sev)ok=false;
    if(ok&&state.status!=='all'&&c.getAttribute('data-status')!==state.status)ok=false;
    if(ok&&state.project!=='all'&&c.getAttribute('data-project')!==state.project)ok=false;
    if(ok&&q){var t=(c.innerText||'').toLowerCase();if(t.indexOf(q)<0)ok=false}
    c.classList.toggle('is-hidden',!ok);if(ok)visible++;
  });
  // Hide severity section if all its children are hidden.
  document.querySelectorAll('.vlist').forEach(function(group){
    var any=Array.from(group.querySelectorAll('.vc')).some(function(c){return !c.classList.contains('is-hidden')});
    group.style.display=any?'':'none';
    var hd=group.previousElementSibling;
    if(hd&&hd.classList.contains('sev-section'))hd.style.display=any?'':'none';
  });
  var s=document.getElementById('searchCount');if(s)s.textContent=visible+' / '+cards.length;
}
function bindFilters(){
  document.querySelectorAll('[data-filter-sev]').forEach(function(b){b.addEventListener('click',function(){
    state.sev=b.getAttribute('data-filter-sev')||'all';
    document.querySelectorAll('[data-filter-sev]').forEach(function(x){x.classList.toggle('chip-active',x===b)});
    applyFilters();
  })});
  document.querySelectorAll('[data-filter-status]').forEach(function(b){b.addEventListener('click',function(){
    state.status=b.getAttribute('data-filter-status')||'all';
    document.querySelectorAll('[data-filter-status]').forEach(function(x){x.classList.toggle('chip-active',x===b)});
    applyFilters();
  })});
  document.querySelectorAll('[data-filter-project]').forEach(function(b){b.addEventListener('click',function(){
    state.project=b.getAttribute('data-filter-project')||'all';
    document.querySelectorAll('[data-filter-project]').forEach(function(x){x.classList.toggle('chip-active',x===b)});
    applyFilters();
  })});
  // Stat cards (severity quick-filter).
  document.querySelectorAll('[data-sev-filter]').forEach(function(b){b.addEventListener('click',function(){
    var s=b.getAttribute('data-sev-filter');state.sev=s;
    document.querySelectorAll('[data-filter-sev]').forEach(function(x){x.classList.toggle('chip-active',x.getAttribute('data-filter-sev')===s)});
    applyFilters();
    var f=document.getElementById('filters');if(f)f.scrollIntoView({behavior:'smooth',block:'start'});
  })});
  var inp=document.getElementById('searchInput');if(inp){inp.addEventListener('input',function(){state.q=inp.value;applyFilters()})}
  applyFilters();
}

// ---- Vuln card interactions (one-click Markdown copy) ----
async function clipWrite(text){
  try{if(navigator.clipboard&&window.isSecureContext){await navigator.clipboard.writeText(text);return true}}catch(_){}
  var ta=document.createElement('textarea');ta.value=text;ta.setAttribute('readonly','');ta.style.position='fixed';ta.style.top='-9999px';document.body.appendChild(ta);ta.select();var ok=false;try{ok=document.execCommand('copy')}catch(_){}document.body.removeChild(ta);return ok;
}
function bindCards(){
  document.querySelectorAll('.copy-md').forEach(function(b){
    var lbl=b.querySelector('.iconbtn__lbl');var orig=lbl?lbl.textContent:'';
    b.addEventListener('click',async function(e){
      e.stopPropagation();
      var raw=b.getAttribute('data-md')||'';
      var md='';try{md=decodeURIComponent(raw)}catch(_){md=raw}
      var ok=await clipWrite(md);
      b.classList.toggle('is-ok',ok);
      if(lbl)lbl.textContent=ok?'已复制':'失败';
      setTimeout(function(){if(lbl)lbl.textContent=orig||'复制';b.classList.remove('is-ok')},1400);
    });
  });
}

function flashAnchor(){
  var h=location.hash;if(!h)return;
  var el=document.querySelector(h);if(!el||!el.classList||!el.classList.contains('vc'))return;
  el.classList.add('is-flash');setTimeout(function(){el.classList.remove('is-flash')},1400);
}

initTheme();buildTOC();enhanceCode();bindTop();bindFilters();bindCards();
window.addEventListener('hashchange',flashAnchor);setTimeout(flashAnchor,200);
})();
</script>
</body>
</html>`
