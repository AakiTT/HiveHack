#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

from portable_path import resolve_portable_path


ASSET_SCHEMA_VERSION = "clown21-asset-layer-v1"
SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4, "unknown": 5}
CONFIRMED_STATUSES = {"impact-confirmed", "confirmed", "validated", "exploited"}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def normalize_severity(value: str | None) -> str:
    lowered = (value or "unknown").strip().lower()
    return lowered if lowered in SEVERITY_ORDER else "unknown"


def normalize_confidence(value: str | None) -> str:
    lowered = (value or "unknown").strip().lower()
    return lowered if lowered in {"high", "medium", "low"} else "unknown"


def load_json(path: Path | None) -> dict:
    if not path or not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as exc:
        raise SystemExit(f"invalid JSON in {path}: {exc.msg}") from exc


def load_jsonl(path: Path | None) -> list[dict]:
    if not path or not path.exists():
        return []
    rows: list[dict] = []
    for lineno, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        line = line.strip()
        if line:
            try:
                rows.append(json.loads(line))
            except json.JSONDecodeError as exc:
                raise SystemExit(f"invalid JSON line in {path} at line {lineno}: {exc.msg}") from exc
    return rows


def resolve_optional_path(cli_value: str, manifest: dict, manifest_key: str, manifest_path: Path | None = None) -> Path | None:
    candidate = cli_value.strip() if cli_value else ""
    if candidate:
        return resolve_portable_path(candidate)
    manifest_value = manifest.get("files", {}).get(manifest_key, "")
    if manifest_value:
        base = manifest_path.parent if manifest_path else None
        return resolve_portable_path(manifest_value, base=base)
    return None


def finding_status(row: dict) -> str:
    for key in ("finding_status", "status", "workflow_status"):
        value = str(row.get(key, "")).strip().lower()
        if value:
            return value
    if row.get("confirmed") is True:
        return "confirmed"
    return "lead"


def risk_sort_key(item: dict) -> tuple:
    return (
        SEVERITY_ORDER.get(normalize_severity(item.get("severity")), 99),
        {"high": 0, "medium": 1, "low": 2}.get(normalize_confidence(item.get("confidence")), 3),
        str(item.get("title", "")),
    )


def dedupe_items(items: list[dict]) -> list[dict]:
    seen: set[tuple[str, str, str, str, str]] = set()
    ordered: list[dict] = []
    for item in items:
        signature = (
            str(item.get("source", "")),
            normalize_severity(item.get("severity")),
            str(item.get("title", "")),
            str(item.get("reason", "")),
            str(item.get("status", "")),
        )
        if signature in seen:
            continue
        seen.add(signature)
        ordered.append(item)
    return ordered


def summarize_inventory(api_inventory_state: dict) -> dict:
    entries = api_inventory_state.get("entries") or []
    return {
        "entries_total": len(entries),
        "by_kind": dict(sorted(Counter((entry.get("kind") or "unknown") for entry in entries).items())),
        "by_source": dict(sorted(Counter((entry.get("source") or "unknown") for entry in entries).items())),
        "auth_hints_total": sum(1 for entry in entries if entry.get("auth_hint")),
    }


def summarize_permission(permission_state: dict) -> tuple[dict, list[dict]]:
    endpoints = permission_state.get("endpoints") or []
    anomalies: list[dict] = []
    for endpoint in endpoints:
        for anomaly in endpoint.get("anomalies") or []:
            anomalies.append(
                {
                    "severity": normalize_severity(anomaly.get("severity")),
                    "title": anomaly.get("type", "permission-anomaly"),
                    "reason": anomaly.get("reason", ""),
                    "endpoint_key": endpoint.get("key", ""),
                    "url": endpoint.get("url", ""),
                    "roles": anomaly.get("roles", []),
                    "source": "permission-matrix",
                }
            )
    anomalies.sort(key=risk_sort_key)
    overview = {
        "roles_total": len(permission_state.get("roles") or []),
        "endpoints_total": len(endpoints),
        "anomalies_total": len(anomalies),
        "suspicious_endpoints_total": len({item["endpoint_key"] for item in anomalies if item["endpoint_key"]}),
    }
    return overview, anomalies


def summarize_coverage(coverage_state: dict) -> tuple[dict, list[dict]]:
    page_coverage = coverage_state.get("page_coverage") or {}
    blindspots = coverage_state.get("blindspots") or []
    pending_pages = page_coverage.get("pending_pages") or []
    pending_functions = page_coverage.get("pending_functions") or []
    normalized_blindspots: list[dict] = []
    for item in blindspots + pending_pages + pending_functions:
        normalized_blindspots.append(
            {
                "severity": "medium" if str(item.get("status", "")).upper() == "BLOCKED" else "low",
                "title": item.get("name") or item.get("func_id") or item.get("page_id") or item.get("url") or "coverage-gap",
                "reason": item.get("reason", ""),
                "status": str(item.get("status", "NEEDS")).upper(),
                "source": "coverage",
            }
        )
    normalized_blindspots = dedupe_items(normalized_blindspots)
    overview = {
        "pages_total": page_coverage.get("pages_total", 0),
        "pages_visited": page_coverage.get("pages_visited", 0),
        "pages_blocked": page_coverage.get("pages_blocked", 0),
        "pages_pending": page_coverage.get("pages_pending", 0),
        "functions_total": page_coverage.get("functions_total", 0),
        "functions_triggered": page_coverage.get("functions_triggered", 0),
        "functions_blocked": page_coverage.get("functions_blocked", 0),
        "functions_pending": page_coverage.get("functions_pending", 0),
        "blindspots_total": len(normalized_blindspots),
    }
    return overview, normalized_blindspots


def summarize_session_pool(session_pool_state: dict) -> tuple[dict, list[dict]]:
    accounts = session_pool_state.get("accounts") or []
    role_pairs = session_pool_state.get("role_pairs") or []
    statuses = Counter((account.get("status") or "unknown") for account in accounts)
    role_levels = Counter((account.get("role_level") or "unknown") for account in accounts)
    active_roles = sorted({account.get("role") for account in accounts if account.get("status") == "active" and account.get("role")})
    cleanup_required_accounts = [
        account for account in accounts if account.get("cleanup_required") is True and account.get("status") not in {"deleted", "deactivated", "cleaned"}
    ]
    pair_statuses = Counter((pair.get("status") or "unknown") for pair in role_pairs)

    blindspots: list[dict] = []
    if role_pairs and statuses.get("active", 0) < 2:
        blindspots.append(
            {
                "severity": "medium",
                "title": "session-pool-limitation",
                "reason": f"Declared role-pair validation needs two active accounts; only {statuses.get('active', 0)} are available.",
                "status": "NEEDS",
                "source": "session-pool",
            }
        )
    for pair in role_pairs:
        pair_status = str(pair.get("status", "needs")).lower()
        if pair_status != "tested":
            blindspots.append(
                {
                    "severity": "medium" if pair_status == "blocked" else "low",
                    "title": f"{pair.get('attacker', '')}->{pair.get('victim', '')}:{pair.get('use_case', '')}",
                    "reason": " ".join(str(note) for note in (pair.get("notes") or [])) or "cross-role pair not fully validated",
                    "status": pair_status.upper(),
                    "source": "session-pool",
                }
            )

    overview = {
        "accounts_total": len(accounts),
        "active_accounts": statuses.get("active", 0),
        "roles_total": len(sorted({account.get("role") for account in accounts if account.get("role")})),
        "active_roles": active_roles,
        "role_levels": dict(sorted(role_levels.items())),
        "statuses": dict(sorted(statuses.items())),
        "role_pairs_total": len(role_pairs),
        "pair_statuses": dict(sorted(pair_statuses.items())),
        "cleanup_required_accounts": len(cleanup_required_accounts),
        "cross_account_ready": statuses.get("active", 0) >= 2,
        "cross_role_ready": len(active_roles) >= 2 and any(str(pair.get("status", "")).lower() == "tested" for pair in role_pairs),
    }
    return overview, blindspots


def summarize_guard_state(branch_state: dict, assumption_check: dict, closure_check: dict) -> tuple[dict, list[dict]]:
    blindspots: list[dict] = []
    if branch_state.get("reframe_required"):
        blindspots.append(
            {
                "severity": "medium",
                "title": "reframe-required",
                "reason": "Branch state indicates current frame should be revisited.",
                "status": "NEEDS",
                "source": "branch-state",
            }
        )
    closure_risk = str(closure_check.get("closure_risk", "")).strip().lower()
    if closure_risk and closure_risk not in {"unknown", "low", "none"}:
        blindspots.append(
            {
                "severity": "medium",
                "title": "closure-risk",
                "reason": str(closure_check.get("summary", "")).strip() or "false-closure guard reported non-low risk",
                "status": "NEEDS",
                "source": "closure-check",
            }
        )
    anchor_risk = str(assumption_check.get("anchor_risk", "")).strip().lower()
    if anchor_risk and anchor_risk not in {"unknown", "low", "none"}:
        blindspots.append(
            {
                "severity": "low",
                "title": "anchor-risk",
                "reason": str(assumption_check.get("summary", "")).strip() or "assumption guard reported non-low anchor risk",
                "status": "NEEDS",
                "source": "assumption-check",
            }
        )
    overview = {
        "reframe_required": bool(branch_state.get("reframe_required", False)),
        "top_branches_total": len(branch_state.get("top_branches") or []),
        "anchor_risk": assumption_check.get("anchor_risk", "unknown"),
        "closure_risk": closure_check.get("closure_risk", "unknown"),
    }
    return overview, blindspots


def summarize_continue_state(continue_state: dict) -> tuple[dict, list[dict]]:
    if not continue_state:
        return {}, []
    blindspots: list[dict] = []
    if str(continue_state.get("continue_verdict", "continue")).lower() != "continue":
        for reason in continue_state.get("stop_reasons") or []:
            blindspots.append(
                {
                    "severity": "medium",
                    "title": "continue-stop",
                    "reason": str(reason),
                    "status": "BLOCKED",
                    "source": "continue-state",
                }
            )
    if not continue_state.get("report_ready", False):
        for reason in continue_state.get("report_blockers") or []:
            blindspots.append(
                {
                    "severity": "low",
                    "title": "report-blocker",
                    "reason": str(reason),
                    "status": "NEEDS",
                    "source": "continue-state",
                }
            )
    overview = {
        "continue_verdict": continue_state.get("continue_verdict", "unknown"),
        "report_verdict": continue_state.get("report_verdict", "unknown"),
        "report_ready": bool(continue_state.get("report_ready", False)),
    }
    return overview, blindspots


def build_confirmed_vulns(rows: list[dict]) -> list[dict]:
    confirmed: list[dict] = []
    for row in rows:
        if finding_status(row) not in CONFIRMED_STATUSES:
            continue
        confirmed.append(
            {
                "id": row.get("id", ""),
                "title": row.get("signal", "(no signal)"),
                "severity": normalize_severity(row.get("severity")),
                "confidence": normalize_confidence(row.get("confidence")),
                "phase": row.get("phase", ""),
                "tool": row.get("tool", ""),
                "raw_artifact_path": row.get("raw_artifact_path", ""),
                "evidence": row.get("evidence") or {},
                "next_steps": row.get("next_steps") or [],
            }
        )
    confirmed.sort(key=risk_sort_key)
    return confirmed


def build_suspicious_signals(rows: list[dict], max_items: int) -> list[dict]:
    suspicious: list[dict] = []
    for row in rows:
        if finding_status(row) in CONFIRMED_STATUSES:
            continue
        suspicious.append(
            {
                "id": row.get("id", ""),
                "title": row.get("signal", "(no signal)"),
                "severity": normalize_severity(row.get("severity")),
                "confidence": normalize_confidence(row.get("confidence")),
                "phase": row.get("phase", ""),
                "tool": row.get("tool", ""),
                "raw_artifact_path": row.get("raw_artifact_path", ""),
                "next_steps": row.get("next_steps") or [],
            }
        )
    suspicious.sort(key=risk_sort_key)
    return suspicious[:max_items]


def build_top_risks(confirmed_vulns: list[dict], suspicious_signals: list[dict], permission_anomalies: list[dict], blindspots: list[dict], max_items: int) -> list[dict]:
    risks: list[dict] = []
    for item in confirmed_vulns:
        risks.append(
            {
                "severity": item.get("severity", "unknown"),
                "title": item.get("title", ""),
                "reason": "Confirmed finding carried into structured risk board.",
                "source": "confirmed-finding",
                "ref": item.get("id", ""),
            }
        )
    for item in suspicious_signals:
        if normalize_severity(item.get("severity")) in {"critical", "high", "medium"}:
            risks.append(
                {
                    "severity": item.get("severity", "unknown"),
                    "title": item.get("title", ""),
                    "reason": "High-value unconfirmed signal worth early follow-up.",
                    "source": "suspicious-finding",
                    "ref": item.get("id", ""),
                }
            )
    risks.extend(permission_anomalies)
    risks.extend(blindspots)
    risks.sort(key=risk_sort_key)
    deduped: list[dict] = []
    seen: set[tuple[str, str, str]] = set()
    for risk in risks:
        key = (
            normalize_severity(risk.get("severity")),
            str(risk.get("title", "")),
            str(risk.get("source", "")),
        )
        if key in seen:
            continue
        seen.add(key)
        deduped.append(risk)
        if len(deduped) >= max_items:
            break
    return deduped


def summarize_continue_state(continue_state: dict) -> tuple[dict, list[dict]]:
    if not continue_state:
        return {}, []

    blindspots: list[dict] = []
    continue_verdict = str(continue_state.get("continue_verdict", "continue")).lower()
    report_ready = bool(continue_state.get("report_ready", False))
    required_next_steps = continue_state.get("required_next_steps") or []

    if continue_verdict == "continue":
        for reason in required_next_steps:
            blindspots.append(
                {
                    "severity": "low",
                    "title": "continue-required-step",
                    "reason": str(reason),
                    "status": "NEEDS",
                    "source": "continue-state",
                }
            )

    if not report_ready:
        for reason in continue_state.get("report_blockers") or []:
            blindspots.append(
                {
                    "severity": "low",
                    "title": "report-blocker",
                    "reason": str(reason),
                    "status": "NEEDS",
                    "source": "continue-state",
                }
            )

    overview = {
        "continue_verdict": continue_state.get("continue_verdict", "unknown"),
        "report_verdict": continue_state.get("report_verdict", "unknown"),
        "report_ready": report_ready,
        "stop_reasons": continue_state.get("stop_reasons") or [],
        "required_next_steps_total": len(required_next_steps),
    }
    return overview, blindspots


def build_summary_payload(
    target: str,
    rows: list[dict],
    api_inventory_state: dict,
    permission_state: dict,
    coverage_state: dict,
    session_pool_state: dict,
    branch_state: dict,
    assumption_check: dict,
    closure_check: dict,
    continue_state: dict,
    max_suspicious: int,
    max_risks: int,
) -> dict:
    confirmed_vulns = build_confirmed_vulns(rows)
    suspicious_signals = build_suspicious_signals(rows, max_suspicious)
    inventory_overview = summarize_inventory(api_inventory_state)
    permission_overview, permission_anomalies = summarize_permission(permission_state)
    coverage_overview, coverage_blindspots = summarize_coverage(coverage_state)
    session_overview, session_blindspots = summarize_session_pool(session_pool_state)
    guard_overview, guard_blindspots = summarize_guard_state(branch_state, assumption_check, closure_check)
    continue_overview, continue_blindspots = summarize_continue_state(continue_state)
    blindspots = dedupe_items(coverage_blindspots + session_blindspots + guard_blindspots + continue_blindspots)
    top_risks = build_top_risks(
        confirmed_vulns,
        suspicious_signals,
        permission_anomalies,
        blindspots,
        max_risks,
    )
    return {
        "schema_version": ASSET_SCHEMA_VERSION,
        "asset_type": "summary",
        "target": target,
        "updated_at": utc_now(),
        "generated_at": utc_now(),
        "confirmed_vulns": confirmed_vulns,
        "suspicious_signals": suspicious_signals,
        "top_risks": top_risks,
        "blindspots": blindspots,
        "inventory_overview": inventory_overview,
        "permission_overview": permission_overview,
        "coverage_overview": coverage_overview,
        "session_overview": session_overview,
        "guard_overview": {**guard_overview, **continue_overview},
        "notes": [
            "Generated by scripts/summary_builder.py from findings + permission + coverage + session pool.",
        ],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Build clown21 structured summary.json from findings and asset state.")
    parser.add_argument("--output", required=True, help="Output path for state/summary.json")
    parser.add_argument("--manifest", default="", help="Optional manifest.json used to resolve default paths")
    parser.add_argument("--target", default="", help="Optional target override when manifest is unavailable")
    parser.add_argument("--findings", default="", help="Optional findings.jsonl override")
    parser.add_argument("--api-inventory", default="", help="Optional api_inventory.json override")
    parser.add_argument("--permission-matrix", default="", help="Optional permission_matrix.json override")
    parser.add_argument("--coverage", default="", help="Optional coverage.json override")
    parser.add_argument("--session-pool", default="", help="Optional session_pool.json override")
    parser.add_argument("--branch-state", default="", help="Optional branch_state.json override")
    parser.add_argument("--assumption-checks", default="", help="Optional assumption-checks.jsonl override")
    parser.add_argument("--closure-checks", default="", help="Optional closure-checks.jsonl override")
    parser.add_argument("--continue-state", default="", help="Optional continue_state.json override")
    parser.add_argument("--max-suspicious", type=int, default=20, help="Max suspicious signals to retain")
    parser.add_argument("--max-risks", type=int, default=12, help="Max top risks to retain")
    args = parser.parse_args()

    manifest_path = resolve_portable_path(args.manifest) if args.manifest else None
    manifest = load_json(manifest_path)
    findings_path = resolve_optional_path(args.findings, manifest, "findings_jsonl", manifest_path)
    api_inventory_path = resolve_optional_path(args.api_inventory, manifest, "api_inventory_json", manifest_path)
    permission_matrix_path = resolve_optional_path(args.permission_matrix, manifest, "permission_matrix_json", manifest_path)
    coverage_path = resolve_optional_path(args.coverage, manifest, "coverage_json", manifest_path)
    session_pool_path = resolve_optional_path(args.session_pool, manifest, "session_pool_json", manifest_path)
    branch_state_path = resolve_optional_path(args.branch_state, manifest, "branch_state_json", manifest_path)
    assumption_checks_path = resolve_optional_path(args.assumption_checks, manifest, "assumption_checks_jsonl", manifest_path)
    closure_checks_path = resolve_optional_path(args.closure_checks, manifest, "closure_checks_jsonl", manifest_path)
    continue_state_path = resolve_optional_path(args.continue_state, manifest, "continue_state_json", manifest_path)
    output_path = resolve_portable_path(args.output)
    if not output_path:
        raise SystemExit("output path is required")

    rows = load_jsonl(findings_path)
    api_inventory_state = load_json(api_inventory_path)
    permission_state = load_json(permission_matrix_path)
    coverage_state = load_json(coverage_path)
    session_pool_state = load_json(session_pool_path)
    branch_state = load_json(branch_state_path)
    continue_state = load_json(continue_state_path)
    assumption_rows = load_jsonl(assumption_checks_path)
    closure_rows = load_jsonl(closure_checks_path)
    assumption_check = assumption_rows[-1] if assumption_rows else {}
    closure_check = closure_rows[-1] if closure_rows else {}
    target = args.target or manifest.get("target", "") or api_inventory_state.get("target", "") or permission_state.get("target", "")

    payload = build_summary_payload(
        target=target,
        rows=rows,
        api_inventory_state=api_inventory_state,
        permission_state=permission_state,
        coverage_state=coverage_state,
        session_pool_state=session_pool_state,
        branch_state=branch_state,
        assumption_check=assumption_check,
        closure_check=closure_check,
        continue_state=continue_state,
        max_suspicious=args.max_suspicious,
        max_risks=args.max_risks,
    )

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(
        json.dumps(
            {
                "output": str(output_path),
                "target": target,
                "confirmed_vulns": len(payload["confirmed_vulns"]),
                "suspicious_signals": len(payload["suspicious_signals"]),
                "top_risks": len(payload["top_risks"]),
                "blindspots": len(payload["blindspots"]),
                "findings": str(findings_path) if findings_path else "",
                "session_pool": str(session_pool_path) if session_pool_path else "",
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
