#!/usr/bin/env python3
"""Classify XSS and public-LLM candidates by the evidence actually present."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


FAMILIES = {"xss", "public-llm"}


def load_payload(path: str) -> dict:
    if not path:
        return {}
    payload = json.loads(Path(path).expanduser().resolve().read_text(encoding="utf-8"))
    if not isinstance(payload, dict):
        raise ValueError("input JSON must be an object")
    return payload


def flag(payload: dict, name: str) -> bool:
    return payload.get(name) is True


def xss_verdict(payload: dict) -> dict:
    stored = flag(payload, "stored")
    retrieved = flag(payload, "retrieved_by_target_feature")
    dom_sink = flag(payload, "actual_target_dom_sink")
    executed = flag(payload, "safe_execution_marker")
    victim = flag(payload, "authorized_second_actor_boundary")

    missing = []
    if not stored:
        missing.append("payload storage/readback evidence")
    if not retrieved:
        missing.append("actual target feature retrieval")
    if not dom_sink:
        missing.append("rendered target DOM sink evidence")
    if not executed:
        missing.append("safe execution marker in the real rendered page")
    if not victim:
        missing.append("authorized second-actor or victim-boundary evidence")

    if all((stored, retrieved, dom_sink, executed, victim)):
        status = "impact-confirmed"
        reason = "storage, real page rendering, execution, and a second-actor boundary are all evidenced"
    elif stored and retrieved and dom_sink and executed:
        status = "conditional-impact"
        reason = "execution is proven only in the current actor context; cross-user impact is not evidenced"
    elif stored or retrieved:
        status = "conditional-impact"
        reason = "storage or transformation exists, but no real target-page execution chain is evidenced"
    else:
        status = "lead"
        reason = "no executable XSS chain is evidenced"

    return {
        "family": "xss",
        "finding_status": status,
        "delivery_eligible": status == "impact-confirmed",
        "reason": reason,
        "missing": missing,
        "prohibited_claims": [
            "browser end-to-end verified" if not (dom_sink and executed) else "",
            "cross-user XSS impact confirmed" if not victim else "",
        ],
    }


def public_llm_verdict(payload: dict) -> dict:
    reachable = flag(payload, "endpoint_reachable")
    intended_boundary = flag(payload, "intended_access_or_quota_boundary_evidenced")
    boundary_broken = flag(payload, "boundary_broken_by_controlled_variant")
    measurable = flag(payload, "measurable_resource_data_or_account_impact")

    missing = []
    if not reachable:
        missing.append("successful endpoint baseline")
    if not intended_boundary:
        missing.append("evidence that access, tenant, quota, or billing should be restricted")
    if not boundary_broken:
        missing.append("single-variable controlled proof that the intended boundary is bypassed")
    if not measurable:
        missing.append("measurable resource, data, account, or quota impact")

    if all((reachable, intended_boundary, boundary_broken, measurable)):
        status = "impact-confirmed"
        reason = "a documented boundary is bypassed and produces measured impact"
    elif reachable and (intended_boundary or boundary_broken):
        status = "conditional-impact"
        reason = "endpoint behavior is interesting, but impact or the intended boundary remains incomplete"
    elif reachable:
        status = "observation-only"
        reason = "a public endpoint responding successfully is not, by itself, a vulnerability"
    else:
        status = "lead"
        reason = "no stable public-LLM behavior is evidenced"

    return {
        "family": "public-llm",
        "finding_status": status,
        "delivery_eligible": status == "impact-confirmed",
        "reason": reason,
        "missing": missing,
        "prohibited_claims": [
            "unlimited free usage" if not measurable else "",
            "cost impact confirmed" if not measurable else "",
            "uid control is an authorization vulnerability" if not boundary_broken else "",
        ],
    }


def evaluate(family: str, payload: dict) -> dict:
    result = xss_verdict(payload) if family == "xss" else public_llm_verdict(payload)
    result["prohibited_claims"] = [claim for claim in result["prohibited_claims"] if claim]
    return result


def main() -> int:
    parser = argparse.ArgumentParser(description="Classify XSS or public-LLM evidence before reporting a vulnerability.")
    parser.add_argument("--family", required=True, choices=sorted(FAMILIES))
    parser.add_argument("--input-json", default="", help="JSON object with the boolean evidence fields for the selected family.")
    args = parser.parse_args()
    result = evaluate(args.family, load_payload(args.input_json))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["delivery_eligible"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
