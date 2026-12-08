#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


CONFIDENCE = {"low", "medium", "high"}
STATUS = {"open", "active", "validated", "rejected", "paused", "observation"}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8").splitlines():
        if line.strip():
            rows.append(json.loads(line))
    return rows


def write_jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")


def next_id(rows: list[dict], prefix: str) -> str:
    max_num = 0
    for row in rows:
        value = row.get("id", "")
        if value.startswith(prefix + "-"):
            try:
                max_num = max(max_num, int(value.split("-")[-1]))
            except ValueError:
                continue
    return f"{prefix}-{max_num + 1:04d}"


def normalize_list(values: list[str]) -> list[str]:
    return [value.strip() for value in values if value and value.strip()]


def find_row(rows: list[dict], row_id: str) -> dict | None:
    for row in rows:
        if row.get("id") == row_id:
            return row
    return None


def add_hypothesis(args) -> int:
    ledger_path = Path(args.ledger).expanduser().resolve()
    rows = read_jsonl(ledger_path)
    row = {
        "id": next_id(rows, "hyp"),
        "created_at": utc_now(),
        "updated_at": utc_now(),
        "target": args.target,
        "phase": args.phase,
        "based_on": normalize_list(args.based_on),
        "hypothesis": args.hypothesis,
        "category": args.category,
        "confidence": args.confidence,
        "smallest_probe": args.smallest_probe,
        "success_if": args.success_if,
        "fail_if": args.fail_if,
        "unknowns": normalize_list(args.unknown),
        "notes": normalize_list(args.note),
        "status": args.status,
        "active": args.status == "active",
    }
    if row["active"]:
        for item in rows:
            item["active"] = False
    rows.append(row)
    write_jsonl(ledger_path, rows)
    print(json.dumps({"result": "added", "hypothesis": row}, indent=2, ensure_ascii=False))
    return 0


def update_hypothesis(args) -> int:
    ledger_path = Path(args.ledger).expanduser().resolve()
    rows = read_jsonl(ledger_path)
    row = find_row(rows, args.hypothesis_id)
    if not row:
        print(json.dumps({"error": f"hypothesis not found: {args.hypothesis_id}"}, ensure_ascii=False))
        return 1

    if args.confidence:
        row["confidence"] = args.confidence
    if args.status:
        row["status"] = args.status
        row["active"] = args.status == "active"
    if args.smallest_probe:
        row["smallest_probe"] = args.smallest_probe
    if args.success_if:
        row["success_if"] = args.success_if
    if args.fail_if:
        row["fail_if"] = args.fail_if
    if args.append_unknown:
        row.setdefault("unknowns", [])
        row["unknowns"] = normalize_list(row["unknowns"] + args.append_unknown)
    if args.append_note:
        row.setdefault("notes", [])
        row["notes"] = normalize_list(row["notes"] + args.append_note)
    row["updated_at"] = utc_now()

    if row.get("active"):
        for item in rows:
            if item.get("id") != row["id"]:
                item["active"] = False

    write_jsonl(ledger_path, rows)
    print(json.dumps({"result": "updated", "hypothesis": row}, indent=2, ensure_ascii=False))
    return 0


def add_decision(args) -> int:
    ledger_path = Path(args.ledger).expanduser().resolve()
    decision_path = Path(args.decisions).expanduser().resolve()
    rows = read_jsonl(ledger_path)
    chosen = find_row(rows, args.hypothesis_id)
    if not chosen:
        print(json.dumps({"error": f"hypothesis not found: {args.hypothesis_id}"}, ensure_ascii=False))
        return 1

    decisions = read_jsonl(decision_path)
    row = {
        "id": next_id(decisions, "dec"),
        "created_at": utc_now(),
        "target": args.target or chosen.get("target", ""),
        "phase": args.phase or chosen.get("phase", ""),
        "chosen_hypothesis": chosen["id"],
        "reason": args.reason,
        "action": args.action,
        "rejected_options": normalize_list(args.rejected_option),
        "expected_signal": args.expected_signal,
        "stop_if": args.stop_if,
    }
    decisions.append(row)
    write_jsonl(decision_path, decisions)

    if args.mark_active:
        for item in rows:
            item["active"] = item.get("id") == chosen["id"]
            if item["active"] and item.get("status") == "open":
                item["status"] = "active"
            item["updated_at"] = utc_now()
        write_jsonl(ledger_path, rows)

    print(json.dumps({"result": "decided", "decision": row}, indent=2, ensure_ascii=False))
    return 0


def summary(args) -> int:
    ledger_path = Path(args.ledger).expanduser().resolve()
    rows = read_jsonl(ledger_path)
    decisions = read_jsonl(Path(args.decisions).expanduser().resolve()) if args.decisions else []
    active = [row for row in rows if row.get("active")]
    open_rows = [row for row in rows if row.get("status") in {"open", "active"}]
    result = {
        "ledger": str(ledger_path),
        "hypothesis_count": len(rows),
        "open_count": len(open_rows),
        "active_hypotheses": active,
        "latest_decision": decisions[-1] if decisions else {},
    }
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Maintain a lightweight hypothesis / decision ledger.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    add = subparsers.add_parser("add", help="Add a new hypothesis")
    add.add_argument("--ledger", required=True)
    add.add_argument("--target", default="")
    add.add_argument("--phase", default="discover")
    add.add_argument("--based-on", action="append", default=[])
    add.add_argument("--hypothesis", required=True)
    add.add_argument("--category", default="unknown")
    add.add_argument("--confidence", choices=sorted(CONFIDENCE), default="medium")
    add.add_argument("--smallest-probe", required=True)
    add.add_argument("--success-if", required=True)
    add.add_argument("--fail-if", required=True)
    add.add_argument("--unknown", action="append", default=[])
    add.add_argument("--note", action="append", default=[])
    add.add_argument("--status", choices=sorted(STATUS), default="open")

    update = subparsers.add_parser("update", help="Update an existing hypothesis")
    update.add_argument("--ledger", required=True)
    update.add_argument("--hypothesis-id", required=True)
    update.add_argument("--confidence", choices=sorted(CONFIDENCE), default="")
    update.add_argument("--status", choices=sorted(STATUS), default="")
    update.add_argument("--smallest-probe", default="")
    update.add_argument("--success-if", default="")
    update.add_argument("--fail-if", default="")
    update.add_argument("--append-unknown", action="append", default=[])
    update.add_argument("--append-note", action="append", default=[])

    decide = subparsers.add_parser("decide", help="Write a decision choosing one hypothesis")
    decide.add_argument("--ledger", required=True)
    decide.add_argument("--decisions", required=True)
    decide.add_argument("--hypothesis-id", required=True)
    decide.add_argument("--reason", required=True)
    decide.add_argument("--action", required=True)
    decide.add_argument("--expected-signal", default="")
    decide.add_argument("--stop-if", default="")
    decide.add_argument("--rejected-option", action="append", default=[])
    decide.add_argument("--target", default="")
    decide.add_argument("--phase", default="")
    decide.add_argument("--mark-active", action="store_true")

    show = subparsers.add_parser("summary", help="Summarize current hypothesis state")
    show.add_argument("--ledger", required=True)
    show.add_argument("--decisions", default="")

    args = parser.parse_args()
    if args.command == "add":
        return add_hypothesis(args)
    if args.command == "update":
        return update_hypothesis(args)
    if args.command == "decide":
        return add_decision(args)
    return summary(args)


if __name__ == "__main__":
    raise SystemExit(main())
