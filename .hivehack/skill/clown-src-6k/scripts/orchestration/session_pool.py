#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path


ASSET_SCHEMA_VERSION = "clown21-asset-layer-v1"
DEFAULT_ROLE_LEVELS = {"high-privilege", "standard", "low", "anonymous", "service", "unknown"}
DEFAULT_STATUSES = {"active", "expired", "error", "inactive", "blocked"}
PAIR_STATUSES = {"tested", "needs", "blocked"}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def ensure_list(value: object) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, list):
        return [str(item) for item in value if str(item)]
    return [str(value)]


def dedupe_preserve(values: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for value in values:
        if value and value not in seen:
            seen.add(value)
            ordered.append(value)
    return ordered


def empty_state(target: str = "") -> dict:
    return {
        "schema_version": ASSET_SCHEMA_VERSION,
        "asset_type": "session_pool",
        "target": target,
        "updated_at": utc_now(),
        "accounts": [],
        "role_pairs": [],
        "notes": [],
    }


def load_state(path: Path, target: str = "") -> dict:
    if path.exists():
        state = json.loads(path.read_text(encoding="utf-8"))
    else:
        state = empty_state(target)
    state.setdefault("schema_version", ASSET_SCHEMA_VERSION)
    state.setdefault("asset_type", "session_pool")
    state.setdefault("target", target or state.get("target", ""))
    state.setdefault("updated_at", utc_now())
    state.setdefault("accounts", [])
    state.setdefault("role_pairs", [])
    state.setdefault("notes", [])
    return state


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def normalize_role_level(value: str | None) -> str:
    lowered = (value or "unknown").strip().lower() or "unknown"
    return lowered if lowered in DEFAULT_ROLE_LEVELS else lowered


def normalize_status(value: str | None) -> str:
    lowered = (value or "active").strip().lower() or "active"
    return lowered if lowered in DEFAULT_STATUSES else lowered


def normalize_pair_status(value: str | None) -> str:
    lowered = (value or "needs").strip().lower() or "needs"
    return lowered if lowered in PAIR_STATUSES else lowered


def next_account_id(accounts: list[dict]) -> str:
    max_id = 0
    for account in accounts:
        raw_id = account.get("account_id", "")
        if raw_id.startswith("account-"):
            suffix = raw_id.split("-", 1)[-1]
            if suffix.isdigit():
                max_id = max(max_id, int(suffix))
    return f"account-{max_id + 1:04d}"


def account_key(role: str, username: str) -> str:
    return f"{role.strip().lower()}|{username.strip().lower()}"


def pair_key(attacker: str, victim: str, use_case: str) -> str:
    return f"{attacker.strip().lower()}|{victim.strip().lower()}|{use_case.strip().lower()}"


def normalize_account_record(raw: dict) -> dict:
    role = str(raw.get("role", "")).strip()
    username = str(raw.get("username", "")).strip()
    if not role:
        raise ValueError("session account requires a non-empty role")
    if not username:
        raise ValueError("session account requires a non-empty username")
    now = utc_now()
    cookie_ref = str(raw.get("cookie_ref", "")).strip()
    token_ref = str(raw.get("token_ref", "")).strip()
    auth_ref = str(raw.get("auth_ref", "")).strip()
    session_file = str(raw.get("session_file", "")).strip()
    evidence_refs = dedupe_preserve(ensure_list(raw.get("evidence_refs")))
    status = normalize_status(raw.get("status"))
    if status == "active" and not any([cookie_ref, token_ref, auth_ref, session_file, *evidence_refs]):
        raise ValueError("active session account requires a redacted auth/session evidence reference")
    return {
        "role": role,
        "username": username,
        "display_name": str(raw.get("display_name", "")).strip(),
        "role_level": normalize_role_level(raw.get("role_level")),
        "status": status,
        "cleanup_required": bool(raw.get("cleanup_required", False)),
        "auth_refs": {
            "cookie_ref": cookie_ref,
            "token_ref": token_ref,
            "auth_ref": auth_ref,
            "session_file": session_file,
        },
        "identity": {
            "user_id": str(raw.get("user_id", "")).strip(),
            "owned_resource_refs": dedupe_preserve(ensure_list(raw.get("owned_resource_ref")) + ensure_list(raw.get("owned_resource_refs"))),
        },
        "capabilities": dedupe_preserve(ensure_list(raw.get("capabilities"))),
        "evidence_refs": evidence_refs,
        "notes": dedupe_preserve(ensure_list(raw.get("notes"))),
        "first_seen_at": str(raw.get("first_seen_at", "")).strip() or now,
        "last_seen_at": now,
    }


def upsert_account(state: dict, raw: dict) -> dict:
    record = normalize_account_record(raw)
    key = account_key(record["role"], record["username"])
    account = None
    for candidate in state["accounts"]:
        if account_key(candidate.get("role", ""), candidate.get("username", "")) == key:
            account = candidate
            break

    if account is None:
        account = {
            "account_id": next_account_id(state["accounts"]),
            **record,
        }
        state["accounts"].append(account)
    else:
        account["last_seen_at"] = record["last_seen_at"]
        for field in ["display_name", "role_level", "status", "cleanup_required"]:
            if record.get(field):
                account[field] = record[field]
        auth_refs = account.setdefault("auth_refs", {})
        for key_name, value in record["auth_refs"].items():
            if value:
                auth_refs[key_name] = value
        identity = account.setdefault("identity", {})
        if record["identity"].get("user_id"):
            identity["user_id"] = record["identity"]["user_id"]
        identity["owned_resource_refs"] = dedupe_preserve(
            ensure_list(identity.get("owned_resource_refs")) + record["identity"]["owned_resource_refs"]
        )
        for field in ["capabilities", "evidence_refs", "notes"]:
            account[field] = dedupe_preserve(ensure_list(account.get(field)) + record[field])

    state["updated_at"] = utc_now()
    return account


def normalize_pair_record(raw: dict) -> dict:
    attacker = str(raw.get("attacker", "")).strip()
    victim = str(raw.get("victim", "")).strip()
    use_case = str(raw.get("use_case", "")).strip() or "cross-role-check"
    if not attacker:
        raise ValueError("session pair requires a non-empty attacker role")
    if not victim:
        raise ValueError("session pair requires a non-empty victim role")
    now = utc_now()
    status = normalize_pair_status(raw.get("status"))
    evidence_refs = dedupe_preserve(ensure_list(raw.get("evidence_refs")))
    tested = bool(raw.get("tested")) or status == "tested"
    if tested and not evidence_refs:
        raise ValueError("tested session pair requires at least one raw evidence reference")
    return {
        "attacker": attacker,
        "victim": victim,
        "use_case": use_case,
        "status": status,
        "tested": tested,
        "notes": dedupe_preserve(ensure_list(raw.get("notes"))),
        "evidence_refs": evidence_refs,
        "last_tested_at": str(raw.get("last_tested_at", "")).strip() or now,
    }


def upsert_role_pair(state: dict, raw: dict) -> dict:
    record = normalize_pair_record(raw)
    key = pair_key(record["attacker"], record["victim"], record["use_case"])
    pair = None
    for candidate in state["role_pairs"]:
        if pair_key(candidate.get("attacker", ""), candidate.get("victim", ""), candidate.get("use_case", "")) == key:
            pair = candidate
            break

    if pair is None:
        pair = record
        state["role_pairs"].append(pair)
    else:
        pair["status"] = record["status"]
        pair["tested"] = record["tested"]
        pair["last_tested_at"] = record["last_tested_at"]
        pair["notes"] = dedupe_preserve(ensure_list(pair.get("notes")) + record["notes"])
        pair["evidence_refs"] = dedupe_preserve(ensure_list(pair.get("evidence_refs")) + record["evidence_refs"])
    state["updated_at"] = utc_now()
    return pair


def summarize_state(state: dict) -> dict:
    accounts = state.get("accounts") or []
    role_pairs = state.get("role_pairs") or []
    role_levels = Counter((account.get("role_level") or "unknown") for account in accounts)
    statuses = Counter((account.get("status") or "unknown") for account in accounts)
    active_roles = sorted({account.get("role") for account in accounts if account.get("status") == "active" and account.get("role")})
    pair_statuses = Counter((pair.get("status") or "unknown") for pair in role_pairs)
    return {
        "accounts_total": len(accounts),
        "active_accounts": statuses.get("active", 0),
        "roles_total": len(sorted({account.get("role") for account in accounts if account.get("role")})),
        "active_roles": active_roles,
        "role_levels": dict(sorted(role_levels.items())),
        "statuses": dict(sorted(statuses.items())),
        "role_pairs_total": len(role_pairs),
        "pair_statuses": dict(sorted(pair_statuses.items())),
        "cross_account_ready": statuses.get("active", 0) >= 2,
        "cross_role_ready": len(active_roles) >= 2 and any(str(pair.get("status", "")).lower() == "tested" for pair in role_pairs),
        "preview_accounts": [
            {
                "role": account.get("role", ""),
                "username": account.get("username", ""),
                "role_level": account.get("role_level", ""),
                "status": account.get("status", ""),
            }
            for account in sorted(accounts, key=lambda item: (item.get("role", ""), item.get("username", "")))[:5]
        ],
    }


def build_account_record_from_args(args: argparse.Namespace) -> dict:
    return {
        "role": args.role,
        "username": args.username,
        "display_name": args.display_name,
        "role_level": args.role_level,
        "status": args.status,
        "cookie_ref": args.cookie_ref,
        "token_ref": args.token_ref,
        "auth_ref": args.auth_ref,
        "session_file": args.session_file,
        "user_id": args.user_id,
        "owned_resource_refs": args.owned_resource_ref,
        "capabilities": args.capability,
        "evidence_refs": args.evidence_ref,
        "cleanup_required": args.cleanup_required,
        "notes": args.note,
    }


def build_pair_record_from_args(args: argparse.Namespace) -> dict:
    return {
        "attacker": args.attacker,
        "victim": args.victim,
        "use_case": args.use_case,
        "status": args.status,
        "tested": args.tested,
        "notes": args.note,
        "evidence_refs": args.evidence_ref,
    }


def cmd_account(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path, args.target)
    raw_records: list[dict] = []
    for payload in args.record_json:
        try:
            raw_records.append(json.loads(payload))
        except json.JSONDecodeError as exc:
            raise SystemExit(f"invalid --record-json payload: {exc.msg}") from exc
    if args.input_jsonl:
        input_path = Path(args.input_jsonl).expanduser().resolve()
        for line in input_path.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line:
                try:
                    raw_records.append(json.loads(line))
                except json.JSONDecodeError as exc:
                    raise SystemExit(f"invalid JSON line in {input_path}: {exc.msg}") from exc
    if not raw_records:
        raw_records.append(build_account_record_from_args(args))

    touched: list[str] = []
    for raw in raw_records:
        try:
            account = upsert_account(state, raw)
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
        touched.append(account.get("account_id", ""))

    save_state(state_path, state)
    print(
        json.dumps(
            {
                "state": str(state_path),
                "target": state.get("target", ""),
                "accounts_total": len(state.get("accounts", [])),
                "touched": touched,
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def cmd_pair(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path, args.target)
    raw_records: list[dict] = []
    for payload in args.record_json:
        try:
            raw_records.append(json.loads(payload))
        except json.JSONDecodeError as exc:
            raise SystemExit(f"invalid --record-json payload: {exc.msg}") from exc
    if args.input_jsonl:
        input_path = Path(args.input_jsonl).expanduser().resolve()
        for line in input_path.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line:
                try:
                    raw_records.append(json.loads(line))
                except json.JSONDecodeError as exc:
                    raise SystemExit(f"invalid JSON line in {input_path}: {exc.msg}") from exc
    if not raw_records:
        raw_records.append(build_pair_record_from_args(args))

    touched: list[str] = []
    for raw in raw_records:
        try:
            pair = upsert_role_pair(state, raw)
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
        touched.append(pair_key(pair.get("attacker", ""), pair.get("victim", ""), pair.get("use_case", "")))

    save_state(state_path, state)
    print(
        json.dumps(
            {
                "state": str(state_path),
                "target": state.get("target", ""),
                "role_pairs_total": len(state.get("role_pairs", [])),
                "touched": touched,
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def cmd_summary(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path)
    summary = summarize_state(state)
    summary["state"] = str(state_path)
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Manage clown21 structured session pool state.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    account = subparsers.add_parser("account", help="Add or update account / role session records.")
    account.add_argument("--state", required=True, help="Path to state/session_pool.json")
    account.add_argument("--target", default="", help="Optional target hint when creating a new state file")
    account.add_argument("--record-json", action="append", default=[], help="Raw account JSON payload (repeatable)")
    account.add_argument("--input-jsonl", default="", help="Optional JSONL file with one account record per line")
    account.add_argument("--role", default="", help="Role label, such as admin/user1/guest")
    account.add_argument("--username", default="", help="Username or identity label")
    account.add_argument("--display-name", default="", help="Optional display name")
    account.add_argument("--role-level", default="unknown", help="high-privilege/standard/low/anonymous/service/unknown")
    account.add_argument("--status", default="active", help="active/expired/error/inactive/blocked")
    account.add_argument("--cookie-ref", default="", help="Ref to cookie artifact, not the cookie value itself")
    account.add_argument("--token-ref", default="", help="Ref to token artifact")
    account.add_argument("--auth-ref", default="", help="Ref to auth material or capture")
    account.add_argument("--session-file", default="", help="Optional session snapshot file path")
    account.add_argument("--user-id", default="", help="Optional user/object identity")
    account.add_argument("--owned-resource-ref", action="append", default=[], help="Owned resource ref")
    account.add_argument("--capability", action="append", default=[], help="Capability tag")
    account.add_argument("--evidence-ref", action="append", default=[], help="Evidence ref")
    account.add_argument("--cleanup-required", action="store_true", help="Mark test-created account/state as requiring cleanup before report")
    account.add_argument("--note", action="append", default=[], help="Free-form note")
    account.set_defaults(func=cmd_account)

    pair = subparsers.add_parser("pair", help="Track cross-role verification readiness or results.")
    pair.add_argument("--state", required=True, help="Path to state/session_pool.json")
    pair.add_argument("--target", default="", help="Optional target hint when creating a new state file")
    pair.add_argument("--record-json", action="append", default=[], help="Raw role-pair JSON payload (repeatable)")
    pair.add_argument("--input-jsonl", default="", help="Optional JSONL file with one pair record per line")
    pair.add_argument("--attacker", default="", help="Attacker role")
    pair.add_argument("--victim", default="", help="Victim role")
    pair.add_argument("--use-case", default="cross-role-check", help="Use case label")
    pair.add_argument("--status", default="needs", help="tested/needs/blocked")
    pair.add_argument("--tested", action="store_true", help="Mark the pair as actually tested")
    pair.add_argument("--evidence-ref", action="append", default=[], help="Evidence ref")
    pair.add_argument("--note", action="append", default=[], help="Free-form note")
    pair.set_defaults(func=cmd_pair)

    summary = subparsers.add_parser("summary", help="Print session pool summary.")
    summary.add_argument("--state", required=True, help="Path to state/session_pool.json")
    summary.set_defaults(func=cmd_summary)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
