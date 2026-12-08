#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


CLOSURE_PHRASES = [
    "差不多",
    "测完",
    "没东西了",
    "没洞了",
    "只能上0day",
    "只能上 0day",
    "覆盖率",
    "95%",
    "可以收工",
    "就这样",
]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json(path: str) -> dict:
    if not path:
        return {}
    file_path = Path(path).expanduser().resolve()
    if not file_path.exists():
        return {}
    return json.loads(file_path.read_text(encoding="utf-8"))


def load_jsonl(path: str) -> list[dict]:
    if not path:
        return []
    file_path = Path(path).expanduser().resolve()
    if not file_path.exists():
        return []
    rows: list[dict] = []
    for line in file_path.read_text(encoding="utf-8-sig").splitlines():
        line = line.strip()
        if not line:
            continue
        rows.append(json.loads(line))
    return rows


def write_result(path: str, result: dict) -> None:
    if not path:
        return
    file_path = Path(path).expanduser().resolve()
    file_path.parent.mkdir(parents=True, exist_ok=True)
    if file_path.suffix.lower() == ".jsonl":
        with file_path.open("a", encoding="utf-8") as handle:
            handle.write(json.dumps(result, ensure_ascii=False) + "\n")
        return
    file_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def add_flag(flags: list[dict], scorebox: list[float], flag_id: str, severity: str, reason: str, evidence: dict | None = None) -> None:
    weights = {"low": 0.8, "medium": 1.6, "high": 2.8}
    flags.append(
        {
            "id": flag_id,
            "severity": severity,
            "reason": reason,
            "evidence": evidence or {},
        }
    )
    scorebox[0] += weights.get(severity, 1.0)


def risk_level(score: float) -> str:
    if score >= 4.8:
        return "high"
    if score >= 1.6:
        return "medium"
    return "low"


def severity_counter(findings: list[dict]) -> Counter:
    normalized = [(item.get("severity") or "unknown").lower() for item in findings]
    return Counter(normalized)


def unique_shapes(branch_state: dict) -> tuple[set[str], set[str]]:
    active = {branch.get("shape", "") for branch in (branch_state.get("top_branches") or []) if branch.get("shape")}
    queued = {
        branch.get("shape", "")
        for branch in (branch_state.get("deprioritized_branches") or [])
        if branch.get("shape") and branch.get("shape") != "anti-pattern"
    }
    return active, queued


def main() -> int:
    parser = argparse.ArgumentParser(description="Guard against fake closure and premature 'done' claims.")
    parser.add_argument("--branch-state", default="", help="Path to notes/branch-state.json")
    parser.add_argument("--playbook-plan", default="", help="Optional notes/playbook-plan.json")
    parser.add_argument("--findings", default="", help="Optional findings.jsonl")
    parser.add_argument("--observations", default="", help="Optional observations.jsonl")
    parser.add_argument("--decisions", default="", help="Optional decisions.jsonl")
    parser.add_argument("--current-claim", default="", help="Current claim such as '差不多测完了'")
    parser.add_argument("--phase", default="", help="Optional phase override")
    parser.add_argument("--output", default="", help="Optional JSON or JSONL output path")
    args = parser.parse_args()

    branch_state = load_json(args.branch_state)
    playbook_plan = load_json(args.playbook_plan)
    findings = load_jsonl(args.findings)
    observations = load_jsonl(args.observations)
    decisions = load_jsonl(args.decisions)

    phase = args.phase or branch_state.get("phase") or playbook_plan.get("phase") or ""
    flags: list[dict] = []
    scorebox = [0.0]
    claim = args.current_claim.strip()
    severities = severity_counter(findings)
    evidence_backed = [item for item in findings if item.get("raw_artifact_path")]
    active_branches = branch_state.get("top_branches") or []
    active_shapes, queued_shapes = unique_shapes(branch_state)

    if claim and any(phrase in claim for phrase in CLOSURE_PHRASES):
        add_flag(
            flags,
            scorebox,
            "closure-language-detected",
            "medium",
            "当前已经出现收工/覆盖率/只差 0day 之类的闭环语言。",
            {"claim": claim},
        )

    if not findings and claim:
        add_flag(
            flags,
            scorebox,
            "no-findings-but-claiming-closure",
            "high",
            "还没有 findings，却已经接近收口语言，属于典型假闭环。",
            {"claim": claim},
        )

    if branch_state.get("reframe_required"):
        add_flag(
            flags,
            scorebox,
            "reframe-still-required",
            "high",
            "branch-state 还要求 reframe，此时谈结束通常不成立。",
            {"reframe_required": True},
        )

    if len(active_branches) <= 1 and queued_shapes and any(shape not in active_shapes for shape in queued_shapes):
        add_flag(
            flags,
            scorebox,
            "unexplored-alternate-shapes",
            "medium",
            "还有不同 shape 的替代分支没有真正展开，当前完成感可能过早。",
            {"active_shapes": sorted(active_shapes), "queued_shapes": sorted(queued_shapes)},
        )

    if len(observations) < 2 and phase in {"discover", "exploit", "report"}:
        add_flag(
            flags,
            scorebox,
            "too-few-observations",
            "medium",
            "当前 observation 很少，还不足以支持收敛判断。",
            {"observation_count": len(observations)},
        )

    if len(decisions) < 1 and phase in {"discover", "exploit", "report"}:
        add_flag(
            flags,
            scorebox,
            "missing-decision-trace",
            "low",
            "缺少 decision trace，很难证明为什么当前可以收口。",
            {"decision_count": len(decisions)},
        )

    if findings and not evidence_backed:
        add_flag(
            flags,
            scorebox,
            "findings-without-artifacts",
            "medium",
            "有 findings 但没有原始证据路径，容易出现纸面闭环。",
            {"finding_count": len(findings)},
        )

    if findings and severities.get("info", 0) == len(findings) and claim:
        add_flag(
            flags,
            scorebox,
            "only-info-findings",
            "medium",
            "当前只有 info 级线索，却已经接近结束语言，可能只是还没切对主线。",
            {"severities": dict(severities)},
        )

    if any(branch.get("stall_count", 0) >= 2 for branch in active_branches):
        add_flag(
            flags,
            scorebox,
            "active-branch-stalled",
            "medium",
            "当前 active branch 已经显著停滞，此时更像该 reframe，而不是该收工。",
            {"stalls": {branch.get('name', ''): branch.get('stall_count', 0) for branch in active_branches}},
        )

    level = risk_level(scorebox[0])
    should_reframe = branch_state.get("reframe_required", False) or any(
        flag["id"] in {"unexplored-alternate-shapes", "active-branch-stalled"} for flag in flags
    )

    missing_proof: list[str] = []
    if not findings and not observations:
        missing_proof.append("至少要把当前高价值 observation 标准化为 findings 或明确写明仍只有线索。")
    if findings and not evidence_backed:
        missing_proof.append("至少为每个候选 finding 补一条 raw_artifact_path。")
    if len(observations) < 2:
        missing_proof.append("至少补足基础 observation，再判断是否真的没有线索。")
    if len(decisions) < 1:
        missing_proof.append("至少记录一次为什么选当前主线、为什么不选另一条。")
    if queued_shapes and any(shape not in active_shapes for shape in queued_shapes):
        missing_proof.append("至少展开一条不同 shape 的分支做最小探针。")
    if branch_state.get("reframe_required"):
        missing_proof.append("先完成一次 reframe，再讨论是否结束当前 phase。")

    required_before_done = list(dict.fromkeys(missing_proof))
    can_exit = level == "low" and not should_reframe and not required_before_done
    result = {
        "checked_at": utc_now(),
        "phase": phase,
        "closure_risk": level,
        "can_exit": can_exit,
        "should_reframe": should_reframe,
        "current_claim": claim,
        "closure_flags": flags,
        "findings_count": len(findings),
        "observation_count": len(observations),
        "decision_count": len(decisions),
        "severity_distribution": dict(severities),
        "missing_proof": required_before_done,
        "required_before_done": required_before_done,
        "summary": (
            "当前可以收口。"
            if can_exit
            else "当前更像假闭环风险，应先补证据、补分支或 reframe。"
        ),
    }
    write_result(args.output, result)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
