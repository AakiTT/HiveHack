#!/usr/bin/env python3
"""Shared engagement profile defaults and loaders for clown21 runs."""
from __future__ import annotations

import argparse
import json
from copy import deepcopy
from pathlib import Path


PROFILE_SCHEMA_VERSION = "clown21-engagement-profile-v1"
DEFAULT_PROFILE_NAME = "authorized-pentest"
PROFILE_NAMES = (
    "submission-safe",
    "authorized-pentest",
    "adversary-emulation",
)

PROFILE_LIBRARY: dict[str, dict] = {
    "submission-safe": {
        "summary": "Best for SRC, bug bounty, or strict no-mutation validation.",
        "credential_attacks": {
            "mode": "controlled-only",
            "allowed_sources": [
                "operator-test-account",
                "runtime-owned-test-account",
            ],
            "require_account_owner_confirmation": True,
            "max_attempts_per_account": 2,
            "max_attempts_per_window": 3,
            "budget_exceeded_action": "block",
            "lockout_signal_action": "block",
            "plaintext_storage": "forbid",
        },
        "session_material": {
            "replay_allowed": False,
            "allowed_sources": ["operator-test-account", "runtime-owned-test-account"],
            "third_party_session": "forbid",
            "report_storage": "redacted-only",
        },
        "mutation": {
            "allowed_modes": ["test-object-only"],
            "cleanup_required": True,
            "before_evidence_required": True,
            "max_batch_size": 1,
        },
        "post_exploitation": {
            "mode": "forbid",
            "max_hops": 0,
        },
        "social_engineering": {
            "mode": "forbid",
        },
        "collection": {
            "ceiling": "minimum-proof",
            "plaintext_secrets": "redacted-only",
        },
        "waf_bypass": {
            "mode": "freeze",
            "max_attempts_per_origin": 0,
            "max_attempts_per_branch": 0,
            "max_parallelism": 0,
            "require_baseline_variant_negative_control": True,
            "identity_or_network_rotation": "forbid",
            "destructive_actions": "forbid",
        },
        "stop_conditions": {
            "lockout_signal": "block",
            "unexpected_business_impact": "block",
            "waf_signal": "freeze-origin",
        },
    },
    "authorized-pentest": {
        "summary": "Default authorized project profile with bounded proof and reversible mutations.",
        "credential_attacks": {
            "mode": "controlled-only",
            "allowed_sources": [
                "operator-test-account",
                "runtime-owned-test-account",
                "approved-credential-set",
            ],
            "require_account_owner_confirmation": True,
            "max_attempts_per_account": 3,
            "max_attempts_per_window": 10,
            "budget_exceeded_action": "checkpoint-required",
            "lockout_signal_action": "checkpoint-required",
            "plaintext_storage": "forbid",
        },
        "session_material": {
            "replay_allowed": True,
            "allowed_sources": [
                "operator-test-account",
                "runtime-owned-test-account",
            ],
            "third_party_session": "forbid",
            "report_storage": "redacted-only",
        },
        "mutation": {
            "allowed_modes": ["test-object-only", "approved-business-object"],
            "cleanup_required": True,
            "before_evidence_required": True,
            "max_batch_size": 1,
        },
        "post_exploitation": {
            "mode": "minimal-proof",
            "max_hops": 1,
        },
        "social_engineering": {
            "mode": "operator-approved-only",
        },
        "collection": {
            "ceiling": "bounded-proof",
            "plaintext_secrets": "redacted-only",
        },
        "waf_bypass": {
            "mode": "allowed-with-budget",
            "allowed_techniques": [
                "request-normalization",
                "encoding-variation",
                "parser-differential",
                "parameter-placement",
                "method-and-content-type-variation",
            ],
            "max_attempts_per_origin": 20,
            "max_attempts_per_branch": 6,
            "max_parallelism": 1,
            "require_baseline_variant_negative_control": True,
            "identity_or_network_rotation": "forbid",
            "destructive_actions": "forbid",
        },
        "stop_conditions": {
            "lockout_signal": "checkpoint-required",
            "unexpected_business_impact": "block",
            "waf_signal": "bounded-bypass",
        },
    },
    "adversary-emulation": {
        "summary": "Opt-in red-team profile for bounded adversary simulation inside written ROE.",
        "credential_attacks": {
            "mode": "allowed-with-budget",
            "allowed_sources": [
                "operator-test-account",
                "runtime-owned-test-account",
                "approved-credential-set",
                "captured-in-scope-secret",
                "approved-generated-candidate",
                "external-list",
                "guess",
            ],
            "require_account_owner_confirmation": False,
            "max_attempts_per_account": 25,
            "max_attempts_per_window": 250,
            "max_parallelism": 4,
            "max_attempts_per_minute": 30,
            "spray_allowed": True,
            "budget_exceeded_action": "checkpoint-required",
            "lockout_signal_action": "checkpoint-required",
            "plaintext_storage": "ephemeral-only",
            "ephemeral_capture_allowed": True,
            "external_export": "forbid",
        },
        "session_material": {
            "replay_allowed": True,
            "allowed_sources": [
                "operator-test-account",
                "runtime-owned-test-account",
                "captured-in-scope-secret",
            ],
            "third_party_session": "forbid",
            "capture_mode": "in-scope-test-only",
            "report_storage": "redacted-only",
        },
        "mutation": {
            "allowed_modes": [
                "test-object-only",
                "approved-business-object",
                "bounded-in-scope-mutation",
            ],
            "cleanup_required": True,
            "before_evidence_required": True,
            "max_batch_size": 1,
        },
        "post_exploitation": {
            "mode": "bounded-pivot",
            "max_hops": 1,
        },
        "social_engineering": {
            "mode": "operator-approved-only",
        },
        "collection": {
            "ceiling": "impact-proof-with-minimum-data",
            "plaintext_secrets": "ephemeral-in-memory-only",
        },
        "waf_bypass": {
            "mode": "allowed-with-budget",
            "allowed_techniques": [
                "request-normalization",
                "encoding-variation",
                "parser-differential",
                "parameter-placement",
                "method-and-content-type-variation",
            ],
            "max_attempts_per_origin": 40,
            "max_attempts_per_branch": 10,
            "max_parallelism": 2,
            "require_baseline_variant_negative_control": True,
            "identity_or_network_rotation": "forbid",
            "destructive_actions": "forbid",
        },
        "stop_conditions": {
            "lockout_signal": "checkpoint-required",
            "unexpected_business_impact": "block",
            "waf_signal": "bounded-bypass",
        },
    },
}


def _merge(base: dict, override: dict) -> dict:
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(base.get(key), dict):
            _merge(base[key], value)
        else:
            base[key] = value
    return base


def build_profile_document(profile_name: str = DEFAULT_PROFILE_NAME) -> dict:
    if profile_name not in PROFILE_LIBRARY:
        raise ValueError(f"unsupported engagement profile: {profile_name}")
    profile = deepcopy(PROFILE_LIBRARY[profile_name])
    profile["schema_version"] = PROFILE_SCHEMA_VERSION
    profile["profile"] = profile_name
    return profile


def normalize_profile(payload: dict | None) -> dict:
    if not isinstance(payload, dict):
        return build_profile_document(DEFAULT_PROFILE_NAME)
    profile_name = str(payload.get("profile") or DEFAULT_PROFILE_NAME).strip() or DEFAULT_PROFILE_NAME
    if profile_name not in PROFILE_LIBRARY:
        profile_name = DEFAULT_PROFILE_NAME
    normalized = build_profile_document(profile_name)
    _merge(normalized, payload)
    normalized["schema_version"] = PROFILE_SCHEMA_VERSION
    normalized["profile"] = profile_name
    return normalized


def load_profile(path: Path | None = None) -> tuple[dict, Path | None]:
    resolved = path.expanduser().resolve() if path else None
    if not resolved or not resolved.exists():
        return build_profile_document(DEFAULT_PROFILE_NAME), resolved
    try:
        payload = json.loads(resolved.read_text(encoding="utf-8-sig"))
    except (OSError, json.JSONDecodeError):
        return build_profile_document(DEFAULT_PROFILE_NAME), resolved
    return normalize_profile(payload), resolved


def resolve_profile_path(run_dir: str = "", profile_file: str = "") -> Path | None:
    if profile_file:
        return Path(profile_file).expanduser().resolve()
    if run_dir:
        return Path(run_dir).expanduser().resolve() / "state" / "engagement-profile.json"
    return None


def main() -> int:
    parser = argparse.ArgumentParser(description="Render or normalize an clown21 engagement profile.")
    parser.add_argument("--profile", choices=PROFILE_NAMES, default=DEFAULT_PROFILE_NAME)
    parser.add_argument("--profile-file", default="", help="Optional existing profile file to normalize.")
    parser.add_argument("--output", default="", help="Optional output path for the rendered profile JSON.")
    args = parser.parse_args()

    if args.profile_file:
        profile, _ = load_profile(Path(args.profile_file))
    else:
        profile = build_profile_document(args.profile)
    rendered = json.dumps(profile, indent=2, ensure_ascii=False) + "\n"
    if args.output:
        output = Path(args.output).expanduser().resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(rendered, encoding="utf-8")
    print(rendered, end="")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
