#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse


ASSET_SCHEMA_VERSION = "clown21-asset-layer-v1"
VALID_KINDS = {"api", "page", "asset", "inference", "service", "other"}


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
        if value not in seen:
            seen.add(value)
            ordered.append(value)
    return ordered


def empty_state(target: str = "") -> dict:
    return {
        "schema_version": ASSET_SCHEMA_VERSION,
        "asset_type": "api_inventory",
        "target": target,
        "updated_at": utc_now(),
        "entries": [],
        "sources_seen": [],
        "kinds_seen": [],
        "notes": [],
    }


def load_state(path: Path, target: str = "") -> dict:
    if path.exists():
        state = json.loads(path.read_text(encoding="utf-8"))
    else:
        state = empty_state(target)
    state.setdefault("schema_version", ASSET_SCHEMA_VERSION)
    state.setdefault("asset_type", "api_inventory")
    state.setdefault("target", target or state.get("target", ""))
    state.setdefault("updated_at", utc_now())
    state.setdefault("entries", [])
    state.setdefault("sources_seen", [])
    state.setdefault("kinds_seen", [])
    state.setdefault("notes", [])
    return state


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def normalize_method(value: str | None) -> str:
    return (value or "").strip().upper()


def normalize_kind(value: str | None) -> str:
    lowered = (value or "api").strip().lower()
    return lowered if lowered in VALID_KINDS else "other"


def url_path(value: str) -> str:
    parsed = urlparse(value)
    return parsed.path or value


def normalized_key(entry: dict) -> str:
    kind = normalize_kind(entry.get("kind"))
    method = normalize_method(entry.get("method"))
    url = (entry.get("url") or "").strip()
    return f"{kind}|{method}|{url}"


def next_entry_id(entries: list[dict]) -> str:
    max_id = 0
    for entry in entries:
        raw_id = entry.get("id", "")
        if raw_id.startswith("inventory-"):
            suffix = raw_id.split("-", 1)[-1]
            if suffix.isdigit():
                max_id = max(max_id, int(suffix))
    return f"inventory-{max_id + 1:04d}"


def normalize_entry(raw: dict) -> dict:
    now = utc_now()
    url = str(raw.get("url", "")).strip()
    if not url:
        raise ValueError("inventory entry requires a non-empty url")
    entry = {
        "kind": normalize_kind(raw.get("kind")),
        "url": url,
        "path": str(raw.get("path") or url_path(url)),
        "method": normalize_method(raw.get("method")),
        "source": str(raw.get("source", "")).strip() or "manual",
        "module_hint": str(raw.get("module_hint", "")).strip(),
        "shape_hint": str(raw.get("shape_hint", "")).strip(),
        "auth_hint": str(raw.get("auth_hint", "")).strip(),
        "status_hint": str(raw.get("status_hint", "")).strip(),
        "evidence_refs": dedupe_preserve(ensure_list(raw.get("evidence_refs"))),
        "tags": dedupe_preserve(ensure_list(raw.get("tags"))),
        "notes": dedupe_preserve(ensure_list(raw.get("notes"))),
        "first_seen_at": str(raw.get("first_seen_at", "")).strip() or now,
        "last_seen_at": now,
    }
    return entry


def merge_entry(existing: dict, new_entry: dict) -> dict:
    existing["last_seen_at"] = new_entry["last_seen_at"]
    for field in ["kind", "url", "path", "method", "source", "module_hint", "shape_hint", "auth_hint", "status_hint"]:
        if not existing.get(field) and new_entry.get(field):
            existing[field] = new_entry[field]
    for field in ["evidence_refs", "tags", "notes"]:
        existing[field] = dedupe_preserve(ensure_list(existing.get(field)) + ensure_list(new_entry.get(field)))
    return existing


def upsert_entry(state: dict, raw_entry: dict) -> tuple[str, str]:
    entry = normalize_entry(raw_entry)
    key = normalized_key(entry)
    for existing in state["entries"]:
        if normalized_key(existing) == key:
            merge_entry(existing, entry)
            state["updated_at"] = utc_now()
            state["sources_seen"] = sorted(dedupe_preserve(state["sources_seen"] + [entry["source"]]))
            state["kinds_seen"] = sorted(dedupe_preserve(state["kinds_seen"] + [entry["kind"]]))
            return "updated", existing.get("id", "")

    entry["id"] = next_entry_id(state["entries"])
    state["entries"].append(entry)
    state["updated_at"] = utc_now()
    state["sources_seen"] = sorted(dedupe_preserve(state["sources_seen"] + [entry["source"]]))
    state["kinds_seen"] = sorted(dedupe_preserve(state["kinds_seen"] + [entry["kind"]]))
    return "added", entry["id"]


def summarize_state(state: dict) -> dict:
    entries = state.get("entries") or []
    return {
        "entries_total": len(entries),
        "by_kind": Counter((entry.get("kind") or "unknown") for entry in entries),
        "by_source": Counter((entry.get("source") or "unknown") for entry in entries),
        "by_method": Counter((entry.get("method") or "n/a") for entry in entries),
        "with_auth_hints": sum(1 for entry in entries if entry.get("auth_hint")),
        "preview": sorted(
            entries,
            key=lambda item: (item.get("kind") or "", item.get("source") or "", item.get("url") or ""),
        )[:5],
    }


def build_single_entry_from_args(args: argparse.Namespace) -> dict:
    return {
        "kind": args.kind,
        "url": args.url,
        "method": args.method,
        "source": args.source,
        "module_hint": args.module_hint,
        "shape_hint": args.shape_hint,
        "auth_hint": args.auth_hint,
        "status_hint": args.status_hint,
        "evidence_refs": args.evidence_ref,
        "tags": args.tag,
        "notes": args.note,
    }


def cmd_record(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path, args.target)

    raw_entries: list[dict] = []
    for payload in args.entry_json:
        try:
            raw_entries.append(json.loads(payload))
        except json.JSONDecodeError as exc:
            raise SystemExit(f"invalid --entry-json payload: {exc.msg}") from exc
    if args.input_jsonl:
        jsonl_path = Path(args.input_jsonl).expanduser().resolve()
        for line in jsonl_path.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line:
                try:
                    raw_entries.append(json.loads(line))
                except json.JSONDecodeError as exc:
                    raise SystemExit(f"invalid JSON line in {jsonl_path}: {exc.msg}") from exc
    if not raw_entries:
        if not args.url:
            raise SystemExit("record requires --url when no --entry-json / --input-jsonl is provided")
        raw_entries.append(build_single_entry_from_args(args))

    results = {"added": [], "updated": []}
    for raw_entry in raw_entries:
        try:
            action, entry_id = upsert_entry(state, raw_entry)
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
        results[action].append(entry_id)

    save_state(state_path, state)
    print(
        json.dumps(
            {
                "state": str(state_path),
                "target": state.get("target", ""),
                "entries_total": len(state.get("entries", [])),
                "added": results["added"],
                "updated": results["updated"],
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
    parser = argparse.ArgumentParser(description="Manage clown21 structured API / surface inventory state.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    record = subparsers.add_parser("record", help="Add or update inventory entries.")
    record.add_argument("--state", required=True, help="Path to state/api_inventory.json")
    record.add_argument("--target", default="", help="Optional target hint when creating a new state file")
    record.add_argument("--entry-json", action="append", default=[], help="Raw entry JSON payload (repeatable)")
    record.add_argument("--input-jsonl", default="", help="Optional JSONL file containing one entry per line")
    record.add_argument("--kind", default="api", help="Entry kind: api/page/asset/inference/service/other")
    record.add_argument("--url", default="", help="Entry URL or path")
    record.add_argument("--method", default="", help="HTTP method when applicable")
    record.add_argument("--source", default="manual", help="Discovery source, such as js/page/response/inference/manual")
    record.add_argument("--module-hint", default="", help="Optional module hint")
    record.add_argument("--shape-hint", default="", help="Optional shape hint")
    record.add_argument("--auth-hint", default="", help="Optional auth hint")
    record.add_argument("--status-hint", default="", help="Optional status hint")
    record.add_argument("--evidence-ref", action="append", default=[], help="Evidence file path or ref")
    record.add_argument("--tag", action="append", default=[], help="Free-form tag")
    record.add_argument("--note", action="append", default=[], help="Free-form note")
    record.set_defaults(func=cmd_record)

    summary = subparsers.add_parser("summary", help="Print inventory summary.")
    summary.add_argument("--state", required=True, help="Path to state/api_inventory.json")
    summary.set_defaults(func=cmd_summary)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
