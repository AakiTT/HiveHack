#!/usr/bin/env python3
"""Prevent exploratory requests from mutating non-approved state."""
from __future__ import annotations

import argparse
import json
from pathlib import Path

from engagement_profile import DEFAULT_PROFILE_NAME, load_profile, resolve_profile_path


SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
MUTATING_METHODS = {"POST", "PUT", "PATCH", "DELETE"}


def read_policy(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        payload = json.loads(path.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return {}
    return payload if isinstance(payload, dict) else {}


def evidence_exists(run_dir: Path, value: str) -> bool:
    if not value:
        return False
    candidate = Path(value)
    if not candidate.is_absolute():
        candidate = run_dir / candidate
    try:
        candidate.resolve().relative_to((run_dir / "evidence").resolve())
    except ValueError:
        return False
    return candidate.is_file()


def main() -> int:
    parser = argparse.ArgumentParser(description="Block state-changing probes unless they fit the active engagement profile and target an explicit approved object.")
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--method", required=True)
    parser.add_argument("--operation", default="")
    parser.add_argument("--target-id", default="")
    parser.add_argument("--batch-size", type=int, default=1)
    parser.add_argument("--policy", default="", help="Defaults to state/mutation-policy.json under run-dir.")
    parser.add_argument("--profile-file", default="", help="Explicit engagement profile JSON path.")
    args = parser.parse_args()

    run_dir = Path(args.run_dir).expanduser().resolve()
    method = args.method.upper().strip()
    if method not in SAFE_METHODS | MUTATING_METHODS:
        result = {"verdict": "block", "reason": f"unsupported HTTP method: {method}"}
        print(json.dumps(result, ensure_ascii=False))
        return 2
    if method in SAFE_METHODS:
        result = {"verdict": "allow", "mutating": False, "reason": "read-only method"}
        print(json.dumps(result, ensure_ascii=False))
        return 0

    profile_path = resolve_profile_path(run_dir=str(run_dir), profile_file=args.profile_file)
    profile, resolved_profile_path = load_profile(profile_path)
    mutation_policy = profile["mutation"]

    policy_path = Path(args.policy).expanduser().resolve() if args.policy else run_dir / "state" / "mutation-policy.json"
    policy = read_policy(policy_path)
    reasons: list[str] = []
    reason_codes: list[str] = []
    target_id = args.target_id.strip()
    operation = args.operation.strip()
    policy_mode = str(policy.get("mode", "")).strip()
    allowed_modes = set(mutation_policy.get("allowed_modes", []))
    allowed_test_ids = {str(item) for item in policy.get("test_object_ids", []) if str(item)}
    allowed_business_ids = {str(item) for item in policy.get("approved_business_object_ids", []) if str(item)}
    allowed_operations = {str(item) for item in policy.get("allowed_operations", []) if str(item)}

    def reject(code: str, message: str) -> None:
        reason_codes.append(code)
        reasons.append(message)

    if args.batch_size != 1:
        reject("batch-size-not-one", f"mutation batch-size must be exactly 1, got {args.batch_size}")

    if policy.get("mutation_allowed") is not True:
        reject("mutation-not-enabled", "missing explicit mutation_allowed=true in mutation policy")

    if policy_mode not in allowed_modes:
        reject(
            "mode-not-allowed",
            f"mutation policy mode '{policy_mode or 'unset'}' is not allowed under profile '{profile['profile']}'",
        )

    if not operation or operation not in allowed_operations:
        reject("operation-not-allowlisted", "operation is not allowlisted by the mutation policy")

    max_batch_size = int(mutation_policy.get("max_batch_size", 1) or 1)
    if args.batch_size > max_batch_size:
        reject("batch-budget-exceeded", f"batch-size {args.batch_size} exceeds profile max batch size {max_batch_size}")

    if not target_id:
        reject("missing-target-id", "target-id must name one explicit approved object")
    elif policy_mode == "test-object-only" and target_id not in allowed_test_ids:
        reject("target-not-test-object", "target-id is not an explicit test object")
    elif policy_mode == "approved-business-object" and target_id not in allowed_business_ids:
        reject("target-not-approved-business-object", "target-id is not an approved business object")
    elif policy_mode == "bounded-in-scope-mutation" and target_id not in (allowed_test_ids | allowed_business_ids):
        reject("target-not-bounded-scope", "target-id is not in the bounded in-scope mutation object list")

    if mutation_policy.get("cleanup_required", True) and not str(policy.get("cleanup_plan", "")).strip():
        reject("missing-cleanup-plan", "missing cleanup plan")

    if mutation_policy.get("before_evidence_required", True) and operation not in {"create-test-object"}:
        if not evidence_exists(run_dir, str(policy.get("before_evidence", ""))):
            reject("missing-before-evidence", "missing before-state evidence under run evidence/")

    if policy_mode in {"approved-business-object", "bounded-in-scope-mutation"} and not str(policy.get("approval_ref", "")).strip():
        reject("missing-approval-ref", "approved business mutations require an approval_ref or ROE reference")

    verdict = "block" if reasons else "allow"
    result = {
        "verdict": verdict,
        "mutating": True,
        "method": method,
        "operation": operation,
        "target_id": target_id,
        "policy": str(policy_path),
        "policy_mode": policy_mode,
        "profile": profile["profile"],
        "profile_path": str(resolved_profile_path) if resolved_profile_path else "",
        "profile_source": "file" if resolved_profile_path and resolved_profile_path.exists() else f"default:{DEFAULT_PROFILE_NAME}",
        "allowed_modes": sorted(allowed_modes),
        "reason_codes": reason_codes,
        "reasons": reasons or ["single approved mutation matches profile, policy, cleanup, and before-state evidence requirements"],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not reasons else 2


if __name__ == "__main__":
    raise SystemExit(main())
