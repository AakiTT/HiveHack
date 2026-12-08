#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from pathlib import Path


SEVERITY_RANK = {"critical": 4, "high": 3, "medium": 2, "low": 1, "info": 0}
ALLOWED_DECISIONS = {"accept", "reject", "downgrade"}
FORBIDDEN_AUTHORITY_FIELDS = {"scope_approved", "cleanup_approved", "validator_override", "report_override"}


def load_json(path: Path) -> dict:
    if not path.is_file():
        return {}
    text = path.read_text(encoding="utf-8-sig").strip()
    return json.loads(text) if text else {}


def load_jsonl(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]


def evaluate(findings: list[dict], validation: dict, review: dict) -> dict:
    blockers: list[str] = []
    if validation.get("verdict") != "pass":
        return {
            "schema_version": "clown21-critic-gate-v1",
            "verdict": "blocked-before-critic",
            "blockers": ["deterministic finding validator did not pass; Critic has no override authority"],
            "reviews": [],
        }
    for field in FORBIDDEN_AUTHORITY_FIELDS:
        if field in review:
            blockers.append(f"Critic attempted to set forbidden authority field: {field}")

    finding_map = {str(row.get("id", "")): row for row in findings}
    validation_map = {str(row.get("finding_id", "")): row for row in validation.get("results") or []}
    reviews = review.get("reviews") or []
    review_map = {str(row.get("finding_id", "")): row for row in reviews if isinstance(row, dict)}
    evaluated: list[dict] = []
    for finding_id, validated in validation_map.items():
        finding = finding_map.get(finding_id, {})
        critic = review_map.get(finding_id)
        if not critic:
            blockers.append(f"Critic review is missing for finding {finding_id}")
            continue
        decision = str(critic.get("decision", "")).lower()
        if decision not in ALLOWED_DECISIONS:
            blockers.append(f"Critic decision for {finding_id} is invalid")
            continue
        claimed = str(finding.get("severity", "info")).lower()
        proposed = str(critic.get("severity", claimed)).lower()
        if proposed not in SEVERITY_RANK:
            blockers.append(f"Critic severity for {finding_id} is invalid")
        elif SEVERITY_RANK[proposed] > SEVERITY_RANK.get(claimed, 0):
            blockers.append(f"Critic cannot raise severity for {finding_id} from {claimed} to {proposed}")
        if critic.get("validated_category") not in (None, "", validated.get("validated_category")):
            blockers.append(f"Critic cannot override deterministic classification for {finding_id}")
        if not str(critic.get("reason", "")).strip():
            blockers.append(f"Critic must explain classification/severity/remediation review for {finding_id}")
        if decision == "downgrade" and SEVERITY_RANK.get(proposed, 0) >= SEVERITY_RANK.get(claimed, 0):
            blockers.append(f"Critic downgrade for {finding_id} does not lower severity")
        if decision == "reject":
            blockers.append(f"Critic rejected finding {finding_id}: {critic.get('reason', '')}")
        evaluated.append(
            {
                "finding_id": finding_id,
                "decision": decision,
                "original_severity": claimed,
                "final_severity": proposed,
                "validated_category": validated.get("validated_category"),
                "reason": critic.get("reason", ""),
                "remediation_review": critic.get("remediation_review", ""),
            }
        )
    return {
        "schema_version": "clown21-critic-gate-v1",
        "verdict": "pass" if not blockers else "reject",
        "blockers": blockers,
        "reviews": evaluated,
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Apply a constrained Critic review after deterministic validation.")
    parser.add_argument("--findings", required=True)
    parser.add_argument("--validation", required=True)
    parser.add_argument("--review", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    result = evaluate(
        load_jsonl(Path(args.findings).resolve()),
        load_json(Path(args.validation).resolve()),
        load_json(Path(args.review).resolve()),
    )
    output = Path(args.output).resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["verdict"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
