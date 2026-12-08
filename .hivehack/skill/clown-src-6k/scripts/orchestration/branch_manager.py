#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


MAX_CANDIDATE_BRANCHES = 4


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_state(path: Path) -> dict:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "updated_at": utc_now(),
        "target": "",
        "phase": "",
        "branches": [],
        "top_branches": [],
        "deprioritized_branches": [],
        "reframe_required": False,
    }


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def parse_branch(raw: str) -> dict:
    parts = raw.split("|")
    if len(parts) < 7:
        raise ValueError(
            "Invalid --branch format. Use name|shape|evidence|impact|noise|novelty|stall|reason(optional)"
        )
    name, shape, evidence, impact, noise, novelty, stall, *rest = parts
    reason = rest[0] if rest else ""
    return {
        "name": name.strip(),
        "shape": shape.strip(),
        "evidence_score": float(evidence),
        "impact_ceiling": float(impact),
        "noise_cost": float(noise),
        "novelty": float(novelty),
        "stall_count": int(stall),
        "reason": reason.strip(),
    }


def score_branch(branch: dict) -> float:
    return round(
        branch["evidence_score"] * 0.35
        + branch["impact_ceiling"] * 0.35
        + branch["novelty"] * 0.20
        - branch["noise_cost"] * 0.15
        - branch["stall_count"] * 0.25,
        2,
    )


def classify(branch: dict) -> str:
    if branch["stall_count"] >= 3:
        return "frozen"
    if branch["stall_count"] >= 2:
        return "deprioritized"
    return "candidate"


def rebuild(state: dict, activate_top: int, min_active_score: float) -> dict:
    for branch in state["branches"]:
        branch["score"] = score_branch(branch)
        branch["status"] = classify(branch)

    active_pool = [branch for branch in state["branches"] if branch["status"] == "candidate"]
    active_pool.sort(key=lambda item: item["score"], reverse=True)
    top = active_pool[: max(1, activate_top)]
    for index, branch in enumerate(top, 1):
        branch["status"] = "active"
        branch["priority"] = index

    deprioritized = []
    for branch in state["branches"]:
        if branch not in top:
            branch.setdefault("priority", 0)
            if branch["status"] == "candidate":
                branch["status"] = "queued"
            if branch["status"] in {"queued", "deprioritized", "frozen"}:
                deprioritized.append(branch)

    state["branches"].sort(key=lambda item: item["score"], reverse=True)
    state["top_branches"] = top
    state["deprioritized_branches"] = deprioritized
    state["reframe_required"] = not top or all(item["score"] < min_active_score for item in top) or all(
        item["stall_count"] >= 2 for item in top
    )
    state["updated_at"] = utc_now()
    return state


def cmd_propose(args) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path)
    if args.target:
        state["target"] = args.target
    if args.phase:
        state["phase"] = args.phase
    branches = [parse_branch(raw) for raw in args.branch]
    if len(branches) > MAX_CANDIDATE_BRANCHES:
        raise ValueError(f"candidate branch budget exceeded: {len(branches)} proposed, maximum is {MAX_CANDIDATE_BRANCHES}")
    names = [branch["name"] for branch in branches]
    if len(names) != len(set(names)):
        raise ValueError("candidate branch names must be unique")
    state["branches"] = branches
    state = rebuild(state, activate_top=args.activate_top, min_active_score=args.min_active_score)
    save_state(state_path, state)
    print(json.dumps(state, indent=2, ensure_ascii=False))
    return 0


def cmd_update(args) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path)
    found = False
    for branch in state["branches"]:
        if branch["name"] != args.name:
            continue
        found = True
        if args.evidence is not None:
            branch["evidence_score"] = args.evidence
        if args.impact is not None:
            branch["impact_ceiling"] = args.impact
        if args.noise is not None:
            branch["noise_cost"] = args.noise
        if args.novelty is not None:
            branch["novelty"] = args.novelty
        if args.stall_delta:
            branch["stall_count"] = max(0, branch["stall_count"] + args.stall_delta)
        if args.reason:
            branch["reason"] = args.reason
        break
    if not found:
        print(json.dumps({"error": f"branch not found: {args.name}"}, ensure_ascii=False))
        return 1

    state = rebuild(state, activate_top=args.activate_top, min_active_score=args.min_active_score)
    save_state(state_path, state)
    print(json.dumps(state, indent=2, ensure_ascii=False))
    return 0


def cmd_summary(args) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path)
    print(json.dumps(state, indent=2, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Manage candidate branches so the agent does not tunnel into one line.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    propose = subparsers.add_parser("propose", help="Create or replace a branch set")
    propose.add_argument("--state", required=True)
    propose.add_argument("--target", default="")
    propose.add_argument("--phase", default="")
    propose.add_argument("--branch", action="append", required=True, help="name|shape|evidence|impact|noise|novelty|stall|reason(optional)")
    propose.add_argument("--activate-top", type=int, default=2)
    propose.add_argument("--min-active-score", type=float, default=2.5)

    update = subparsers.add_parser("update", help="Update one branch score or stall count")
    update.add_argument("--state", required=True)
    update.add_argument("--name", required=True)
    update.add_argument("--evidence", type=float)
    update.add_argument("--impact", type=float)
    update.add_argument("--noise", type=float)
    update.add_argument("--novelty", type=float)
    update.add_argument("--stall-delta", type=int, default=0)
    update.add_argument("--reason", default="")
    update.add_argument("--activate-top", type=int, default=2)
    update.add_argument("--min-active-score", type=float, default=2.5)

    summary = subparsers.add_parser("summary", help="Show current branch state")
    summary.add_argument("--state", required=True)

    args = parser.parse_args()
    if args.command == "propose":
        return cmd_propose(args)
    if args.command == "update":
        return cmd_update(args)
    return cmd_summary(args)


if __name__ == "__main__":
    raise SystemExit(main())
