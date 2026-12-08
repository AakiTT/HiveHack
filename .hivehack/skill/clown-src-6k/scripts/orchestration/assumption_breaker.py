#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


ANCHOR_TOKEN_FAMILIES = {
    "login-gateway": {"cas", "sso", "oauth", "saml", "login", "ticket", "execution", "jwt"},
    "vpn-proxy": {"webvpn", "vpn", "proxy", "gateway"},
    "spa-shell": {"spa", "react", "vue", "angular", "main.js", "chunk"},
    "file-flow": {"upload", "download", "file", "attachment", "preview", "export"},
    "approval-workflow": {"approve", "review", "workflow", "audit", "process"},
    "list-detail-crud": {"api", "detail", "list", "profile", "userid", "taskid", "orderid"},
}

EXCLUSIVITY_PHRASES = [
    "别的不用看了",
    "就这条线",
    "就是这个",
    "典型",
    "不用再看",
    "没必要看别的",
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
    if score >= 4.5:
        return "high"
    if score >= 2.0:
        return "medium"
    return "low"


def active_branches(branch_state: dict) -> list[dict]:
    top = branch_state.get("top_branches") or []
    if top:
        return top
    return [branch for branch in branch_state.get("branches", []) if branch.get("status") == "active"]


def queued_branches(branch_state: dict) -> list[dict]:
    queued = branch_state.get("deprioritized_branches") or []
    if queued:
        return queued
    return [branch for branch in branch_state.get("branches", []) if branch.get("status") in {"queued", "deprioritized", "frozen"}]


def infer_story_anchor_mismatches(current_story: str, shapes: list[str], signals: list[str]) -> list[dict]:
    lowered = current_story.lower()
    supported = set(shapes) | set(signals)
    mismatches: list[dict] = []
    for family, tokens in ANCHOR_TOKEN_FAMILIES.items():
        matched = sorted(token for token in tokens if token in lowered)
        if not matched:
            continue
        if family in supported or any(token in supported for token in matched):
            continue
        mismatches.append(
            {
                "family": family,
                "tokens": matched,
                "reason": f"当前叙事明显带有 {family} 口音，但现场 shape/signals 并未支持。",
            }
        )
    return mismatches


def build_alternate_frames(active: list[dict], queued: list[dict]) -> list[dict]:
    active_shapes = {branch.get("shape", "") for branch in active}
    seen = set()
    frames: list[dict] = []
    for branch in sorted(queued, key=lambda item: item.get("score", 0), reverse=True):
        shape = branch.get("shape", "")
        if not shape or shape in seen or shape in active_shapes or shape == "anti-pattern":
            continue
        seen.add(shape)
        frames.append(
            {
                "shape": shape,
                "candidate_branch": branch.get("name", ""),
                "score": branch.get("score", 0),
                "reason": branch.get("reason", ""),
            }
        )
        if len(frames) >= 4:
            break
    return frames


def recommended_questions(surface_shape: str, alternates: list[dict]) -> list[str]:
    questions = [
        "如果完全不按当前主线思考，这个系统更像什么？",
        "当前最短的验证动作，是扩大火力，还是换一个模型？",
        "我现在是在追事实，还是在追一个熟悉故事？",
    ]
    if surface_shape == "login-gateway":
        questions.append("它是认证网关本体，还是只是通往真实业务系统的壳？")
    if surface_shape == "spa-shell":
        questions.append("我已经证实真实后端对象面了吗，还是还停留在前端壳层？")
    if surface_shape == "list-detail-crud":
        questions.append("对象边界是不是比 payload 技巧更接近真实问题？")
    if alternates:
        questions.append(f"为什么当前不先试 `{alternates[0]['shape']}` 这条替代框架？")
    return questions


def recommended_actions(reframe_required: bool, branch_state_path: str, plan_path: str) -> list[str]:
    actions = [
        "回看最近 3 条 observation，重写一句不带漏洞名的系统描述。",
        "重新确认当前主线的下一步是不是单变量、低噪声、可证伪。",
    ]
    if plan_path:
        actions.append(f"重跑 `python3 scripts/select_playbook.py ... --plan-output {plan_path}` 重新拉 shape/lanes。")
    if branch_state_path:
        actions.append(f"查看 `python3 scripts/branch_manager.py summary --state {branch_state_path}`。")
    if reframe_required:
        actions.extend(
            [
                "先暂停惯性推进，回到 `session_observer.py` 和 `unknown_surface_router.py`。",
                "至少切换一条不同 shape 的分支做最小探针。",
            ]
        )
    return actions


def main() -> int:
    parser = argparse.ArgumentParser(description="Break anchoring and force alternate models before the agent tunnels too hard.")
    parser.add_argument("--branch-state", default="", help="Path to notes/branch-state.json")
    parser.add_argument("--playbook-plan", default="", help="Path to notes/playbook-plan.json")
    parser.add_argument("--observations", default="", help="Optional observations.jsonl path")
    parser.add_argument("--current-story", default="", help="Current one-line narrative or belief")
    parser.add_argument("--active-branch", default="", help="Optional active branch name if known")
    parser.add_argument("--signal", action="append", default=[], help="Repeatable signal tokens")
    parser.add_argument("--phase", default="", help="Optional phase override")
    parser.add_argument("--output", default="", help="Optional JSON or JSONL output path")
    args = parser.parse_args()

    branch_state = load_json(args.branch_state)
    playbook_plan = load_json(args.playbook_plan)
    observations = load_jsonl(args.observations)

    phase = args.phase or branch_state.get("phase") or playbook_plan.get("phase") or ""
    shapes = [item.get("name", "") for item in (playbook_plan.get("surface_shapes") or []) if item.get("name")]
    if not shapes and playbook_plan.get("surface_shape"):
        shapes = [playbook_plan.get("surface_shape", "")]
    signals = sorted(set((playbook_plan.get("signals") or []) + [signal.strip().lower() for signal in args.signal if signal.strip()]))
    active = active_branches(branch_state)
    queued = queued_branches(branch_state)
    scorebox = [0.0]
    flags: list[dict] = []

    top_score = max((branch.get("score", 0) for branch in active), default=0)
    strong_alternates = [
        branch for branch in queued
        if branch.get("shape") != "anti-pattern" and branch.get("score", 0) >= top_score - 0.35
    ]
    alternate_frames = build_alternate_frames(active, queued)

    if len(active) <= 1:
        add_flag(
            flags,
            scorebox,
            "single-active-branch",
            "medium",
            "当前只有一条 active branch，已经接近 tunnel vision 结构。",
            {"active_count": len(active)},
        )

    if branch_state.get("reframe_required"):
        add_flag(
            flags,
            scorebox,
            "reframe-flagged",
            "high",
            "branch-state 已经明确要求 reframe。",
            {"reframe_required": True},
        )

    if strong_alternates:
        add_flag(
            flags,
            scorebox,
            "ignored-high-score-alternates",
            "medium",
            "存在分数接近主线的替代分支，但当前叙事可能只盯着一条线。",
            {"alternate_branches": [branch.get("name", "") for branch in strong_alternates[:4]]},
        )

    active_shapes = {branch.get("shape", "") for branch in active if branch.get("shape")}
    queued_shapes = {branch.get("shape", "") for branch in queued if branch.get("shape") and branch.get("shape") != "anti-pattern"}
    if len(active_shapes) == 1 and any(shape not in active_shapes for shape in queued_shapes):
        add_flag(
            flags,
            scorebox,
            "shape-monoculture",
            "medium",
            "当前 active branches 几乎都被同一种 shape 主导，但队列里存在不同系统模型。",
            {"active_shapes": sorted(active_shapes), "queued_shapes": sorted(queued_shapes)},
        )

    mismatches = infer_story_anchor_mismatches(args.current_story, shapes, signals)
    if mismatches:
        add_flag(
            flags,
            scorebox,
            "story-overfit",
            "high",
            "当前一句话故事带着旧案例口音，但 playbook plan 并未支持。",
            {"mismatches": mismatches},
        )

    if args.current_story and any(phrase in args.current_story for phrase in EXCLUSIVITY_PHRASES) and alternate_frames:
        add_flag(
            flags,
            scorebox,
            "exclusive-story-language",
            "medium",
            "当前故事已经带有排他性表达，但替代 frame 仍然存在。",
            {"alternate_shapes": [frame["shape"] for frame in alternate_frames]},
        )

    if args.current_story and len(observations) < 2:
        add_flag(
            flags,
            scorebox,
            "story-too-early",
            "low",
            "还没积累足够 observation，就已经形成稳定故事，容易早锚定。",
            {"observation_count": len(observations)},
        )

    if any(branch.get("stall_count", 0) >= 1 for branch in active):
        add_flag(
            flags,
            scorebox,
            "active-branch-stalling",
            "low",
            "当前 active branch 已出现停滞信号，应尽快考虑替代模型。",
            {"stalls": {branch.get("name", ""): branch.get("stall_count", 0) for branch in active}},
        )

    if not shapes:
        add_flag(
            flags,
            scorebox,
            "missing-surface-model",
            "medium",
            "还没有明确 surface shape，就开始稳定推进会很危险。",
            {},
        )

    level = risk_level(scorebox[0])
    reframe_required = branch_state.get("reframe_required", False) or level == "high"
    result = {
        "checked_at": utc_now(),
        "phase": phase,
        "anchor_risk": level,
        "reframe_required": reframe_required,
        "surface_shape": playbook_plan.get("surface_shape", shapes[0] if shapes else ""),
        "surface_shapes": shapes,
        "signals": signals,
        "current_story": args.current_story,
        "active_branch_hint": args.active_branch,
        "active_branches": [branch.get("name", "") for branch in active],
        "anchor_flags": flags,
        "alternate_frames": alternate_frames,
        "recommended_questions": recommended_questions(playbook_plan.get("surface_shape", ""), alternate_frames),
        "recommended_actions": recommended_actions(reframe_required, args.branch_state, args.playbook_plan),
    }
    write_result(args.output, result)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
