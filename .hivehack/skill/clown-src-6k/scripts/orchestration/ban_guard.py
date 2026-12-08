#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path


EVENT_SCORES = {
    "success": -2,
    "manual_clear": -99,
    "ip_rotated": -99,
    "connection_reset": 3,
    "tls_rst": 4,
    "waf_403": 3,
    "rate_limit": 3,
    "captcha": 2,
    "timeout": 1,
    "service_500": 1,
}

NEGATIVE_EVENTS = {"connection_reset", "tls_rst", "waf_403", "rate_limit", "captcha", "timeout", "service_500"}
SEVERE_EVENTS = {"connection_reset", "tls_rst", "waf_403", "rate_limit"}
MODES = ("normal", "caution", "passive-only", "cooldown")


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def parse_ts(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def load_state(path: Path, target: str) -> dict:
    if path.exists():
        return json.loads(path.read_text(encoding="utf-8"))
    return {
        "target": target,
        "updated_at": utc_now(),
        "mode": "normal",
        "risk_score": 0,
        "negative_streak": 0,
        "event_counts": {},
        "recent_events": [],
        "blocked_until": "",
        "notes": [],
    }


def append_recent_event(state: dict, event: str, note: str) -> None:
    state.setdefault("recent_events", []).append(
        {
            "event": event,
            "time": utc_now(),
            "note": note,
        }
    )
    state["recent_events"] = state["recent_events"][-12:]


def register_event(state: dict, event: str, note: str) -> None:
    state.setdefault("event_counts", {})
    state["event_counts"][event] = state["event_counts"].get(event, 0) + 1
    append_recent_event(state, event, note)

    if event in {"manual_clear", "ip_rotated"}:
        state["risk_score"] = 0
        state["negative_streak"] = 0
        state["blocked_until"] = ""
        return

    delta = EVENT_SCORES[event]
    if delta < 0:
        state["risk_score"] = max(0, state.get("risk_score", 0) + delta)
        state["negative_streak"] = 0
        state["blocked_until"] = ""
        return

    state["risk_score"] = min(12, state.get("risk_score", 0) + delta)
    if event in NEGATIVE_EVENTS:
        state["negative_streak"] = state.get("negative_streak", 0) + 1
    else:
        state["negative_streak"] = 0


def current_mode(state: dict, cooldown_minutes: int) -> str:
    blocked_until = state.get("blocked_until") or ""
    if blocked_until:
        try:
            now = parse_ts(utc_now())
            if parse_ts(blocked_until) > now:
                return "cooldown"
            state["blocked_until"] = ""
            state["risk_score"] = max(0, state.get("risk_score", 0) - 3)
            state["negative_streak"] = 0
        except ValueError:
            state["blocked_until"] = ""

    severe_hits = sum(state.get("event_counts", {}).get(name, 0) for name in SEVERE_EVENTS)
    risk_score = state.get("risk_score", 0)
    negative_streak = state.get("negative_streak", 0)

    if risk_score >= 6 or negative_streak >= 2 or severe_hits >= 3:
        state["blocked_until"] = (datetime.now(timezone.utc) + timedelta(minutes=cooldown_minutes)).replace(microsecond=0).isoformat()
        return "passive-only"
    if risk_score >= 3 or negative_streak >= 1:
        return "caution"
    return "normal"


def recommendations_for(mode: str) -> list[str]:
    mapping = {
        "normal": [
            "继续当前流程，但保持低噪声与证据落盘。",
            "仍然建议每次高风险请求后更新一次 ban_guard 状态。",
        ],
        "caution": [
            "进入 low-and-slow：禁止并发、禁止批量目录枚举、禁止重型模板扫描。",
            "优先切到单请求重放、离线 JS、页面截图和已有证据整理。",
        ],
        "passive-only": [
            "停止主动探测，进入 passive-only。",
            "只做离线 JS 分析、历史响应整理、scope/impact 复核和报告骨架更新。",
            "等待冷却窗口结束或用户明确切换新 IP / 新节点。",
        ],
        "cooldown": [
            "当前仍在 cooldown 窗口内，禁止继续主动请求。",
            "只允许整理 evidence、重审 finding gate、或等待 IP 切换。",
        ],
    }
    return mapping[mode]


def build_result(state: dict, cooldown_minutes: int) -> dict:
    mode = current_mode(state, cooldown_minutes)
    state["mode"] = mode
    state["updated_at"] = utc_now()
    return {
        "target": state.get("target", ""),
        "updated_at": state["updated_at"],
        "mode": mode,
        "next_mode_hint": "cooldown" if mode == "passive-only" and state.get("blocked_until") else mode,
        "risk_score": state.get("risk_score", 0),
        "negative_streak": state.get("negative_streak", 0),
        "blocked_until": state.get("blocked_until", ""),
        "should_stop_active": mode in {"passive-only", "cooldown"},
        "event_counts": state.get("event_counts", {}),
        "recent_events": state.get("recent_events", []),
        "recommendations": recommendations_for(mode),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Stateful ban / throttling guard for clown21 web targets.")
    parser.add_argument("--state", required=True, help="Path to ban-state.json")
    parser.add_argument("--target", default="", help="Optional target label or host")
    parser.add_argument("--event", action="append", default=[], choices=sorted(EVENT_SCORES), help="Repeatable event")
    parser.add_argument("--note", default="", help="Optional note stored with the latest events")
    parser.add_argument("--cooldown-minutes", type=int, default=20, help="Cooldown window when blocked")
    parser.add_argument("--output", default="", help="Optional JSON output path")
    args = parser.parse_args()

    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path, args.target.strip())
    if args.target.strip():
        state["target"] = args.target.strip()

    for event in args.event:
        register_event(state, event, args.note.strip())

    result = build_result(state, cooldown_minutes=max(1, args.cooldown_minutes))
    state_path.parent.mkdir(parents=True, exist_ok=True)
    state_path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result["mode"] in {"normal", "caution"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
