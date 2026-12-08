#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
from datetime import datetime, timezone
from pathlib import Path

from portable_path import resolve_portable_path
from finding_validator import validate_findings as validate_finding_contracts
from critic_gate import evaluate as evaluate_critic


CANONICAL_STATUSES = {
    "lead",
    "primitive-confirmed",
    "impact-confirmed",
    "conditional-impact",
    "observation-only",
    "false-positive",
}
CANONICAL_SEVERITIES = {"critical", "high", "medium", "low", "info"}
CANONICAL_CONFIDENCE = {"high", "medium", "low"}
REQUIRED_FINDING_FIELDS = {
    "id",
    "target",
    "phase",
    "tool",
    "signal",
    "severity",
    "confidence",
    "finding_status",
    "raw_artifact_path",
    "evidence",
    "next_steps",
}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json(path: str) -> dict:
    if not path:
        return {}
    file_path = resolve_portable_path(path)
    if not file_path:
        return {}
    if not file_path.exists():
        return {}
    text = file_path.read_text(encoding="utf-8").strip()
    if not text:
        return {}
    if file_path.suffix.lower() == ".jsonl":
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        return json.loads(lines[-1]) if lines else {}
    return json.loads(text)


def load_jsonl(path: str) -> list[dict]:
    if not path:
        return []
    file_path = resolve_portable_path(path)
    if not file_path:
        return []
    if not file_path.exists():
        return []
    rows: list[dict] = []
    for line in file_path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if line:
            rows.append(json.loads(line))
    return rows


def write_json(path: str, payload: dict) -> None:
    file_path = resolve_portable_path(path)
    if not file_path:
        raise SystemExit("output path is required")
    file_path.parent.mkdir(parents=True, exist_ok=True)
    file_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def validate_state_ledger(path: str) -> tuple[dict, list[str]]:
    if not path:
        return {"entries_total": 0, "pending_total": 0, "pending_entries": []}, []
    ledger_path = resolve_portable_path(path)
    if not ledger_path or not ledger_path.exists():
        return {"entries_total": 0, "pending_total": 0, "pending_entries": []}, []
    blockers: list[str] = []
    rows = load_jsonl(str(ledger_path))
    previous = ""
    latest: dict[str, dict] = {}
    for index, row in enumerate(rows, start=1):
        claimed = str(row.get("record_hash", ""))
        unsigned = {key: value for key, value in row.items() if key != "record_hash"}
        actual = hashlib.sha256(json.dumps(unsigned, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()
        if row.get("sequence") != index or row.get("previous_hash", "") != previous or claimed != actual:
            blockers.append(f"state ledger hash chain is invalid at sequence {index}.")
            break
        previous = claimed
        latest[str(row.get("entry_id", ""))] = row
    pending = [entry_id for entry_id, row in latest.items() if row.get("event_type") != "verified-clean"]
    if pending:
        blockers.append("state ledger still contains non-clean committed/prepared actions.")
    return {"entries_total": len(latest), "pending_total": len(pending), "pending_entries": pending}, blockers


def is_confirmed(row: dict) -> bool:
    status = str(row.get("finding_status") or row.get("status") or "").strip().lower()
    return status in {"impact-confirmed", "confirmed", "validated", "exploited"}


def is_documented(row: dict) -> bool:
    status = str(row.get("finding_status") or row.get("status") or "").strip().lower()
    return status in {
        "lead",
        "primitive-confirmed",
        "impact-confirmed",
        "confirmed",
        "validated",
        "exploited",
        "conditional-impact",
        "observation-only",
        "false-positive",
    }


def validate_findings(rows: list[dict], findings_path: str) -> list[str]:
    blockers: list[str] = []
    source_path = resolve_portable_path(findings_path)
    source_base = source_path.parent if source_path else None
    evidence_root = source_path.parent.parent / "evidence" if source_path else None
    seen_ids: set[str] = set()

    for index, row in enumerate(rows, start=1):
        label = str(row.get("id") or f"line-{index}")
        missing = sorted(field for field in REQUIRED_FINDING_FIELDS if field not in row)
        if missing:
            blockers.append(f"finding {label} is missing canonical fields: {', '.join(missing)}.")
            continue

        finding_id = str(row.get("id", "")).strip()
        if not finding_id:
            blockers.append(f"finding line-{index} has an empty id.")
        elif finding_id in seen_ids:
            blockers.append(f"finding id {finding_id} is duplicated.")
        seen_ids.add(finding_id)

        for field in ("target", "phase", "tool", "signal"):
            if not str(row.get(field, "")).strip():
                blockers.append(f"finding {label} has an empty {field}.")

        status = str(row.get("finding_status", "")).strip().lower()
        if status not in CANONICAL_STATUSES:
            blockers.append(f"finding {label} has unsupported finding_status={status or '(empty)' }.")
        severity = str(row.get("severity", "")).strip().lower()
        if severity not in CANONICAL_SEVERITIES:
            blockers.append(f"finding {label} has unsupported severity={severity or '(empty)' }.")
        confidence = str(row.get("confidence", "")).strip().lower()
        if confidence not in CANONICAL_CONFIDENCE:
            blockers.append(f"finding {label} has unsupported confidence={confidence or '(empty)' }.")

        evidence = row.get("evidence")
        if evidence in (None, "", {}, []):
            blockers.append(f"finding {label} has no structured evidence.")

        artifact_text = str(row.get("raw_artifact_path", "")).strip()
        artifact_path = resolve_portable_path(artifact_text, base=source_base) if artifact_text else None
        if not artifact_path:
            blockers.append(f"finding {label} has no raw_artifact_path.")
        elif not artifact_path.is_file():
            blockers.append(f"finding {label} raw artifact does not exist: {artifact_path}.")
        elif evidence_root and evidence_root not in artifact_path.parents:
            blockers.append(f"finding {label} raw artifact must be stored under the run evidence directory, not notes or scratch state.")

    return blockers


def material_blindspots(summary_state: dict) -> list[dict]:
    blindspots = summary_state.get("blindspots") or []
    material: list[dict] = []
    for item in blindspots:
        source = str(item.get("source", "")).strip().lower()
        title = str(item.get("title", "")).strip().lower()
        if source == "continue-state" and title in {"report-blocker", "continue-stop"}:
            continue
        material.append(item)
    return material


def unresolved_branch_names(branch_state: dict) -> list[str]:
    unresolved: list[str] = []
    for branch in branch_state.get("branches") or []:
        status = str(branch.get("status", "")).lower()
        outcome = str(branch.get("last_outcome", "")).lower()
        if status in {"active", "queued", "candidate"} and outcome != "completed":
            unresolved.append(str(branch.get("name", "unnamed")))
    return unresolved


def main() -> int:
    parser = argparse.ArgumentParser(description="Block report generation until execution state is genuinely ready.")
    parser.add_argument("--branch-state", required=True)
    parser.add_argument("--summary", required=True)
    parser.add_argument("--closure-check", required=True)
    parser.add_argument("--assumption-check", required=True)
    parser.add_argument("--findings", required=True)
    parser.add_argument("--continue-state", required=True)
    parser.add_argument("--output", required=True)
    parser.add_argument("--state-ledger", default="")
    parser.add_argument("--critic-review", default="")
    parser.add_argument("--completion-status", default="running")
    args = parser.parse_args()

    branch_state = load_json(args.branch_state)
    summary_state = load_json(args.summary)
    closure_check = load_json(args.closure_check)
    assumption_check = load_json(args.assumption_check)
    findings = load_jsonl(args.findings)
    continue_state = load_json(args.continue_state)
    partial_delivery = args.completion_status.strip().lower() == "timebox-expired"
    blindspots = material_blindspots(summary_state)
    unresolved_branches = unresolved_branch_names(branch_state)
    state_ledger, state_ledger_blockers = validate_state_ledger(args.state_ledger)

    blockers: list[str] = []
    finding_schema_blockers = validate_findings(findings, args.findings)
    blockers.extend(finding_schema_blockers)
    blockers.extend(state_ledger_blockers)
    findings_path = resolve_portable_path(args.findings)
    run_dir = findings_path.parent.parent if findings_path else Path.cwd()
    finding_validation = validate_finding_contracts(findings, run_dir)
    if finding_validation.get("verdict") != "pass":
        blockers.append("one or more findings failed deterministic proof-contract validation.")
    critic_review = load_json(args.critic_review) if args.critic_review else {}
    critic_gate = evaluate_critic(findings, finding_validation, critic_review)
    critic_required = any(str(row.get("finding_status", "")).lower() not in {"observation-only", "false-positive"} for row in findings)
    if critic_required and critic_gate.get("verdict") != "pass":
        blockers.append("Critic review is missing, rejected, or attempted to exceed its authority.")
    has_confirmed = any(is_confirmed(row) for row in findings)
    continue_verdict = str(continue_state.get("continue_verdict", "continue")).lower()
    execution_metrics = continue_state.get("execution_metrics") or {}
    active_validation_count = int(execution_metrics.get("active_validation_count", 0) or 0)
    cleanup_required_accounts = int((summary_state.get("session_overview") or {}).get("cleanup_required_accounts", 0) or 0)
    if branch_state.get("reframe_required") and not partial_delivery:
        blockers.append("branch-state still requires reframe.")
    if unresolved_branches and not partial_delivery:
        blockers.append("branch-state still has unresolved branches: " + ", ".join(unresolved_branches))
    if str(closure_check.get("closure_risk", "unknown")).lower() not in {"low", "none"} and not partial_delivery:
        blockers.append("false closure guard still reports non-low closure risk.")
    if str(assumption_check.get("anchor_risk", "unknown")).lower() not in {"low", "none"} and not partial_delivery:
        blockers.append("assumption breaker still reports anchoring risk.")
    if continue_verdict == "continue" and not partial_delivery:
        blockers.append("continue_state still says execution should not stop yet.")
    if len(blindspots) > 0 and not partial_delivery:
        blockers.append("structured summary still contains material blindspots.")
    if any(is_documented(row) and str(row.get("finding_status", "")).lower() not in {"observation-only", "false-positive"} for row in findings) and active_validation_count < 1:
        blockers.append("documented security leads have no recorded active validation step.")
    if cleanup_required_accounts > 0:
        blockers.append("test accounts or persistent test state still require cleanup.")

    report_ready = not blockers
    result = {
        "checked_at": utc_now(),
        "report_ready": report_ready,
        "report_verdict": "allow" if report_ready else "blocked",
        "completion_status": args.completion_status,
        "partial_delivery": partial_delivery and report_ready,
        "report_blockers": blockers,
        "confirmed_findings_present": has_confirmed,
        "documented_findings_present": any(is_documented(row) for row in findings),
        "material_blindspots_total": len(blindspots),
        "finding_schema_blockers": finding_schema_blockers,
        "finding_validation": finding_validation,
        "critic_gate": critic_gate,
        "next_agent": "reporter" if report_ready else "executor",
        "report_agent_allowed": report_ready,
        "summary_confirmed_total": len(summary_state.get("confirmed_vulns") or []),
          "summary_blindspots_total": len(summary_state.get("blindspots") or []),
        "unresolved_branches": unresolved_branches,
        "active_validation_count": active_validation_count,
        "cleanup_required_accounts": cleanup_required_accounts,
        "state_ledger": state_ledger,
    }

    continue_state["updated_at"] = utc_now()
    continue_state["report_ready"] = report_ready
    continue_state["report_verdict"] = result["report_verdict"]
    continue_state["report_blockers"] = blockers
    continue_state["next_agent"] = result["next_agent"]
    continue_state["report_agent_allowed"] = report_ready
    if partial_delivery:
        continue_state["completion_status"] = "timebox-expired"
        continue_state["partial_delivery"] = report_ready
    write_json(args.continue_state, continue_state)
    write_json(args.output, result)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if report_ready else 1


if __name__ == "__main__":
    raise SystemExit(main())
