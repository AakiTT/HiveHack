#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path


YES_NO_UNKNOWN = {"yes", "no", "unknown"}
ACTOR_SCOPES = {"self", "cross-user", "unauth", "unknown"}
SENSITIVITY = {"none", "public", "internal", "pii", "credential", "financial", "admin", "unknown"}
EFFECTS = {"none", "observation", "enumeration", "action", "takeover", "lateral", "rce", "unknown"}
PERSISTENCE = {"none", "session", "account", "admin", "unknown"}
EVIDENCE_LEVELS = {"none", "partial", "full"}
IMPACT_PROOF = {"none", "partial", "verified"}


def normalize_choice(value: str, allowed: set[str], default: str) -> str:
    lowered = (value or "").strip().lower()
    return lowered if lowered in allowed else default


def load_input(path: str) -> dict:
    if not path:
        return {}
    return json.loads(Path(path).expanduser().resolve().read_text(encoding="utf-8"))


def evaluate(payload: dict) -> dict:
    signal = payload.get("signal", "")
    known_creds = normalize_choice(payload.get("known_creds"), YES_NO_UNKNOWN, "unknown")
    actor_scope = normalize_choice(payload.get("actor_scope"), ACTOR_SCOPES, "unknown")
    cross_account = normalize_choice(payload.get("cross_account"), YES_NO_UNKNOWN, "unknown")
    data_sensitivity = normalize_choice(payload.get("data_sensitivity"), SENSITIVITY, "unknown")
    exploit_effect = normalize_choice(payload.get("exploit_effect"), EFFECTS, "unknown")
    persistence = normalize_choice(payload.get("persistence"), PERSISTENCE, "unknown")
    evidence_level = normalize_choice(payload.get("evidence_level"), EVIDENCE_LEVELS, "none")
    impact_proof = normalize_choice(payload.get("impact_proof"), IMPACT_PROOF, "none")

    reasons: list[str] = []
    next_steps: list[str] = []
    disposition = "lead"

    self_only = known_creds == "yes" and actor_scope == "self" and cross_account == "no"
    low_impact = data_sensitivity in {"none", "public"} and exploit_effect in {"none", "observation", "enumeration"}
    high_impact = data_sensitivity in {"pii", "credential", "financial", "admin"} or exploit_effect in {"action", "takeover", "lateral", "rce"}

    if self_only and low_impact and persistence in {"none", "session", "unknown"}:
        disposition = "observation"
        reasons.append("已知凭据 + 自账号 + 非敏感数据 / 无实际他人影响。")
        next_steps.extend(
            [
                "默认降级为 Observation，不要继续投入重型利用时间。",
                "只有在能证明跨账号、持久接管或他人影响时才重新升级。",
            ]
        )
    elif data_sensitivity == "public" and cross_account in {"no", "unknown"} and exploit_effect in {"none", "observation", "enumeration"}:
        disposition = "observation"
        reasons.append("命中的是公开数据或公开功能，默认不进入漏洞主线。")
        next_steps.append("确认是否存在未公开字段、越权写操作或批量导出能力。")
    elif actor_scope in {"cross-user", "unauth"} or cross_account == "yes":
        if evidence_level == "none":
            disposition = "lead"
            reasons.append("存在跨账号 / 未授权潜力，但证据不足。")
            next_steps.append("优先补真/假/不存在对照组，再决定是否继续。")
        elif high_impact and impact_proof != "verified":
            disposition = "validate-impact"
            reasons.append("已看到未授权/跨账号原语，但没有真实影响证明；不能直接推进为 confirmed。")
            next_steps.append("补充真实业务成功、跨对象数据或 before/after 状态证据；错误响应、500、405 和类型转换不算影响证明。")
        elif high_impact:
            disposition = "advance"
            reasons.append("已具备跨账号/未授权属性，且影响落在敏感数据或实质动作。")
            next_steps.extend(
                [
                    "可以推进 exploit / impact 验证。",
                    "下一步优先固定对照组、影响范围和复现稳定性。",
                ]
            )
        else:
            disposition = "validate-impact"
            reasons.append("有越权路径，但还没证明真实敏感影响。")
            next_steps.append("继续找他人数据、写操作、状态变更或持久接管能力。")
    elif high_impact and actor_scope == "unknown":
        disposition = "validate-impact" if evidence_level != "none" else "lead"
        reasons.append("信号本身像高影响，但当前缺 actor 边界证明。")
        next_steps.append("先区分自账号影响、他人影响、未授权影响。")
    elif evidence_level == "none":
        disposition = "lead"
        reasons.append("只有线索，没有足够证据。")
        next_steps.append("补 baseline、差分组和原始响应，再进入 deeper exploit。")
    else:
        disposition = "validate-impact"
        reasons.append("不是立即打回，但也不足以直接当成可提交漏洞。")
        next_steps.append("优先补 impact 证明，而不是继续横向撒网。")

    summary = {
        "signal": signal,
        "known_creds": known_creds,
        "actor_scope": actor_scope,
        "cross_account": cross_account,
        "data_sensitivity": data_sensitivity,
        "exploit_effect": exploit_effect,
        "persistence": persistence,
        "evidence_level": evidence_level,
        "impact_proof": impact_proof,
        "disposition": disposition,
        "reasons": reasons,
        "next_steps": next_steps,
        "should_stop_deepening": disposition == "observation",
        "can_enter_exploit": disposition == "advance",
    }
    return summary


def main() -> int:
    parser = argparse.ArgumentParser(description="Gate a candidate finding before deep exploit work.")
    parser.add_argument("--input-json", default="", help="Optional path to a JSON payload")
    parser.add_argument("--signal", default="", help="One-line finding signal")
    parser.add_argument("--known-creds", default="unknown", choices=sorted(YES_NO_UNKNOWN))
    parser.add_argument("--actor-scope", default="unknown", choices=sorted(ACTOR_SCOPES))
    parser.add_argument("--cross-account", default="unknown", choices=sorted(YES_NO_UNKNOWN))
    parser.add_argument("--data-sensitivity", default="unknown", choices=sorted(SENSITIVITY))
    parser.add_argument("--exploit-effect", default="unknown", choices=sorted(EFFECTS))
    parser.add_argument("--persistence", default="unknown", choices=sorted(PERSISTENCE))
    parser.add_argument("--evidence-level", default="none", choices=sorted(EVIDENCE_LEVELS))
    parser.add_argument("--impact-proof", default="none", choices=sorted(IMPACT_PROOF), help="none | partial | verified; verified requires real business impact evidence")
    args = parser.parse_args()

    payload = load_input(args.input_json)
    for key, value in {
        "signal": args.signal,
        "known_creds": args.known_creds,
        "actor_scope": args.actor_scope,
        "cross_account": args.cross_account,
        "data_sensitivity": args.data_sensitivity,
        "exploit_effect": args.exploit_effect,
        "persistence": args.persistence,
        "evidence_level": args.evidence_level,
        "impact_proof": args.impact_proof,
    }.items():
        if value not in {"", "unknown", "none"} or key not in payload:
            payload[key] = value

    result = evaluate(payload)
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result["disposition"] in {"advance", "validate-impact"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
