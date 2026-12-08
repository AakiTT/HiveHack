#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from pathlib import Path

from portable_path import resolve_portable_path

try:
    from coverage_tracker import derive_coverage_summary
except Exception:  # pragma: no cover - fallback for standalone use
    derive_coverage_summary = None


SEVERITY_ORDER = ["critical", "high", "medium", "low", "info", "unknown"]
ANOMALY_SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}


def load_jsonl(path: Path) -> list[dict]:
    rows: list[dict] = []
    for lineno, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        line = line.strip()
        if not line:
            continue
        try:
            rows.append(json.loads(line))
        except json.JSONDecodeError as exc:
            raise SystemExit(f"invalid JSON line in {path} at line {lineno}: {exc.msg}") from exc
    return rows


def load_manifest(path: Path | None) -> dict:
    if not path:
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"invalid JSON in {path}: {exc.msg}") from exc


def load_optional_json(path: Path | None) -> dict:
    if not path or not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"invalid JSON in {path}: {exc.msg}") from exc


def load_last_jsonl_item(path: Path | None) -> dict:
    if not path or not path.exists():
        return {}
    rows = load_jsonl(path)
    return rows[-1] if rows else {}


def severity_key(value: str) -> int:
    value = (value or "unknown").lower()
    try:
        return SEVERITY_ORDER.index(value)
    except ValueError:
        return len(SEVERITY_ORDER)


def normalize_severity(value: str | None) -> str:
    lowered = (value or "unknown").lower()
    return lowered if lowered in SEVERITY_ORDER else "unknown"


def normalize_confidence(value: str | None) -> str:
    lowered = (value or "unknown").lower()
    if lowered in {"high", "medium", "low"}:
        return lowered
    return "unknown"


def resolve_optional_path(cli_value: str, manifest: dict, manifest_key: str, manifest_path: Path | None = None) -> Path | None:
    candidate = cli_value.strip() if cli_value else ""
    if candidate:
        return resolve_portable_path(candidate)
    manifest_value = manifest.get("files", {}).get(manifest_key, "")
    if manifest_value:
        base = manifest_path.parent if manifest_path else None
        return resolve_portable_path(manifest_value, base=base)
    return None


def summarize_findings(rows: list[dict]) -> dict:
    severities = Counter(normalize_severity(row.get("severity")) for row in rows)
    phases = Counter((row.get("phase") or "unknown") for row in rows)
    tools = Counter((row.get("tool") or "unknown") for row in rows)
    targets = sorted({row.get("target") for row in rows if row.get("target")})
    evidence_paths = sorted({row.get("raw_artifact_path") for row in rows if row.get("raw_artifact_path")})
    return {
        "severities": severities,
        "phases": phases,
        "tools": tools,
        "targets": targets,
        "evidence_paths": evidence_paths,
    }


def pick_top_rows(rows: list[dict], limit: int) -> list[dict]:
    ordered = sorted(
        rows,
        key=lambda row: (
            severity_key(normalize_severity(row.get("severity"))),
            {"high": 0, "medium": 1, "low": 2}.get(normalize_confidence(row.get("confidence")), 3),
            row.get("id") or "",
        ),
    )
    return ordered[:limit]


def format_counter(counter: Counter) -> str:
    parts = []
    for key in sorted(counter):
        parts.append(f"- `{key}`: {counter[key]}")
    return "\n".join(parts) if parts else "- none"


def format_branch_summary(branch_state: dict) -> str:
    if not branch_state:
        return "- branch state unavailable"

    top = branch_state.get("top_branches") or []
    lines = [f"- reframe_required: `{branch_state.get('reframe_required', False)}`"]
    if not top:
        lines.append("- active branches: none")
        return "\n".join(lines)

    lines.append("- active branches:")
    for branch in top:
        lines.append(
            f"  - `{branch.get('name', '')}` | `{branch.get('shape', '')}` | score `{branch.get('score', '')}` | {branch.get('reason', '')}"
        )
    return "\n".join(lines)


def format_guard_overview(summary_state: dict, assumption_check: dict, closure_check: dict) -> str:
    guard = (summary_state or {}).get("guard_overview") or {}
    lines = [
        f"- latest assumption risk: `{assumption_check.get('anchor_risk', guard.get('anchor_risk', 'unknown'))}`",
        f"- latest closure risk: `{closure_check.get('closure_risk', guard.get('closure_risk', 'unknown'))}`",
        f"- continue verdict: `{guard.get('continue_verdict', 'unknown')}`",
        f"- report verdict: `{guard.get('report_verdict', 'unknown')}`",
        f"- closure summary: {closure_check.get('summary', '（手工补）')}",
    ]
    if guard:
        lines.extend(
            [
                f"- structured reframe_required: `{guard.get('reframe_required', False)}`",
                f"- structured top branches tracked: `{guard.get('top_branches_total', 0)}`",
            ]
        )
    return "\n".join(lines)


def summarize_api_inventory(state: dict) -> dict:
    entries = state.get("entries") or []
    by_kind = Counter((entry.get("kind") or "unknown") for entry in entries)
    by_source = Counter((entry.get("source") or "unknown") for entry in entries)
    by_method = Counter((entry.get("method") or "n/a") for entry in entries)
    with_auth_hints = [entry for entry in entries if entry.get("auth_hint")]
    preview = sorted(
        entries,
        key=lambda item: (
            item.get("kind") or "",
            item.get("source") or "",
            item.get("method") or "",
            item.get("url") or "",
        ),
    )[:5]
    return {
        "entries_total": len(entries),
        "by_kind": by_kind,
        "by_source": by_source,
        "by_method": by_method,
        "auth_hints_total": len(with_auth_hints),
        "preview": preview,
    }


def format_api_inventory_summary(state: dict) -> str:
    if not state:
        return "\n".join(["### API / Surface Inventory", "- unavailable"])
    summary = summarize_api_inventory(state)
    lines = [
        "### API / Surface Inventory",
        f"- total entries: `{summary['entries_total']}`",
        f"- entries with auth hints: `{summary['auth_hints_total']}`",
        "- by kind:",
    ]
    if summary["by_kind"]:
        lines.extend(f"  - `{kind}`: {count}" for kind, count in sorted(summary["by_kind"].items()))
    else:
        lines.append("  - none")
    lines.append("- by source:")
    if summary["by_source"]:
        lines.extend(f"  - `{source}`: {count}" for source, count in sorted(summary["by_source"].items()))
    else:
        lines.append("  - none")
    if summary["preview"]:
        lines.append("- sample entries:")
        for entry in summary["preview"]:
            method = entry.get("method") or "n/a"
            lines.append(
                f"  - `{entry.get('kind', 'unknown')}` | `{method}` | `{entry.get('url', '')}` | source `{entry.get('source', '')}`"
            )
    return "\n".join(lines)


def summarize_permission_matrix(state: dict) -> dict:
    endpoints = state.get("endpoints") or []
    roles = sorted(state.get("roles") or [])
    anomalies: list[dict] = []
    for endpoint in endpoints:
        for anomaly in endpoint.get("anomalies") or []:
            anomalies.append(
                {
                    "endpoint_key": endpoint.get("key", ""),
                    "url": endpoint.get("url", ""),
                    "type": anomaly.get("type", ""),
                    "severity": anomaly.get("severity", "info"),
                    "reason": anomaly.get("reason", ""),
                    "roles": anomaly.get("roles", []),
                }
            )
    anomalies.sort(
        key=lambda item: (
            ANOMALY_SEVERITY_ORDER.get(item["severity"], 99),
            item["endpoint_key"],
            item["type"],
        )
    )
    suspicious_endpoints = sorted({item["endpoint_key"] for item in anomalies if item["endpoint_key"]})
    return {
        "roles_total": len(roles),
        "roles": roles,
        "endpoints_total": len(endpoints),
        "anomalies_total": len(anomalies),
        "suspicious_endpoints_total": len(suspicious_endpoints),
        "top_anomalies": anomalies[:5],
    }


def format_permission_matrix_summary(state: dict) -> str:
    if not state:
        return "\n".join(["### Permission Matrix Signals", "- unavailable"])
    summary = summarize_permission_matrix(state)
    lines = [
        "### Permission Matrix Signals",
        f"- roles tracked: `{summary['roles_total']}`",
        f"- endpoints tracked: `{summary['endpoints_total']}`",
        f"- suspicious endpoints: `{summary['suspicious_endpoints_total']}`",
        f"- total anomalies: `{summary['anomalies_total']}`",
    ]
    if summary["roles"]:
        lines.append("- roles:")
        lines.extend(f"  - `{role}`" for role in summary["roles"])
    if summary["top_anomalies"]:
        lines.append("- top anomalies:")
        for anomaly in summary["top_anomalies"]:
            roles = ", ".join(f"`{role}`" for role in anomaly["roles"]) or "`n/a`"
            lines.append(
                f"  - `{anomaly['severity']}` | `{anomaly['type']}` | `{anomaly['endpoint_key']}` | roles {roles} | {anomaly['reason']}"
            )
    return "\n".join(lines)


def resolve_coverage_state(coverage_state: dict, pages_state: dict) -> dict:
    if coverage_state.get("page_coverage"):
        pages_total = coverage_state["page_coverage"].get("pages_total", 0)
        functions_total = coverage_state["page_coverage"].get("functions_total", 0)
        if pages_total or functions_total or not pages_state:
            return coverage_state
    if derive_coverage_summary and pages_state:
        return derive_coverage_summary(pages_state)
    return coverage_state


def format_coverage_summary(coverage_state: dict) -> str:
    if not coverage_state:
        return "\n".join(["### Coverage Snapshot", "- unavailable"])
    page_coverage = coverage_state.get("page_coverage") or {}
    lines = [
        "### Coverage Snapshot",
        f"- pages visited: `{page_coverage.get('pages_visited', 0)}` / `{page_coverage.get('pages_total', 0)}`",
        f"- page blockers: `{page_coverage.get('pages_blocked', 0)}` | pending pages: `{page_coverage.get('pages_pending', 0)}`",
        f"- functions triggered: `{page_coverage.get('functions_triggered', 0)}` / `{page_coverage.get('functions_total', 0)}`",
        f"- function blockers: `{page_coverage.get('functions_blocked', 0)}` | pending functions: `{page_coverage.get('functions_pending', 0)}`",
    ]
    module_summary = coverage_state.get("module_summary") or []
    if module_summary:
        lines.append("- modules:")
        for module in module_summary[:5]:
            lines.append(
                f"  - `{module.get('module_hint', 'unassigned')}` | pages `{module.get('pages', 0)}` | functions `{module.get('functions', 0)}` | triggered `{module.get('functions_triggered', 0)}`"
            )
    pending_items = (page_coverage.get("pending_pages") or [])[:3] + (page_coverage.get("pending_functions") or [])[:3]
    if pending_items:
        lines.append("- outstanding coverage items:")
        for item in pending_items:
            label = item.get("name") or item.get("url") or item.get("func_id") or item.get("page_id") or "unknown"
            lines.append(f"  - `{item.get('status', 'NEEDS')}` | {label} | {item.get('reason', '')}")
    return "\n".join(lines)


def summarize_session_pool_state(state: dict) -> dict:
    accounts = state.get("accounts") or []
    role_pairs = state.get("role_pairs") or []
    statuses = Counter((account.get("status") or "unknown") for account in accounts)
    role_levels = Counter((account.get("role_level") or "unknown") for account in accounts)
    active_roles = sorted({account.get("role") for account in accounts if account.get("status") == "active" and account.get("role")})
    pair_statuses = Counter((pair.get("status") or "unknown") for pair in role_pairs)
    preview_accounts = [
        {
            "role": account.get("role", ""),
            "username": account.get("username", ""),
            "role_level": account.get("role_level", ""),
            "status": account.get("status", ""),
        }
        for account in sorted(accounts, key=lambda item: (item.get("role", ""), item.get("username", "")))[:5]
    ]
    pending_pairs = [
        pair
        for pair in sorted(role_pairs, key=lambda item: (item.get("status", ""), item.get("attacker", ""), item.get("victim", ""), item.get("use_case", "")))
        if str(pair.get("status", "needs")).lower() != "tested"
    ][:5]
    return {
        "accounts_total": len(accounts),
        "active_accounts": statuses.get("active", 0),
        "roles_total": len(sorted({account.get("role") for account in accounts if account.get("role")})),
        "active_roles": active_roles,
        "role_levels": dict(sorted(role_levels.items())),
        "statuses": dict(sorted(statuses.items())),
        "role_pairs_total": len(role_pairs),
        "pair_statuses": dict(sorted(pair_statuses.items())),
        "cross_account_ready": statuses.get("active", 0) >= 2,
        "cross_role_ready": len(active_roles) >= 2 and any(str(pair.get("status", "")).lower() == "tested" for pair in role_pairs),
        "preview_accounts": preview_accounts,
        "pending_pairs": pending_pairs,
    }


def format_session_pool_summary(state: dict, summary_state: dict) -> str:
    overview = (summary_state or {}).get("session_overview") or {}
    if not state and not overview:
        return "\n".join(["### Session Pool Snapshot", "- unavailable"])

    derived = summarize_session_pool_state(state) if state else {}
    summary = {**overview, **derived}
    lines = [
        "### Session Pool Snapshot",
        f"- accounts tracked: `{summary.get('accounts_total', 0)}`",
        f"- active accounts: `{summary.get('active_accounts', 0)}`",
        f"- roles tracked: `{summary.get('roles_total', 0)}`",
        f"- cross-account ready: `{summary.get('cross_account_ready', False)}`",
        f"- cross-role ready: `{summary.get('cross_role_ready', False)}`",
        f"- role pairs tracked: `{summary.get('role_pairs_total', 0)}`",
    ]
    active_roles = summary.get("active_roles") or []
    if active_roles:
        lines.append("- active roles:")
        lines.extend(f"  - `{role}`" for role in active_roles)

    role_levels = summary.get("role_levels") or {}
    if role_levels:
        lines.append("- role levels:")
        lines.extend(f"  - `{name}`: {count}" for name, count in sorted(role_levels.items()))

    statuses = summary.get("statuses") or {}
    if statuses:
        lines.append("- account statuses:")
        lines.extend(f"  - `{name}`: {count}" for name, count in sorted(statuses.items()))

    pair_statuses = summary.get("pair_statuses") or {}
    if pair_statuses:
        lines.append("- pair statuses:")
        lines.extend(f"  - `{name}`: {count}" for name, count in sorted(pair_statuses.items()))

    preview_accounts = derived.get("preview_accounts") or []
    if preview_accounts:
        lines.append("- preview accounts:")
        for account in preview_accounts:
            lines.append(
                f"  - `{account.get('role', '')}` | `{account.get('username', '')}` | `{account.get('role_level', '')}` | `{account.get('status', '')}`"
            )

    pending_pairs = derived.get("pending_pairs") or []
    if pending_pairs:
        lines.append("- role pairs still needing work:")
        for pair in pending_pairs:
            note = " ".join(str(item) for item in (pair.get("notes") or []))
            lines.append(
                f"  - `{pair.get('status', 'needs')}` | `{pair.get('attacker', '')}` -> `{pair.get('victim', '')}` | `{pair.get('use_case', '')}` | {note}"
            )
    return "\n".join(lines)


def summarize_structured_summary(state: dict) -> dict:
    if not state:
        return {
            "confirmed_total": 0,
            "suspicious_total": 0,
            "top_risks_total": 0,
            "blindspots_total": 0,
            "top_risks": [],
        }
    return {
        "confirmed_total": len(state.get("confirmed_vulns") or []),
        "suspicious_total": len(state.get("suspicious_signals") or []),
        "top_risks_total": len(state.get("top_risks") or []),
        "blindspots_total": len(state.get("blindspots") or []),
        "top_risks": state.get("top_risks") or [],
    }


def format_structured_summary(state: dict) -> str:
    summary = summarize_structured_summary(state)
    lines = [
        "### Structured Risk Board",
        f"- confirmed vulns: `{summary['confirmed_total']}`",
        f"- suspicious signals: `{summary['suspicious_total']}`",
        f"- top risks tracked: `{summary['top_risks_total']}`",
        f"- blindspots tracked: `{summary['blindspots_total']}`",
    ]
    if summary["top_risks"]:
        lines.append("- top risks:")
        for risk in summary["top_risks"][:5]:
            if isinstance(risk, dict):
                lines.append(
                    f"  - `{risk.get('severity', 'unknown')}` | {risk.get('title', risk.get('name', 'unnamed risk'))} | {risk.get('reason', '')}"
                )
            else:
                lines.append(f"  - {risk}")
    return "\n".join(lines)


def section_for_finding(row: dict) -> str:
    evidence = row.get("evidence") or {}
    evidence_json = json.dumps(evidence, ensure_ascii=False, indent=2)
    next_steps = row.get("next_steps") or []
    next_steps_md = "\n".join(f"- {item}" for item in next_steps) if next_steps else "- "
    severity = normalize_severity(row.get("severity"))
    confidence = normalize_confidence(row.get("confidence"))
    return "\n".join(
        [
            f"## {row.get('id', 'finding-unknown')} ? {row.get('signal', '(no signal)')}",
            "",
            f"- target: `{row.get('target', '')}`",
            f"- phase: `{row.get('phase', '')}`",
            f"- tool: `{row.get('tool', '')}`",
            f"- severity: `{severity}`",
            f"- confidence: `{confidence}`",
            f"- raw_artifact_path: `{row.get('raw_artifact_path', '')}`",
            "",
            "### Initial Observation",
            f"- signal: {row.get('signal', '')}",
            "- status: `lead` / `pending-validation` / `confirmed`（手工补）",
            "",
            "### Evidence Snapshot",
            "```json",
            evidence_json,
            "```",
            "",
            "### Reproduction Checklist",
            "- [ ] baseline 已建立",
            "- [ ] 差分组已记录",
            "- [ ] HTTP 包或命令输出已保存",
            "- [ ] 截图或屏幕录制已保存",
            "- [ ] scope 仍然有效",
            "",
            "### Draft Reproduction Steps",
            "1. ",
            "2. ",
            "3. ",
            "",
            "### Business Impact",
            "- ",
            "",
            "### Suggested Next Steps",
            next_steps_md,
            "",
            "### Remediation Draft",
            "- immediate:",
            "- short-term:",
            "- long-term:",
            "",
        ]
    )


def build_markdown(
    rows: list[dict],
    manifest: dict,
    branch_state: dict,
    assumption_check: dict,
    closure_check: dict,
    api_inventory_state: dict,
    permission_matrix_state: dict,
    coverage_state: dict,
    session_pool_state: dict,
    summary_state: dict,
    title: str,
    target_hint: str,
    findings_source: str,
) -> str:
    summary = summarize_findings(rows)
    top_rows = pick_top_rows(rows, limit=min(5, len(rows)))
    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in sorted(rows, key=lambda item: (severity_key(normalize_severity(item.get("severity"))), item.get("id", ""))):
        grouped[normalize_severity(row.get("severity"))].append(row)

    top_targets = ", ".join(f"`{t}`" for t in (summary["targets"] or ([target_hint] if target_hint else [])))
    top_findings_md = "\n".join(
        f"- `{row.get('id', '')}` | `{normalize_severity(row.get('severity'))}` | {row.get('signal', '')}"
        for row in top_rows
    ) or "- none"
    evidence_paths_md = "\n".join(f"- `{path}`" for path in summary["evidence_paths"]) or "- none"

    lines = [
        f"# {title}",
        "",
        f"- generated_from: `{manifest.get('files', {}).get('findings_jsonl', '') or findings_source}`",
        f"- run_id: `{manifest.get('run_id', '')}`",
        f"- target_scope: {top_targets or '- '}",
        "",
        "## Executive Summary",
        f"- total findings: `{len(rows)}`",
        f"- severity distribution: critical `{summary['severities'].get('critical', 0)}`, high `{summary['severities'].get('high', 0)}`, medium `{summary['severities'].get('medium', 0)}`, low `{summary['severities'].get('low', 0)}`, info `{summary['severities'].get('info', 0)}`",
        "- final risk posture: （手工补）",
        "- top issues to validate first:",
        top_findings_md,
        "",
        "## Scope & Run Context",
        f"- created_at: `{manifest.get('created_at', '')}`",
        f"- status: `{manifest.get('status', '')}`",
        "- authorization note: （手工补）",
        "- constraints / downtime windows: （手工补）",
        "",
        "## Branch Summary",
        format_branch_summary(branch_state),
        "",
        "## Guard Summary",
        format_guard_overview(summary_state, assumption_check, closure_check),
        "",
        "## Asset Layer Summary",
        format_api_inventory_summary(api_inventory_state),
        "",
        format_permission_matrix_summary(permission_matrix_state),
        "",
        format_coverage_summary(coverage_state),
        "",
        format_session_pool_summary(session_pool_state, summary_state),
        "",
        format_structured_summary(summary_state),
        "",
        "## Findings Overview",
        "### By Severity",
        format_counter(summary["severities"]),
        "",
        "### By Phase",
        format_counter(summary["phases"]),
        "",
        "### By Tool",
        format_counter(summary["tools"]),
        "",
        "## Evidence Index",
        evidence_paths_md,
        "",
        "## Attack Path Draft",
        "- initial entry:",
        "- pivot:",
        "- deepest impact:",
        "",
    ]

    for severity in SEVERITY_ORDER:
        bucket = grouped.get(severity, [])
        if not bucket:
            continue
        lines.extend([f"# Findings ? {severity.upper()}", ""])
        for row in bucket:
            lines.extend([section_for_finding(row)])

    lines.extend(
        [
            "## Remediation Matrix",
            "",
            "| finding | severity | confidence | owner | immediate action | root cause fix |",
            "|---------|----------|------------|-------|------------------|----------------|",
        ]
    )
    for row in rows:
        lines.append(
            f"| {row.get('id', '')} | {normalize_severity(row.get('severity'))} | {normalize_confidence(row.get('confidence'))} |  |  |  |"
        )

    lines.extend(
        [
            "",
            "## Cleanup Confirmation",
            "- [ ] 测试账号已清理",
            "- [ ] 上传文件已删除",
            "- [ ] 临时会话/令牌/隧道已关闭",
            "- [ ] 无持久化修改残留",
            "",
        ]
    )
    return "\n".join(lines)


MOJIBAKE_MARKERS = ('锛', '銆', '宸', '鍏', '鍙', '褰', '缁', '鏃', '闄', '闂', '璇', '绾', '€', '\ufffd')


def looks_garbled(value: object) -> bool:
    text = str(value or '').strip()
    return bool(text) and any(marker in text for marker in MOJIBAKE_MARKERS)


def clean_text(value: object, fallback: str = '') -> str:
    text = str(value or '').strip()
    if not text:
        return fallback
    if looks_garbled(text):
        return fallback or 'text unavailable (upstream encoding issue)'
    return text


def sanitize_structure(value: object) -> object:
    if isinstance(value, dict):
        return {str(key): sanitize_structure(item) for key, item in value.items()}
    if isinstance(value, list):
        return [sanitize_structure(item) for item in value]
    if isinstance(value, str):
        return clean_text(value, 'text unavailable (upstream encoding issue)')
    return value


def derive_final_risk_posture(summary_state: dict, rows: list[dict]) -> str:
    confirmed = summary_state.get('confirmed_vulns') or []
    if confirmed:
        severities = [normalize_severity(item.get('severity')) for item in confirmed]
        highest = sorted(severities, key=severity_key)[0] if severities else 'unknown'
        return 'confirmed {} finding(s); highest severity `{}`'.format(len(confirmed), highest)
    if rows:
        return 'no confirmed findings; recorded signals still need analyst validation'
    return 'no findings recorded'


def format_branch_summary(branch_state: dict) -> str:
    if not branch_state:
        return '- branch state unavailable'

    top = branch_state.get('top_branches') or []
    lines = ['- reframe_required: `{}`'.format(branch_state.get('reframe_required', False))]
    if not top:
        lines.append('- active branches: none')
        return '\n'.join(lines)

    lines.append('- active branches:')
    for branch in top:
        name = clean_text(branch.get('name', ''), 'unnamed-branch')
        shape = clean_text(branch.get('shape', ''), 'unknown-shape')
        score = branch.get('score', '')
        reason = clean_text(branch.get('reason', ''), 'branch rationale unavailable')
        lines.append('  - `{}` | `{}` | score `{}` | {}'.format(name, shape, score, reason))
    return '\n'.join(lines)


def format_guard_overview(summary_state: dict, assumption_check: dict, closure_check: dict) -> str:
    guard = (summary_state or {}).get('guard_overview') or {}
    closure_summary = clean_text(closure_check.get('summary', ''), 'closure summary unavailable')
    lines = [
        '- latest assumption risk: `{}`'.format(assumption_check.get('anchor_risk', guard.get('anchor_risk', 'unknown'))),
        '- latest closure risk: `{}`'.format(closure_check.get('closure_risk', guard.get('closure_risk', 'unknown'))),
        '- continue verdict: `{}`'.format(guard.get('continue_verdict', 'unknown')),
        '- report verdict: `{}`'.format(guard.get('report_verdict', 'unknown')),
        '- closure summary: {}'.format(closure_summary),
    ]
    if guard:
        lines.extend(
            [
                '- structured reframe_required: `{}`'.format(guard.get('reframe_required', False)),
                '- structured top branches tracked: `{}`'.format(guard.get('top_branches_total', 0)),
            ]
        )
    return '\n'.join(lines)


def format_structured_summary(state: dict) -> str:
    summary = summarize_structured_summary(state)
    lines = [
        '### Structured Risk Board',
        '- confirmed vulns: `{}`'.format(summary['confirmed_total']),
        '- suspicious signals: `{}`'.format(summary['suspicious_total']),
        '- top risks tracked: `{}`'.format(summary['top_risks_total']),
        '- blindspots tracked: `{}`'.format(summary['blindspots_total']),
    ]
    if summary['top_risks']:
        lines.append('- top risks:')
        for risk in summary['top_risks'][:5]:
            if isinstance(risk, dict):
                title = clean_text(risk.get('title', risk.get('name', 'unnamed risk')), 'unnamed risk')
                reason = clean_text(risk.get('reason', ''), 'reason unavailable (upstream encoding issue)')
                lines.append('  - `{}` | {} | {}'.format(risk.get('severity', 'unknown'), title, reason))
            else:
                lines.append('  - {}'.format(clean_text(risk, 'risk unavailable')))
    return '\n'.join(lines)


def section_for_finding(row: dict) -> str:
    evidence = sanitize_structure(row.get('evidence') or {})
    evidence_json = json.dumps(evidence, ensure_ascii=False, indent=2)
    next_steps = row.get('next_steps') or []
    next_steps_clean = [clean_text(item, 'follow-up step unavailable') for item in next_steps]
    next_steps_clean = [item for item in next_steps_clean if item]
    next_steps_md = '\n'.join('- {}'.format(item) for item in next_steps_clean) if next_steps_clean else '- none recorded'
    severity = normalize_severity(row.get('severity'))
    confidence = normalize_confidence(row.get('confidence'))
    finding_id = clean_text(row.get('id', 'finding-unknown'), 'finding-unknown')
    signal = clean_text(row.get('signal', ''), 'signal unavailable')
    target = clean_text(row.get('target', ''), '')
    phase = clean_text(row.get('phase', ''), '')
    tool = clean_text(row.get('tool', ''), '')
    artifact_path = clean_text(row.get('raw_artifact_path', ''), '')
    return '\n'.join(
        [
            '## {}: {}'.format(finding_id, signal),
            '',
            '- target: `{}`'.format(target),
            '- phase: `{}`'.format(phase),
            '- tool: `{}`'.format(tool),
            '- severity: `{}`'.format(severity),
            '- confidence: `{}`'.format(confidence),
            '- raw_artifact_path: `{}`'.format(artifact_path),
            '',
            '### Initial Observation',
            '- signal: {}'.format(signal),
            '- status: pending analyst review',
            '',
            '### Evidence Snapshot',
            '```json',
            evidence_json,
            '```',
            '',
            '### Reproduction Checklist',
            '- [ ] baseline established',
            '- [ ] diff set recorded',
            '- [ ] HTTP traces or command output preserved',
            '- [ ] screenshots or screen recording preserved',
            '- [ ] scope still valid',
            '',
            '### Draft Reproduction Steps',
            '1. ',
            '2. ',
            '3. ',
            '',
            '### Business Impact',
            '- none documented yet',
            '',
            '### Suggested Next Steps',
            next_steps_md,
            '',
            '### Remediation Draft',
            '- immediate: none recorded',
            '- short-term: none recorded',
            '- long-term: none recorded',
            '',
        ]
    )


def build_markdown(
    rows: list[dict],
    manifest: dict,
    branch_state: dict,
    assumption_check: dict,
    closure_check: dict,
    api_inventory_state: dict,
    permission_matrix_state: dict,
    coverage_state: dict,
    session_pool_state: dict,
    summary_state: dict,
    title: str,
    target_hint: str,
    findings_source: str,
) -> str:
    summary = summarize_findings(rows)
    top_rows = pick_top_rows(rows, limit=min(5, len(rows)))
    grouped: dict[str, list[dict]] = defaultdict(list)
    for row in sorted(rows, key=lambda item: (severity_key(normalize_severity(item.get('severity'))), item.get('id', ''))):
        grouped[normalize_severity(row.get('severity'))].append(row)

    cleaned_targets = []
    for target in (summary['targets'] or ([target_hint] if target_hint else [])):
        cleaned = clean_text(target, 'target unavailable')
        if cleaned:
            cleaned_targets.append(cleaned)
    top_targets = ', '.join('`{}`'.format(item) for item in cleaned_targets) or '- none'
    top_findings_md = '\n'.join(
        '- `{}` | `{}` | {}'.format(
            clean_text(row.get('id', ''), 'finding-unknown'),
            normalize_severity(row.get('severity')),
            clean_text(row.get('signal', ''), 'signal unavailable'),
        )
        for row in top_rows
    ) or '- none'
    evidence_paths_md = '\n'.join('- `{}`'.format(path) for path in summary['evidence_paths']) or '- none'

    lines = [
        '# {}'.format(clean_text(title, 'clown21 Report Stub')),
        '',
        '- generated_from: `{}`'.format(manifest.get('files', {}).get('findings_jsonl', '') or findings_source),
        '- run_id: `{}`'.format(manifest.get('run_id', '')),
        '- target_scope: {}'.format(top_targets),
        '',
        '## Executive Summary',
        '- total findings: `{}`'.format(len(rows)),
        '- severity distribution: critical `{}`, high `{}`, medium `{}`, low `{}`, info `{}`'.format(
            summary['severities'].get('critical', 0),
            summary['severities'].get('high', 0),
            summary['severities'].get('medium', 0),
            summary['severities'].get('low', 0),
            summary['severities'].get('info', 0),
        ),
        '- final risk posture: {}'.format(derive_final_risk_posture(summary_state, rows)),
        '- top issues to validate first:',
        top_findings_md,
        '',
        '## Scope & Run Context',
        '- created_at: `{}`'.format(manifest.get('created_at', '')),
        '- status: `{}`'.format(manifest.get('status', '')),
        '- authorization note: authorized testing assumed by run configuration',
        '- constraints / downtime windows: none recorded',
        '',
        '## Branch Summary',
        format_branch_summary(branch_state),
        '',
        '## Guard Summary',
        format_guard_overview(summary_state, assumption_check, closure_check),
        '',
        '## Asset Layer Summary',
        format_api_inventory_summary(api_inventory_state),
        '',
        format_permission_matrix_summary(permission_matrix_state),
        '',
        format_coverage_summary(coverage_state),
        '',
        format_session_pool_summary(session_pool_state, summary_state),
        '',
        format_structured_summary(summary_state),
        '',
        '## Findings Overview',
        '### By Severity',
        format_counter(summary['severities']),
        '',
        '### By Phase',
        format_counter(summary['phases']),
        '',
        '### By Tool',
        format_counter(summary['tools']),
        '',
        '## Evidence Index',
        evidence_paths_md,
        '',
        '## Attack Path Draft',
        '- initial entry:',
        '- pivot:',
        '- deepest impact:',
        '',
    ]

    for severity in SEVERITY_ORDER:
        bucket = grouped.get(severity, [])
        if not bucket:
            continue
        lines.extend(['## Findings: {}'.format(severity.upper()), ''])
        for row in bucket:
            lines.extend([section_for_finding(row)])

    lines.extend(
        [
            '## Remediation Matrix',
            '',
            '| finding | severity | confidence | owner | immediate action | root cause fix |',
            '|---------|----------|------------|-------|------------------|----------------|',
        ]
    )
    for row in rows:
        lines.append(
            '| {} | {} | {} |  |  |  |'.format(
                clean_text(row.get('id', ''), 'finding-unknown'),
                normalize_severity(row.get('severity')),
                normalize_confidence(row.get('confidence')),
            )
        )

    lines.extend(
        [
            '',
            '## Cleanup Confirmation',
            '- [ ] test accounts cleaned up',
            '- [ ] uploaded files removed',
            '- [ ] temporary sessions, tokens, and tunnels closed',
            '- [ ] no persistent changes left behind',
            '',
        ]
    )
    return '\n'.join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Generate an clown21 report skeleton from findings.jsonl.")
    parser.add_argument("--findings", required=True, help="Path to normalized findings.jsonl")
    parser.add_argument("--output", required=True, help="Path to report markdown output")
    parser.add_argument("--manifest", default="", help="Optional manifest.json path from init_run.py")
    parser.add_argument("--report-gate", required=True, help="Host-generated report-gate.json with report_ready=true")
    parser.add_argument("--title", default="", help="Optional report title override")
    parser.add_argument("--target", default="", help="Optional target hint if manifest is unavailable")
    parser.add_argument("--api-inventory", default="", help="Optional api_inventory.json override")
    parser.add_argument("--permission-matrix", default="", help="Optional permission_matrix.json override")
    parser.add_argument("--pages", default="", help="Optional pages.json override")
    parser.add_argument("--coverage", default="", help="Optional coverage.json override")
    parser.add_argument("--session-pool", default="", help="Optional session_pool.json override")
    parser.add_argument("--summary-json", default="", help="Optional structured summary.json override")
    args = parser.parse_args()

    findings_path = resolve_portable_path(args.findings)
    output_path = resolve_portable_path(args.output)
    manifest_path = resolve_portable_path(args.manifest) if args.manifest else None
    report_gate_path = resolve_portable_path(args.report_gate)
    if not findings_path or not output_path:
        raise SystemExit("findings and output paths are required")
    report_gate = load_optional_json(report_gate_path)
    if not report_gate.get("report_ready", False):
        raise SystemExit("report gate is not ready")

    rows = load_jsonl(findings_path)
    manifest = load_manifest(manifest_path)

    branch_state_path = resolve_optional_path("", manifest, "branch_state_json", manifest_path)
    branch_state = load_optional_json(branch_state_path)
    assumption_check_path = resolve_optional_path("", manifest, "assumption_checks_jsonl", manifest_path)
    closure_check_path = resolve_optional_path("", manifest, "closure_checks_jsonl", manifest_path)
    assumption_check = load_last_jsonl_item(assumption_check_path)
    closure_check = load_last_jsonl_item(closure_check_path)

    api_inventory_path = resolve_optional_path(args.api_inventory, manifest, "api_inventory_json", manifest_path)
    permission_matrix_path = resolve_optional_path(args.permission_matrix, manifest, "permission_matrix_json", manifest_path)
    pages_path = resolve_optional_path(args.pages, manifest, "pages_json", manifest_path)
    coverage_path = resolve_optional_path(args.coverage, manifest, "coverage_json", manifest_path)
    session_pool_path = resolve_optional_path(args.session_pool, manifest, "session_pool_json", manifest_path)
    summary_json_path = resolve_optional_path(args.summary_json, manifest, "summary_json", manifest_path)

    api_inventory_state = load_optional_json(api_inventory_path)
    permission_matrix_state = load_optional_json(permission_matrix_path)
    pages_state = load_optional_json(pages_path)
    coverage_state = resolve_coverage_state(load_optional_json(coverage_path), pages_state)
    session_pool_state = load_optional_json(session_pool_path)
    summary_state = load_optional_json(summary_json_path)

    target_hint = args.target or manifest.get("target", "")
    title = args.title or f"clown21 Report Stub - {target_hint or findings_path.stem}"
    markdown = build_markdown(
        rows,
        manifest,
        branch_state,
        assumption_check,
        closure_check,
        api_inventory_state,
        permission_matrix_state,
        coverage_state,
        session_pool_state,
        summary_state,
        title,
        target_hint,
        str(findings_path),
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(markdown + "\n", encoding="utf-8")

    print(
        json.dumps(
            {
                "findings": str(findings_path),
                "output": str(output_path),
                "rows": len(rows),
                "title": title,
                "branch_state": str(branch_state_path) if branch_state_path else "",
                "assumption_check": str(assumption_check_path) if assumption_check_path else "",
                "closure_check": str(closure_check_path) if closure_check_path else "",
                "api_inventory": str(api_inventory_path) if api_inventory_path else "",
                "permission_matrix": str(permission_matrix_path) if permission_matrix_path else "",
                "pages": str(pages_path) if pages_path else "",
                "coverage": str(coverage_path) if coverage_path else "",
                "session_pool": str(session_pool_path) if session_pool_path else "",
                "summary_json": str(summary_json_path) if summary_json_path else "",
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
