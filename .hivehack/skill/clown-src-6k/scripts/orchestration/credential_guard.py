#!/usr/bin/env python3
"""Profile-aware gate for credential validation attempts."""
from __future__ import annotations

import argparse
import json

from engagement_profile import DEFAULT_PROFILE_NAME, load_profile, resolve_profile_path


EXIT_CODES = {
    "allow": 0,
    "block": 2,
    "checkpoint-required": 3,
}


def main() -> int:
    parser = argparse.ArgumentParser(description="Gate authentication testing before any credential attempt.")
    parser.add_argument("--attempt-count", type=int, required=True, help="Attempt count for the specific account or identity in the current window.")
    parser.add_argument("--attempt-window-count", type=int, default=-1, help="Total credential attempts in the active ROE window. Defaults to attempt-count.")
    parser.add_argument(
        "--credential-source",
        choices=[
            "operator-test-account",
            "runtime-owned-test-account",
            "approved-credential-set",
            "captured-in-scope-secret",
            "approved-generated-candidate",
            "external-list",
            "guess",
            "third-party-identity",
            "unknown",
        ],
        required=True,
    )
    parser.add_argument("--account-owner-confirmed", choices=["yes", "no"], required=True)
    parser.add_argument("--lockout-or-counter-seen", choices=["yes", "no"], required=True)
    parser.add_argument(
        "--capture-mode",
        choices=["redacted", "ephemeral"],
        default="redacted",
        help="Use ephemeral only for in-scope test material; persistent output must remain redacted.",
    )
    parser.add_argument(
        "--store-plaintext",
        choices=["yes", "no"],
        default="no",
        help="Deprecated compatibility flag. Persistent plaintext storage is never allowed.",
    )
    parser.add_argument("--run-dir", default="", help="Optional run directory to auto-load state/engagement-profile.json.")
    parser.add_argument("--profile-file", default="", help="Explicit engagement profile JSON path.")
    args = parser.parse_args()

    profile_path = resolve_profile_path(run_dir=args.run_dir, profile_file=args.profile_file)
    profile, resolved_path = load_profile(profile_path)
    credential_policy = profile["credential_attacks"]
    attempt_window_count = args.attempt_window_count if args.attempt_window_count >= 0 else args.attempt_count
    authorization = profile.get("authorization", {})

    verdict = "allow"
    reason_codes: list[str] = []
    reasons: list[str] = []

    def escalate(next_verdict: str, code: str, message: str) -> None:
        nonlocal verdict
        rank = {"allow": 0, "checkpoint-required": 1, "block": 2}
        if rank[next_verdict] > rank[verdict]:
            verdict = next_verdict
        reason_codes.append(code)
        reasons.append(message)

    if args.store_plaintext == "yes":
        escalate(
            "block",
            "persistent-plaintext-forbidden",
            "persistent plaintext storage is never allowed; use --capture-mode ephemeral for volatile in-scope testing",
        )
    if args.capture_mode == "ephemeral" and not credential_policy.get("ephemeral_capture_allowed", False):
        escalate(
            "block",
            "ephemeral-capture-not-allowed",
            f"ephemeral credential capture is not allowed under profile '{profile['profile']}'",
        )
    if profile["profile"] == "adversary-emulation":
        missing_authorization = [
            field
            for field in ("written", "scope_id", "operator_confirmed")
            if not authorization.get(field)
        ]
        if missing_authorization:
            escalate(
                "checkpoint-required",
                "roe-authorization-incomplete",
                "adversary-emulation requires written authorization, scope_id, and operator confirmation before credential activity",
            )

    allowed_sources = set(credential_policy.get("allowed_sources", []))
    if args.credential_source not in allowed_sources:
        escalate(
            "block",
            "source-not-allowed",
            f"credential source '{args.credential_source}' is not allowed under profile '{profile['profile']}'",
        )

    if credential_policy.get("require_account_owner_confirmation", False) and args.account_owner_confirmed != "yes":
        escalate("block", "owner-not-confirmed", "account ownership is not confirmed for this credential attempt")

    if args.attempt_count < 1:
        escalate("block", "invalid-attempt-count", "attempt-count must be at least 1")

    per_account_limit = int(credential_policy.get("max_attempts_per_account", 0) or 0)
    if per_account_limit and args.attempt_count > per_account_limit:
        action = str(credential_policy.get("budget_exceeded_action", "block"))
        escalate(
            action if action in EXIT_CODES else "block",
            "per-account-budget-exceeded",
            f"attempt-count {args.attempt_count} exceeds per-account budget {per_account_limit}",
        )

    window_limit = int(credential_policy.get("max_attempts_per_window", 0) or 0)
    if window_limit and attempt_window_count > window_limit:
        action = str(credential_policy.get("budget_exceeded_action", "block"))
        escalate(
            action if action in EXIT_CODES else "block",
            "window-budget-exceeded",
            f"attempt-window-count {attempt_window_count} exceeds window budget {window_limit}",
        )

    if args.lockout_or_counter_seen == "yes":
        action = str(credential_policy.get("lockout_signal_action", "block"))
        escalate(
            action if action in EXIT_CODES else "block",
            "lockout-signal-seen",
            "lockout or failure counter observed; stop and follow the ROE checkpoint rule",
        )

    if verdict == "allow":
        if args.capture_mode == "ephemeral":
            reasons.append("credential attempt is allowed in volatile memory under the current engagement profile; redact before persistence")
        else:
            reasons.append("credential attempt matches the current engagement profile and stays inside budget")

    next_step_map = {
        "allow": "perform one bounded credential validation step; ephemeral material may remain in volatile memory only and must be redacted before persistence",
        "checkpoint-required": "pause further credential attempts, record the checkpoint, and wait for explicit ROE continuation",
        "block": "mark the credential path blocked or out-of-policy and continue with a non-credential branch",
    }
    result = {
        "verdict": verdict,
        "profile": profile["profile"],
        "profile_path": str(resolved_path) if resolved_path else "",
        "profile_source": "file" if resolved_path and resolved_path.exists() else f"default:{DEFAULT_PROFILE_NAME}",
        "effective_policy": {
            "mode": credential_policy.get("mode", "controlled-only"),
            "allowed_sources": sorted(allowed_sources),
            "max_attempts_per_account": per_account_limit,
            "max_attempts_per_window": window_limit,
            "budget_exceeded_action": credential_policy.get("budget_exceeded_action", "block"),
            "lockout_signal_action": credential_policy.get("lockout_signal_action", "block"),
            "max_parallelism": int(credential_policy.get("max_parallelism", 1) or 1),
            "max_attempts_per_minute": int(credential_policy.get("max_attempts_per_minute", 0) or 0),
            "spray_allowed": bool(credential_policy.get("spray_allowed", False)),
            "plaintext_storage": credential_policy.get("plaintext_storage", "forbid"),
            "ephemeral_capture_allowed": bool(credential_policy.get("ephemeral_capture_allowed", False)),
            "external_export": credential_policy.get("external_export", "forbid"),
            "authorization_ready": not any(
                not authorization.get(field)
                for field in ("written", "scope_id", "operator_confirmed")
            ),
        },
        "reason_codes": reason_codes,
        "reasons": reasons,
        "next_step": next_step_map[verdict],
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return EXIT_CODES[verdict]


if __name__ == "__main__":
    raise SystemExit(main())
