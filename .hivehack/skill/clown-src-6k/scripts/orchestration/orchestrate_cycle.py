#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import locale
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

from branch_manager import rebuild
from portable_path import resolve_portable_path


SCRIPT_DIR = Path(__file__).resolve().parent


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def preferred_encoding() -> str:
    return locale.getpreferredencoding(False) or "utf-8"


def run_json(command: list[str]) -> dict:
    proc = subprocess.run(
        command,
        capture_output=True,
        text=True,
        encoding=preferred_encoding(),
        errors="replace",
    )
    if proc.returncode != 0 and not proc.stdout.strip():
        raise SystemExit(proc.stderr.strip() or f"command failed: {' '.join(command)}")
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise SystemExit(f"invalid JSON from {' '.join(command)}: {exc}") from exc


def load_json(path: Path) -> dict:
    if not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def count_jsonl_rows(path: Path) -> int:
    if not path.exists():
        return 0
    return sum(1 for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip())


def append_unique(items: list[str], value: str) -> None:
    cleaned = (value or "").strip()
    if cleaned and cleaned not in items:
        items.append(cleaned)


def flatten_signals(signals: list[str]) -> list[str]:
    flat: list[str] = []
    for signal in signals:
        flat.extend(["--signal", signal])
    return flat


def update_branch_outcome(path: Path, name: str, outcome: str, reason: str) -> dict:
    """Persist a small, replayable outcome instead of relying on chat history."""
    if not name.strip() or not path.exists():
        return {}
    state = load_json(path)
    branch = next((item for item in state.get("branches", []) if item.get("name") == name), None)
    if not branch:
        return {"branch_name": name, "outcome": outcome, "ignored": "branch-not-found"}

    branch["last_outcome"] = outcome
    branch["last_failure_reason"] = reason.strip()[:480]
    branch["last_updated"] = utc_now()
    if outcome == "progress":
        branch["consecutive_failures"] = 0
    elif outcome in {"no-progress", "ui-blocked", "scope-blocked"}:
        branch["consecutive_failures"] = int(branch.get("consecutive_failures", 0) or 0) + 1
        branch["stall_count"] = int(branch.get("stall_count", 0) or 0) + 1
        if outcome == "ui-blocked":
            branch["ui_failure_count"] = int(branch.get("ui_failure_count", 0) or 0) + 1
            if branch["ui_failure_count"] >= 2:
                branch["stall_count"] = max(int(branch["stall_count"]), 3)
                branch["freeze_reason"] = "two consecutive UI/browser failures; switch execution surface"
        if outcome == "scope-blocked":
            branch["stall_count"] = max(int(branch["stall_count"]), 3)
            branch["freeze_reason"] = "scope gate blocked this branch"

    rebuild(state, activate_top=2, min_active_score=2.8)
    write_json(path, state)
    return {
        "branch_name": name,
        "outcome": outcome,
        "status": branch.get("status", "unknown"),
        "stall_count": branch.get("stall_count", 0),
        "consecutive_failures": branch.get("consecutive_failures", 0),
        "ui_failure_count": branch.get("ui_failure_count", 0),
    }


def compact_checkpoint(branch_state: dict, required_next_steps: list[str], args: argparse.Namespace) -> dict:
    def branch_view(item: dict) -> dict:
        return {
            "name": item.get("name", ""),
            "status": item.get("status", "unknown"),
            "score": item.get("score", 0),
            "reason": str(item.get("reason", ""))[:240],
            "freeze_reason": str(item.get("freeze_reason", ""))[:240],
        }

    frozen = [branch_view(item) for item in branch_state.get("branches", []) if item.get("status") == "frozen"]
    return {
        "schema_version": "clown21-context-checkpoint-v1",
        "generated_at": utc_now(),
        "current_branch": args.branch_name,
        "current_outcome": args.branch_outcome,
        "top_branches": [branch_view(item) for item in (branch_state.get("top_branches") or [])[:3]],
        "frozen_branches": frozen[:4],
        "next_steps": required_next_steps[:4],
        "story": args.current_story.strip()[:600],
        "claim": args.current_claim.strip()[:600],
        "raw_evidence_rule": "Read raw artifacts only when the next probe requires them; do not paste artifact bodies into the session.",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Run the mandatory clown21 cycle gates and persist continue/stop state.")
    parser.add_argument("--manifest", required=True)
    parser.add_argument("--target", required=True)
    parser.add_argument("--phase", default="discover")
    parser.add_argument("--signal", action="append", default=[])
    parser.add_argument("--probe-kind", default="single-request")
    parser.add_argument("--action-noise", default="low")
    parser.add_argument("--variable-count", type=int, default=1)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--based-on-count", type=int, default=1)
    parser.add_argument("--unknown-count", type=int, default=0)
    parser.add_argument("--scope-state", default="in-scope")
    parser.add_argument("--ban-mode", default="normal")
    parser.add_argument("--evidence-level", default="partial")
    parser.add_argument("--object-reference", default="unknown")
    parser.add_argument("--requires-browser", default="no")
    parser.add_argument("--playwright-connected", default="unknown")
    parser.add_argument("--finding-signal", default="")
    parser.add_argument("--known-creds", default="unknown")
    parser.add_argument("--actor-scope", default="unknown")
    parser.add_argument("--cross-account", default="unknown")
    parser.add_argument("--data-sensitivity", default="unknown")
    parser.add_argument("--exploit-effect", default="unknown")
    parser.add_argument("--persistence", default="unknown")
    parser.add_argument("--current-story", default="")
    parser.add_argument("--current-claim", default="")
    parser.add_argument("--activity-kind", choices=["auto", "passive-support", "active-probe", "active-validation", "cleanup"], default="auto")
    parser.add_argument("--probe-goal", default="")
    parser.add_argument("--negative-control", choices=["planned", "completed", "not-applicable", "unknown"], default="unknown")
    parser.add_argument("--artifact-path", default="")
    parser.add_argument("--branch-name", default="")
    parser.add_argument("--branch-outcome", choices=["unknown", "progress", "no-progress", "ui-blocked", "scope-blocked", "completed"], default="unknown")
    parser.add_argument("--failure-reason", default="")
    parser.add_argument("--active-probe-count", type=int, default=0)
    parser.add_argument("--active-validation-count", type=int, default=0)
    parser.add_argument("--passive-support-count", type=int, default=0)
    parser.add_argument("--passive-streak", type=int, default=0)
    parser.add_argument("--active-ratio", type=float, default=0.0)
    parser.add_argument("--max-passive-streak", type=int, default=2)
    parser.add_argument("--target-active-ratio", type=float, default=0.65)
    parser.add_argument("--timebox-expired", choices=["yes", "no"], default="no")
    args = parser.parse_args()

    manifest_path = resolve_portable_path(args.manifest)
    if not manifest_path:
        raise SystemExit("manifest path is required")
    manifest = load_json(manifest_path)
    files = manifest.get("files", {})

    manifest_base = manifest_path.parent
    plan_path = resolve_portable_path(files["playbook_plan_json"], base=manifest_base)
    branch_state_path = resolve_portable_path(files["branch_state_json"], base=manifest_base)
    decisions_path = resolve_portable_path(files["decisions_jsonl"], base=manifest_base)
    observations_path = resolve_portable_path(files["observations_jsonl"], base=manifest_base)
    findings_path = resolve_portable_path(files["findings_jsonl"], base=manifest_base)
    assumption_checks_path = resolve_portable_path(files["assumption_checks_jsonl"], base=manifest_base)
    closure_checks_path = resolve_portable_path(files["closure_checks_jsonl"], base=manifest_base)
    continue_state_path = resolve_portable_path(files["continue_state_json"], base=manifest_base)
    summary_path = resolve_portable_path(files["summary_json"], base=manifest_base)

    run_json(
        [
            sys.executable,
            str(SCRIPT_DIR / "select_playbook.py"),
            "--target",
            args.target,
            "--phase",
            args.phase,
            "--plan-output",
            str(plan_path),
            "--branch-state",
            str(branch_state_path),
            *flatten_signals(args.signal),
        ]
    )

    branch_outcome = update_branch_outcome(branch_state_path, args.branch_name, args.branch_outcome, args.failure_reason)
    branch_state = load_json(branch_state_path)

    finding_gate = run_json(
        [
            sys.executable,
            str(SCRIPT_DIR / "finding_gate.py"),
            "--signal",
            args.finding_signal or "routing-cycle",
            "--known-creds",
            args.known_creds,
            "--actor-scope",
            args.actor_scope,
            "--cross-account",
            args.cross_account,
            "--data-sensitivity",
            args.data_sensitivity,
            "--exploit-effect",
            args.exploit_effect,
            "--persistence",
            args.persistence,
            "--evidence-level",
            args.evidence_level,
        ]
    )

    minimal_verify_proc = subprocess.run(
        [
            sys.executable,
            str(SCRIPT_DIR / "minimal_verify_gate.py"),
            "--hypothesis",
            args.current_story or args.finding_signal or "routing-cycle",
            "--category",
            "unknown",
            "--phase",
            args.phase,
            "--probe-kind",
            args.probe_kind,
            "--action-noise",
            args.action_noise,
            "--variable-count",
            str(args.variable_count),
            "--batch-size",
            str(args.batch_size),
            "--based-on-count",
            str(args.based_on_count),
            "--unknown-count",
            str(args.unknown_count),
            "--scope-state",
            args.scope_state,
            "--ban-mode",
            args.ban_mode,
            "--evidence-level",
            args.evidence_level,
            "--object-reference",
            args.object_reference,
            "--requires-browser",
            args.requires_browser,
            "--playwright-connected",
            args.playwright_connected,
            "--finding-disposition",
            finding_gate.get("disposition", "unknown"),
        ],
        capture_output=True,
        text=True,
        encoding=preferred_encoding(),
        errors="replace",
    )
    if not minimal_verify_proc.stdout.strip():
        raise SystemExit(minimal_verify_proc.stderr.strip() or "minimal_verify_gate returned no output")
    minimal_verify = json.loads(minimal_verify_proc.stdout)

    assumption_check = run_json(
        [
            sys.executable,
            str(SCRIPT_DIR / "assumption_breaker.py"),
            "--branch-state",
            str(branch_state_path),
            "--playbook-plan",
            str(plan_path),
            "--observations",
            str(observations_path),
            "--current-story",
            args.current_story,
            "--phase",
            args.phase,
            "--output",
            str(assumption_checks_path),
        ]
    )

    closure_check = run_json(
        [
            sys.executable,
            str(SCRIPT_DIR / "false_closure_guard.py"),
            "--branch-state",
            str(branch_state_path),
            "--playbook-plan",
            str(plan_path),
            "--findings",
            str(findings_path),
            "--observations",
            str(observations_path),
            "--decisions",
            str(decisions_path),
            "--current-claim",
            args.current_claim,
            "--phase",
            args.phase,
            "--output",
            str(closure_checks_path),
        ]
    )

    continue_state = load_json(continue_state_path)
    stop_reasons: list[str] = []
    required_next_steps: list[str] = []

    if finding_gate.get("disposition") == "observation":
        append_unique(stop_reasons, "finding_gate downgraded the current lead to observation.")
    if minimal_verify.get("should_block"):
        for reason in minimal_verify.get("reasons", []):
            append_unique(stop_reasons, reason)
    if closure_check.get("should_reframe"):
        for step in closure_check.get("required_before_done", []):
            append_unique(required_next_steps, step)
    if assumption_check.get("anchor_risk") not in {"low", "none", "unknown"}:
        for step in assumption_check.get("recommended_actions", []):
            append_unique(required_next_steps, step)
    if count_jsonl_rows(decisions_path) < 1:
        append_unique(required_next_steps, "Add at least one hypothesis decision before further validation.")

    if finding_gate.get("disposition") == "validate-impact":
        append_unique(required_next_steps, "Validate cross-user, cross-object, or state-changing impact before escalating this lead.")
    if closure_check.get("closure_risk", "unknown") not in {"low", "none"}:
        append_unique(required_next_steps, "Run at least one more non-stalled branch or complete a reframe before claiming closure.")
    if args.current_story and not args.current_claim:
        append_unique(required_next_steps, "Write the current closure claim explicitly before attempting to stop.")

    active_action_total = args.active_probe_count + args.active_validation_count
    measured_action_total = active_action_total + args.passive_support_count
    artifact_path = resolve_portable_path(args.artifact_path, base=manifest_base) if args.artifact_path else None
    if args.passive_streak >= args.max_passive_streak:
        append_unique(
            required_next_steps,
            "Passive-support budget is exhausted. The next target interaction must be a hypothesis-driven active probe or active validation, not more local reading or narration.",
        )
    if measured_action_total >= 3 and args.active_ratio < args.target_active_ratio:
        append_unique(
            required_next_steps,
            f"Active execution ratio is {args.active_ratio:.0%}, below the {args.target_active_ratio:.0%} target. Spend the next action on the highest-value validation branch.",
        )
    if count_jsonl_rows(observations_path) > 0 and active_action_total == 0:
        append_unique(
            required_next_steps,
            "A baseline already exists. Convert the highest-value branch into an active baseline/variant/negative-control probe now.",
        )
    if args.activity_kind in {"active-probe", "active-validation"} and not args.probe_goal.strip():
        append_unique(required_next_steps, "Record the boundary and expected decisive signal for the active probe.")
    if args.activity_kind in {"active-probe", "active-validation"} and (not artifact_path or not artifact_path.is_file()):
        append_unique(required_next_steps, "Persist the complete raw request and response for the active probe under the run evidence directory.")
    if args.activity_kind == "active-validation" and args.negative_control == "unknown":
        append_unique(required_next_steps, "Run or explicitly plan a negative control for the active validation.")
    if branch_outcome.get("status") == "frozen":
        append_unique(required_next_steps, "The current branch is frozen. Switch to a non-UI or non-stalled branch; do not retry the same failure layer without new evidence.")

    timebox_is_expired = args.timebox_expired == "yes"
    if timebox_is_expired:
        append_unique(stop_reasons, "The configured execution timebox expired; preserve an incomplete result instead of extending scope or manufacturing closure evidence.")

    continue_verdict = "stop" if timebox_is_expired or (stop_reasons and not required_next_steps) else "continue"
    execution_policy = {
        "mode": "active-led",
        "passive_role": "support-only",
        "max_passive_streak": args.max_passive_streak,
        "target_active_ratio": args.target_active_ratio,
        "next_action_class": "active-validation"
        if args.passive_streak >= args.max_passive_streak or (measured_action_total >= 3 and args.active_ratio < args.target_active_ratio)
        else "highest-value-branch",
    }
    execution_metrics = {
        "active_probe_count": args.active_probe_count,
        "active_validation_count": args.active_validation_count,
        "passive_support_count": args.passive_support_count,
        "passive_streak": args.passive_streak,
        "active_ratio": args.active_ratio,
        "last_activity_kind": args.activity_kind,
        "last_probe_goal": args.probe_goal,
        "last_negative_control": args.negative_control,
        "last_artifact_path": args.artifact_path,
    }
    continue_state.update(
        {
            "updated_at": utc_now(),
            "phase": args.phase,
            "continue_verdict": continue_verdict,
            "next_agent": "executor",
            "report_agent_allowed": False,
            "report_ready": False,
            "report_verdict": "blocked",
            "stop_reasons": stop_reasons,
            "required_next_steps": required_next_steps,
            "completion_status": "timebox-expired" if timebox_is_expired else "running",
            "execution_policy": execution_policy,
            "execution_metrics": execution_metrics,
            "context_checkpoint": compact_checkpoint(branch_state, required_next_steps, args),
            "guard_inputs": {
                "closure_risk": closure_check.get("closure_risk", "unknown"),
                "anchor_risk": assumption_check.get("anchor_risk", "unknown"),
                "finding_disposition": finding_gate.get("disposition", "unknown"),
                "ban_mode": args.ban_mode,
            },
            "report_blockers": [
                "Execution advanced after the previous report state. Run report_gate.py again before any report agent is allowed."
            ],
        }
    )
    write_json(continue_state_path, continue_state)

    subprocess.run(
        [
            sys.executable,
            str(SCRIPT_DIR / "summary_builder.py"),
            "--output",
            str(summary_path),
            "--manifest",
            str(manifest_path),
        ],
        check=True,
        capture_output=True,
        text=True,
        encoding=preferred_encoding(),
        errors="replace",
    )

    result = {
        "checked_at": utc_now(),
        "continue_verdict": continue_verdict,
        "stop_reasons": continue_state["stop_reasons"],
        "required_next_steps": continue_state["required_next_steps"],
        "next_agent": continue_state["next_agent"],
        "report_agent_allowed": continue_state["report_agent_allowed"],
        "finding_gate": finding_gate,
        "minimal_verify_gate": minimal_verify,
        "assumption_check": assumption_check,
            "closure_check": closure_check,
            "execution_policy": execution_policy,
            "execution_metrics": execution_metrics,
            "completion_status": continue_state["completion_status"],
            "continue_state_path": str(continue_state_path),
            "branch_outcome": branch_outcome,
            "context_checkpoint": continue_state["context_checkpoint"],
        "summary_path": str(summary_path),
    }
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
