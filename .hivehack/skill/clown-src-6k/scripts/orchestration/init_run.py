#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ipaddress
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse

from engagement_profile import DEFAULT_PROFILE_NAME, PROFILE_NAMES, build_profile_document


PHASES = [
    "phase-1-scope",
    "phase-2a-passive-recon",
    "phase-2b-active-scan",
    "phase-2c-surface-model",
    "phase-3-discover",
    "phase-4-exploit",
    "phase-5-report",
]

ASSET_SCHEMA_VERSION = "clown21-asset-layer-v1"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def slugify(value: str, fallback: str = "target") -> str:
    value = value.strip().lower()
    value = re.sub(r"^https?://", "", value)
    value = re.sub(r"[^a-z0-9._-]+", "-", value)
    value = re.sub(r"-{2,}", "-", value).strip("-")
    return value or fallback


def target_label(target: str) -> str:
    parsed = urlparse(target if "://" in target else f"//{target}", scheme="https")
    host = parsed.hostname or parsed.path or target
    return slugify(host, fallback="target")


def target_host(target: str) -> str:
    parsed = urlparse(target if "://" in target else f"//{target}", scheme="https")
    return (parsed.hostname or parsed.path or target).strip().lower()


def registered_suffix(host: str) -> str:
    host = (host or "").strip().lower()
    if not host:
        return ""
    try:
        ipaddress.ip_address(host)
        return host
    except ValueError:
        pass

    parts = [part for part in host.split(".") if part]
    if len(parts) <= 2:
        return ".".join(parts)

    special_suffixes = {"com.cn", "edu.cn", "org.cn", "gov.cn", "net.cn"}
    last_two = ".".join(parts[-2:])
    if last_two in special_suffixes and len(parts) >= 3:
        return ".".join(parts[-3:])
    return last_two


def scope_bootstrap(target: str) -> dict:
    host = target_host(target)
    suffix = registered_suffix(host)
    return {
        "primary_target": target,
        "primary_host": host,
        "authorized_hosts": [host] if host else [],
        "authorized_suffixes": [suffix] if suffix else [],
        "derived_hosts": [],
        "runtime_derived_hosts": [],
        "auto_attached_hosts": [],
        "human_authorized_hosts": [host] if host else [],
        "pending_review_hosts": [],
        "allow_local_control_plane": True,
        "local_control_hosts": ["127.0.0.1", "localhost", "::1"],
        "local_control_ports": [9421, 62000, 62001, 62002, 62003, 62004, 62005, 62006, 62007, 62008, 62009],
        "run_model": "application",
        "primary_app_id": "",
        "decisions": [],
    }


def branch_state_stub(target: str, created_at: str) -> dict:
    return {
        "updated_at": created_at,
        "target": target,
        "phase": "initialized",
        "branches": [],
        "top_branches": [],
        "deprioritized_branches": [],
        "reframe_required": False,
    }


def playbook_plan_stub(target: str) -> dict:
    return {
        "target": target,
        "phase": "initialized",
        "surface_shape": "",
        "surface_shapes": [],
        "lane_reads": [],
        "recommended_reads": [],
        "recommended_actions": [],
    }


def asset_state_base(target: str, asset_type: str, created_at: str) -> dict:
    return {
        "schema_version": ASSET_SCHEMA_VERSION,
        "asset_type": asset_type,
        "target": target,
        "updated_at": created_at,
    }


def api_inventory_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "api_inventory", created_at)
    state.update(
        {
            "entries": [],
            "sources_seen": [],
            "kinds_seen": [],
            "notes": [
                "Use scripts/api_inventory.py to append API, page, asset, and inference discoveries.",
            ],
        }
    )
    return state


def permission_matrix_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "permission_matrix", created_at)
    state.update(
        {
            "roles": [],
            "endpoints": [],
            "notes": [
                "Use scripts/permission_matrix.py to track role -> endpoint differentials and suspicious access.",
            ],
        }
    )
    return state


def pages_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "pages_inventory", created_at)
    state.update(
        {
            "pages": [],
            "notes": [
                "Use scripts/coverage_tracker.py page/function to keep page and feature coverage current.",
            ],
        }
    )
    return state


def coverage_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "coverage_summary", created_at)
    state.update(
        {
            "page_coverage": {
                "pages_total": 0,
                "pages_visited": 0,
                "pages_blocked": 0,
                "pages_pending": 0,
                "functions_total": 0,
                "functions_triggered": 0,
                "functions_blocked": 0,
                "functions_pending": 0,
                "pending_pages": [],
                "pending_functions": [],
            },
            "module_summary": [],
            "blindspots": [],
            "notes": [
                "Derived from state/pages.json by scripts/coverage_tracker.py summary.",
            ],
        }
    )
    return state


def session_pool_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "session_pool", created_at)
    state.update(
        {
            "accounts": [],
            "role_pairs": [],
            "notes": [
                "Use scripts/session_pool.py to track roles, auth refs, and cross-role verification readiness.",
            ],
        }
    )
    return state


def summary_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "summary", created_at)
    state.update(
        {
            "generated_at": created_at,
            "confirmed_vulns": [],
            "suspicious_signals": [],
            "top_risks": [],
            "blindspots": [],
            "inventory_overview": {},
            "permission_overview": {},
            "coverage_overview": {},
            "session_overview": {},
            "guard_overview": {},
            "notes": [
                "Structured run summary for report builders and resumable project views. Use scripts/summary_builder.py to refresh.",
            ],
        }
    )
    return state


def continue_state_stub(target: str, created_at: str) -> dict:
    state = asset_state_base(target, "continue_state", created_at)
    state.update(
        {
            "phase": "initialized",
            "continue_verdict": "continue",
            "next_agent": "executor",
            "report_agent_allowed": False,
            "report_verdict": "blocked",
            "stop_reasons": [],
            "required_next_steps": [
                "Run select_playbook.py and establish branch-state before active probing.",
                "Record at least one hypothesis and one decision before validation.",
            ],
            "guard_inputs": {
                "closure_risk": "unknown",
                "anchor_risk": "unknown",
                "finding_disposition": "unknown",
                "ban_mode": "normal",
            },
            "report_ready": False,
            "report_blockers": [
                "Execution and verification state not yet established.",
            ],
            "notes": [
                "Updated by scripts/orchestrate_cycle.py and scripts/report_gate.py to control continue/stop/report transitions.",
                "Use next_agent and report_agent_allowed as machine-readable routing hints instead of relying on model self-restraint.",
            ],
        }
    )
    return state


def engagement_profile_stub(profile_name: str) -> dict:
    profile = build_profile_document(profile_name)
    profile.setdefault("authorization", {})
    profile["authorization"].update(
        {
            "written": False,
            "scope_id": "",
            "operator_confirmed": False,
        }
    )
    profile["notes"] = [
        "Update this file during Phase 1 so guards and high-risk leaf skills share the same ROE.",
        "Adversary-emulation remains opt-in and must be backed by written authorization and explicit constraints.",
    ]
    return profile


def mutation_policy_stub() -> dict:
    return {
        "schema_version": "clown21-mutation-policy-v1",
        "mode": "test-object-only",
        "mutation_allowed": False,
        "test_object_ids": [],
        "approved_business_object_ids": [],
        "allowed_operations": [],
        "before_evidence": "",
        "cleanup_plan": "",
        "approval_ref": "",
    }


def build_manifest(target: str, run_id: str, run_dir: Path) -> dict:
    created_at = utc_now()
    directories = {
        "evidence_http": str((run_dir / "evidence" / "http").resolve()),
        "evidence_tool": str((run_dir / "evidence" / "tool").resolve()),
        "parsed": str((run_dir / "parsed").resolve()),
        "screenshots": str((run_dir / "screenshots").resolve()),
        "reports": str((run_dir / "reports").resolve()),
        "notes": str((run_dir / "notes").resolve()),
        "state": str((run_dir / "state").resolve()),
    }
    files = {
        "manifest": str((run_dir / "manifest.json").resolve()),
        "findings_jsonl": str((run_dir / "notes" / "findings.jsonl").resolve()),
        "notes_md": str((run_dir / "notes" / "notes.md").resolve()),
        "runbook_md": str((run_dir / "notes" / "runbook.md").resolve()),
        "report_md": str((run_dir / "reports" / "report.md").resolve()),
        "playbook_plan_json": str((run_dir / "notes" / "playbook-plan.json").resolve()),
        "branch_state_json": str((run_dir / "notes" / "branch-state.json").resolve()),
        "ban_state_json": str((run_dir / "notes" / "ban-state.json").resolve()),
        "web_preflight_json": str((run_dir / "notes" / "web-preflight.json").resolve()),
        "session_profile_json": str((run_dir / "notes" / "session-profile.json").resolve()),
        "observations_jsonl": str((run_dir / "notes" / "observations.jsonl").resolve()),
        "hypotheses_jsonl": str((run_dir / "notes" / "hypotheses.jsonl").resolve()),
        "decisions_jsonl": str((run_dir / "notes" / "decisions.jsonl").resolve()),
        "unknowns_jsonl": str((run_dir / "notes" / "unknowns.jsonl").resolve()),
        "assumption_checks_jsonl": str((run_dir / "notes" / "assumption-checks.jsonl").resolve()),
        "closure_checks_jsonl": str((run_dir / "notes" / "closure-checks.jsonl").resolve()),
        "action_events_jsonl": str((run_dir / "notes" / "action-events.jsonl").resolve()),
        "execution_gate_json": str((run_dir / "notes" / "execution-gate.json").resolve()),
        "api_inventory_json": str((run_dir / "state" / "api_inventory.json").resolve()),
        "permission_matrix_json": str((run_dir / "state" / "permission_matrix.json").resolve()),
        "pages_json": str((run_dir / "state" / "pages.json").resolve()),
        "coverage_json": str((run_dir / "state" / "coverage.json").resolve()),
        "session_pool_json": str((run_dir / "state" / "session_pool.json").resolve()),
        "summary_json": str((run_dir / "state" / "summary.json").resolve()),
        "continue_state_json": str((run_dir / "state" / "continue_state.json").resolve()),
        "module_inventory_json": str((run_dir / "state" / "module_inventory.json").resolve()),
        "test_plan_json": str((run_dir / "state" / "test_plan.json").resolve()),
        "engagement_profile_json": str((run_dir / "state" / "engagement-profile.json").resolve()),
        "mutation_policy_json": str((run_dir / "state" / "mutation-policy.json").resolve()),
    }
    return {
        "run_id": run_id,
        "target": target,
        "created_at": created_at,
        "status": "initialized",
        "engagement_profile": DEFAULT_PROFILE_NAME,
        "scope": scope_bootstrap(target),
        "phases": [{"name": phase, "status": "pending"} for phase in PHASES],
        "directories": directories,
        "files": files,
    }


def write_text(path: Path, content: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(content, encoding="utf-8")


def write_json(path: Path, payload: dict) -> None:
    write_text(path, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")


def create_scaffold(manifest: dict) -> None:
    for path in manifest["directories"].values():
        Path(path).mkdir(parents=True, exist_ok=True)

    for jsonl_key in [
        "findings_jsonl",
        "observations_jsonl",
        "hypotheses_jsonl",
        "decisions_jsonl",
        "unknowns_jsonl",
        "assumption_checks_jsonl",
        "closure_checks_jsonl",
        "action_events_jsonl",
    ]:
        Path(manifest["files"][jsonl_key]).touch()

    write_json(
        Path(manifest["files"]["playbook_plan_json"]),
        playbook_plan_stub(manifest["target"]),
    )
    write_json(
        Path(manifest["files"]["branch_state_json"]),
        branch_state_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["session_profile_json"]),
        {
            "run_id": manifest["run_id"],
            "target": manifest["target"],
            "observed_at": manifest["created_at"],
            "current_phase": "observe",
            "scope_state": "initialized",
            "noise_state": "normal",
            "current_identity": {
                "logged_in": False,
                "username": "",
                "display_name": "",
                "role_guess": "",
            },
            "runtime_context": {
                "attached": False,
                "tool": "",
                "routes": [],
                "origins": [],
            },
            "surface_shape": "",
            "facts": [],
            "active_hypothesis": "",
            "next_best_action": "Run session_observer.py after the first useful page/API response.",
        },
    )
    write_json(
        Path(manifest["files"]["api_inventory_json"]),
        api_inventory_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["permission_matrix_json"]),
        permission_matrix_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["pages_json"]),
        pages_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["coverage_json"]),
        coverage_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["session_pool_json"]),
        session_pool_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["summary_json"]),
        summary_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["continue_state_json"]),
        continue_state_stub(manifest["target"], manifest["created_at"]),
    )
    write_json(
        Path(manifest["files"]["engagement_profile_json"]),
        engagement_profile_stub(manifest["engagement_profile"]),
    )
    write_json(
        Path(manifest["files"]["mutation_policy_json"]),
        mutation_policy_stub(),
    )
    write_json(Path(manifest["files"]["execution_gate_json"]), {})
    write_json(
        Path(manifest["files"]["module_inventory_json"]),
        {"schema_version": "clown21-module-inventory-v1", "target": manifest["target"], "modules": []},
    )
    write_json(
        Path(manifest["files"]["test_plan_json"]),
        {"schema_version": "clown21-test-plan-v1", "target": manifest["target"], "actions": []},
    )
    write_text(
        Path(manifest["files"]["notes_md"]),
        "\n".join(
            [
                f"# {manifest['run_id']}",
                "",
                f"- target: `{manifest['target']}`",
                f"- created_at: `{manifest['created_at']}`",
                "",
                "## Current surface model",
                "- surface shape:",
                "- object guess:",
                "- state/role boundary guess:",
                "",
                "## Current hypothesis",
                "- ",
                "",
                "## Current unknowns",
                "- ",
                "",
                "## Active branches",
                "- ",
                "",
                "## Asset layer snapshot",
                f"- api inventory: `{manifest['files']['api_inventory_json']}`",
                f"- permission matrix: `{manifest['files']['permission_matrix_json']}`",
                f"- pages coverage: `{manifest['files']['pages_json']}`",
                f"- derived coverage: `{manifest['files']['coverage_json']}`",
                "",
                "## Smallest safe probe",
                "- ",
                "",
                 "## Evidence checkpoints",
                 "- [ ] scope confirmed",
                 "- [ ] engagement profile aligned with the written ROE before credential or mutation testing",
                 "- [ ] runtime-discovered exact origins auto-attached and re-gated when needed",
                "- [ ] unrelated new host/service reviewed before probing",
                "- [ ] web target preflight completed before active probing",
                "- [ ] session observer captured current identity / menu / object signals",
                "- [ ] unknown surfaces routed before deepening",
                "- [ ] branch state initialized and refreshed",
                "- [ ] api inventory updated after meaningful surface discovery",
                "- [ ] permission matrix refreshed after role / endpoint differentials",
                "- [ ] page / function coverage synced before report claims",
                "- [ ] anti-anchoring check run when narrative becomes too stable",
                "- [ ] hypothesis ledger updated before validation",
                "- [ ] minimal verify gate passed before active step",
                "- [ ] finding gate applied before promoting a lead",
                "- [ ] false closure guard run before claiming phase complete",
                "- [ ] hostile responses passed through ban guard",
                "- [ ] findings normalized",
                "",
                "## Next action",
                "- ",
                "",
            ]
        )
        + "\n",
    )
    write_text(
        Path(manifest["files"]["runbook_md"]),
        "\n".join(
            [
                "# Runbook",
                "",
                "## Phase checklist",
                *[f"- [ ] {phase}" for phase in PHASES],
                "",
                "## Core control loop",
                "- [ ] observe",
                "- [ ] model",
                "- [ ] branch",
                "- [ ] hypothesis",
                "- [ ] single safe probe",
                "- [ ] update evidence",
                "- [ ] continue / switch / reframe",
                "",
                "## Control gates",
                f"- [ ] playbook plan saved to `{manifest['files']['playbook_plan_json']}`",
                f"- [ ] branch state saved to `{manifest['files']['branch_state_json']}`",
                f"- [ ] web preflight saved to `{manifest['files']['web_preflight_json']}`",
                f"- [ ] ban guard state saved to `{manifest['files']['ban_state_json']}`",
                f"- [ ] session profile saved to `{manifest['files']['session_profile_json']}`",
                f"- [ ] api inventory saved to `{manifest['files']['api_inventory_json']}`",
                f"- [ ] permission matrix saved to `{manifest['files']['permission_matrix_json']}`",
                f"- [ ] pages state saved to `{manifest['files']['pages_json']}`",
                 f"- [ ] coverage summary saved to `{manifest['files']['coverage_json']}`",
                 f"- [ ] summary board saved to `{manifest['files']['summary_json']}`",
                 f"- [ ] continue / stop state saved to `{manifest['files']['continue_state_json']}`",
                 f"- [ ] engagement profile saved to `{manifest['files']['engagement_profile_json']}`",
                 f"- [ ] mutation policy saved to `{manifest['files']['mutation_policy_json']}` when any state change is required",
                 f"- [ ] observations appended to `{manifest['files']['observations_jsonl']}`",
                f"- [ ] hypotheses appended to `{manifest['files']['hypotheses_jsonl']}`",
                f"- [ ] decisions appended to `{manifest['files']['decisions_jsonl']}`",
                f"- [ ] unknowns appended to `{manifest['files']['unknowns_jsonl']}`",
                f"- [ ] anti-anchoring checks appended to `{manifest['files']['assumption_checks_jsonl']}`",
                f"- [ ] false-closure checks appended to `{manifest['files']['closure_checks_jsonl']}`",
                "- [ ] runtime exact origins auto-attached before the next active step",
                "- [ ] unrelated host/service scope reviewed before probing",
                "- [ ] minimal verify gate applied before active validation or batch tools",
                "- [ ] finding gate applied before entering exploit/report language",
                "",
                "## Artifact discipline",
                "- HTTP 原始流量放 `evidence/http/`",
                "- 工具原始输出放 `evidence/tool/`",
                "- 标准化结果放 `parsed/` 或 `notes/findings.jsonl`",
                "- 页面 / 接口 / 权限 / 覆盖资产放 `state/`",
                "- 截图放 `screenshots/`",
                "- branch / hypothesis / decisions 全落 `notes/`",
                "",
            ]
        )
        + "\n",
    )
    write_text(
        Path(manifest["files"]["report_md"]),
        "\n".join(
            [
                "# Pentest Report Stub",
                "",
                f"- target: `{manifest['target']}`",
                f"- run_id: `{manifest['run_id']}`",
                "",
                "## Executive Summary",
                "- ",
                "",
                "## Branch Summary",
                "- active branches: ",
                "- reframe required: ",
                "",
                 "## Guard Summary",
                 "- engagement profile: not reviewed",
                 "- latest assumption risk: ",
                 "- latest closure risk: ",
                 "- report gate verdict: blocked until report_gate.py says otherwise",
                "",
                "## Asset Layer Summary",
                "- inventory coverage: ",
                "- permission matrix highlights: ",
                "- page / function coverage: ",
                "",
                "## Findings",
                "- ",
                "",
                "## Evidence Index",
                "- ",
                "",
            ]
        )
        + "\n",
    )
    write_json(Path(manifest["files"]["manifest"]), manifest)


def main() -> int:
    parser = argparse.ArgumentParser(description="Initialize a deterministic clown21 run workspace.")
    parser.add_argument("--target", required=True, help="Target URL, host, IP, or scope label.")
    parser.add_argument(
        "--base-dir",
        default="artifacts",
        help="Base directory for generated run artifacts. Default: ./artifacts",
    )
    parser.add_argument("--label", default="", help="Optional label appended to the run id.")
    parser.add_argument("--run-id", default="", help="Explicit run id override.")
    parser.add_argument(
        "--engagement-profile",
        choices=PROFILE_NAMES,
        default=DEFAULT_PROFILE_NAME,
        help=f"Initial engagement profile. Default: {DEFAULT_PROFILE_NAME}",
    )
    args = parser.parse_args()

    base_dir = Path(args.base_dir).expanduser().resolve()
    label = slugify(args.label, fallback="") if args.label else ""
    run_id = args.run_id.strip() or f"{datetime.now().strftime('%Y%m%d-%H%M%S')}-{target_label(args.target)}"
    if label:
        run_id = f"{run_id}-{label}"

    run_dir = base_dir / run_id
    manifest = build_manifest(args.target, run_id, run_dir)
    manifest["engagement_profile"] = args.engagement_profile
    create_scaffold(manifest)
    print(json.dumps(manifest, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
