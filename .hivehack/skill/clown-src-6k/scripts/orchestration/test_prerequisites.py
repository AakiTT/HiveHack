#!/usr/bin/env python3
"""Maintain local test prerequisites for an clown21 run; never sends requests."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


AVAILABLE_STATUSES = {"available", "ready", "active"}
KINDS = {"identity", "object", "state", "runtime"}
PROFILES = {
    "authenticated-workflow": {"identity": 1, "object": 2, "state": 1, "runtime": 1},
    "cross-identity-authz": {"identity": 2, "object": 2, "state": 1, "runtime": 1},
    "async-integration": {"identity": 1, "object": 2, "state": 1, "runtime": 1},
    "runtime-protocol": {"runtime": 1},
    "source-runtime-correlation": {"runtime": 1},
}


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_state(path: Path) -> dict:
    if not path.exists() or not path.read_text(encoding="utf-8-sig").strip():
        return {"schema_version": "clown21-test-prerequisites-v1", "entries": []}
    payload = json.loads(path.read_text(encoding="utf-8-sig"))
    if not isinstance(payload, dict) or not isinstance(payload.get("entries", []), list):
        raise ValueError("prerequisite state must be an object with an entries list")
    payload.setdefault("schema_version", "clown21-test-prerequisites-v1")
    return payload


def write_state(path: Path, payload: dict) -> None:
    payload["updated_at"] = now()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def parse_requirement(value: str) -> tuple[str, int]:
    separator = ":" if ":" in value else "="
    if separator not in value:
        raise ValueError(f"invalid requirement {value!r}; use kind:count")
    kind, raw_count = (item.strip().lower() for item in value.split(separator, 1))
    if kind not in KINDS:
        raise ValueError(f"unsupported prerequisite kind: {kind}")
    count = int(raw_count)
    if count < 1:
        raise ValueError("requirement count must be positive")
    return kind, count


def requirements_for(profile: str, custom: list[str]) -> dict[str, int]:
    requirements = dict(PROFILES.get(profile, {}))
    for value in custom:
        kind, count = parse_requirement(value)
        requirements[kind] = max(requirements.get(kind, 0), count)
    return requirements


def available_counts(entries: list[dict]) -> dict[str, int]:
    result = {kind: 0 for kind in KINDS}
    seen: set[tuple[str, str]] = set()
    for entry in entries:
        kind = str(entry.get("kind", "")).lower()
        identifier = str(entry.get("id", "")).strip()
        status = str(entry.get("status", "available")).lower()
        if kind in KINDS and identifier and status in AVAILABLE_STATUSES and (kind, identifier) not in seen:
            result[kind] += 1
            seen.add((kind, identifier))
    return result


def cmd_init(args: argparse.Namespace) -> int:
    path = Path(args.state).expanduser().resolve()
    payload = load_state(path)
    write_state(path, payload)
    print(json.dumps({"state": str(path), "entries": len(payload["entries"])}, ensure_ascii=False))
    return 0


def cmd_record(args: argparse.Namespace) -> int:
    kind = args.kind.lower()
    if kind not in KINDS:
        raise ValueError(f"unsupported prerequisite kind: {kind}")
    path = Path(args.state).expanduser().resolve()
    payload = load_state(path)
    entry = {
        "kind": kind,
        "id": args.id,
        "label": args.label or args.id,
        "status": args.status,
        "evidence": args.evidence,
        "recorded_at": now(),
    }
    entries = [item for item in payload["entries"] if not (item.get("kind") == kind and item.get("id") == args.id)]
    entries.append(entry)
    payload["entries"] = entries
    write_state(path, payload)
    print(json.dumps({"state": str(path), "recorded": entry}, ensure_ascii=False))
    return 0


def cmd_status(args: argparse.Namespace) -> int:
    path = Path(args.state).expanduser().resolve()
    payload = load_state(path)
    requirements = requirements_for(args.profile, args.require)
    counts = available_counts(payload["entries"])
    missing = {kind: count - counts.get(kind, 0) for kind, count in requirements.items() if counts.get(kind, 0) < count}
    result = {
        "state": str(path),
        "profile": args.profile or "custom",
        "requirements": requirements,
        "available": counts,
        "missing": missing,
        "verdict": "ready" if not missing else "partial",
    }
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if not missing else 2


def main() -> int:
    parser = argparse.ArgumentParser(description="Record and verify local test prerequisites without controlling execution.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    init = subparsers.add_parser("init")
    init.add_argument("--state", required=True)
    init.set_defaults(func=cmd_init)

    record = subparsers.add_parser("record")
    record.add_argument("--state", required=True)
    record.add_argument("--kind", required=True, choices=sorted(KINDS))
    record.add_argument("--id", required=True)
    record.add_argument("--label", default="")
    record.add_argument("--status", default="available", choices=sorted(AVAILABLE_STATUSES | {"blocked", "retired"}))
    record.add_argument("--evidence", default="")
    record.set_defaults(func=cmd_record)

    status = subparsers.add_parser("status")
    status.add_argument("--state", required=True)
    status.add_argument("--profile", choices=sorted(PROFILES), default="")
    status.add_argument("--require", action="append", default=[], help="kind:count; may be repeated")
    status.set_defaults(func=cmd_status)

    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
