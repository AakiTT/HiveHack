#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path


def safer_alternatives(category: str, verdict: str, reasons: list[str]) -> list[str]:
    alternatives = []
    if any("scope" in reason.lower() for reason in reasons):
        alternatives.append("回到当前跳转、运行时请求、认证参数或响应，保留该 host/service 是直接依赖的来源证据。")
    if any("ban" in reason.lower() or "cooldown" in reason.lower() or "passive-only" in reason.lower() for reason in reasons):
        alternatives.append("先回 ban_guard.py，切到 passive-only / cooldown 逻辑，不继续主动请求。")
    if any("browser" in reason.lower() or "playwright" in reason.lower() for reason in reasons):
        alternatives.append("先保证 browser MCP 连通，再做需要浏览器上下文的验证。")
    if category in {"bola", "idor", "object-auth", "export"}:
        alternatives.append("先补正常对象流和单对象键，再做 single-object-diff。")
    alternatives.append("把动作缩回到一次单变量、单对象、单请求。")
    return alternatives


def main() -> int:
    parser = argparse.ArgumentParser(description="Gate an active validation step before it becomes noisy or sloppy.")
    parser.add_argument("--hypothesis", default="")
    parser.add_argument("--category", default="unknown")
    parser.add_argument("--phase", default="discover")
    parser.add_argument("--probe-kind", choices=["browser-observe", "single-request", "single-param-diff", "single-object-diff", "batch-enum", "heavy-scan", "multi-step-exploit"], required=True)
    parser.add_argument("--action-noise", choices=["low", "medium", "high"], default="low")
    parser.add_argument("--variable-count", type=int, default=1)
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--based-on-count", type=int, default=1)
    parser.add_argument("--unknown-count", type=int, default=0)
    parser.add_argument("--scope-state", choices=["in-scope", "auto-attached", "direct-dependency", "out-of-scope"], default="in-scope")
    parser.add_argument("--ban-mode", choices=["normal", "caution", "passive-only", "cooldown"], default="normal")
    parser.add_argument("--evidence-level", choices=["none", "partial", "full"], default="partial")
    parser.add_argument("--object-reference", choices=["yes", "no", "unknown"], default="unknown")
    parser.add_argument("--requires-browser", choices=["yes", "no"], default="no")
    parser.add_argument("--playwright-connected", choices=["yes", "no", "unknown"], default="unknown")
    parser.add_argument("--finding-disposition", choices=["unknown", "observation", "lead", "validate-impact", "advance"], default="unknown")
    parser.add_argument("--output", default="")
    args = parser.parse_args()

    reasons = []
    verdict = "allow"

    if args.scope_state == "out-of-scope":
        verdict = "block"
        reasons.append(f"scope-state={args.scope_state}，当前不适合继续主动验证。")

    if args.ban_mode in {"passive-only", "cooldown"}:
        verdict = "block"
        reasons.append(f"ban-mode={args.ban_mode}，当前应该停主动请求。")
    elif args.ban_mode == "caution" and args.action_noise != "low" and verdict != "block":
        verdict = "reduce-scope"
        reasons.append("当前在 caution，只允许 low-noise 动作。")

    if args.finding_disposition == "observation":
        verdict = "block"
        reasons.append("finding_gate 已把当前线索判成 observation，不继续深挖。")

    if args.based_on_count < 1:
        verdict = "block"
        reasons.append("还没有足够 observation 支撑这个动作。")

    if args.variable_count > 1:
        verdict = "block"
        reasons.append("一次改了多个变量，不符合单变量验证原则。")

    if args.batch_size > 1 and args.evidence_level != "full":
        verdict = "block"
        reasons.append("没有 full 证据前，不允许进入批量化。")

    if args.probe_kind in {"batch-enum", "heavy-scan", "multi-step-exploit"} and args.evidence_level in {"none", "partial"} and verdict != "block":
        verdict = "reduce-scope"
        reasons.append("当前证据不足以支持重型或多步验证。")

    if args.category in {"bola", "idor", "object-auth", "export"} and args.object_reference != "yes":
        verdict = "block"
        reasons.append("对象边界还没确认，不进入对象越权主线。")

    if args.requires_browser == "yes" and args.playwright_connected != "yes":
        verdict = "block"
        reasons.append("当前动作需要浏览器上下文，但 playwright 未确认连通。")

    if args.unknown_count >= 4 and args.action_noise != "low" and verdict == "allow":
        verdict = "reduce-scope"
        reasons.append("未知点太多，应该先缩回到最小低噪声探针。")

    if not reasons:
        reasons.append("当前动作符合单步、单变量、低噪声验证条件。")

    result = {
        "hypothesis": args.hypothesis,
        "category": args.category,
        "phase": args.phase,
        "probe_kind": args.probe_kind,
        "verdict": verdict,
        "reasons": reasons,
        "safer_alternatives": safer_alternatives(args.category, verdict, reasons),
        "should_block": verdict != "allow",
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if verdict == "allow" else 1


if __name__ == "__main__":
    raise SystemExit(main())
