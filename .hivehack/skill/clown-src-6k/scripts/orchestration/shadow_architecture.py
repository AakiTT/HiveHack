#!/usr/bin/env python3
"""Validate and maintain evidence-backed shadow architecture hypotheses.

The script deliberately does not infer architecture. A model may draft hypotheses, but
this tool accepts only claims linked to raw artifacts inside the current run.
"""
from __future__ import annotations

import argparse
import json
import os
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any


SCHEMA_VERSION = "clown21-shadow-architecture-v1"
EVIDENCE_KINDS = {
    "runtime_request",
    "runtime_response",
    "har",
    "runtime_snapshot",
    "api_inventory",
    "js_bundle",
    "route_table",
    "openapi",
    "source_artifact",
    "server_log",
    "protocol_trace",
    "manual_observation",
}
NODE_KINDS = {
    "actor",
    "entity",
    "service",
    "operation",
    "state",
    "boundary",
    "async_job",
    "external_dependency",
}
CONFIDENCE = {"low", "medium", "high"}
RELATION_STATUS = {"hypothesis", "confirmed", "discarded", "blocked"}
PROBE_FIELDS = {"goal", "variable", "baseline", "variant", "negative_control", "decisive_signal"}


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def read_json(path: Path) -> dict[str, Any]:
    try:
        payload = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError as exc:
        raise ValueError(f"missing JSON input: {path}") from exc
    except json.JSONDecodeError as exc:
        raise ValueError(f"invalid JSON in {path}: {exc}") from exc
    if not isinstance(payload, dict):
        raise ValueError("top-level JSON value must be an object")
    return payload


def atomic_write(path: Path, payload: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False, dir=path.parent, suffix=".tmp") as handle:
        json.dump(payload, handle, indent=2, ensure_ascii=False)
        handle.write("\n")
        temp_path = Path(handle.name)
    os.replace(temp_path, path)


def nonempty_string(value: Any, label: str) -> str:
    if not isinstance(value, str) or not value.strip():
        raise ValueError(f"{label} must be a non-empty string")
    return value.strip()


def string_list(value: Any, label: str) -> list[str]:
    if not isinstance(value, list) or not value:
        raise ValueError(f"{label} must be a non-empty array")
    result = [nonempty_string(item, f"{label} item") for item in value]
    if len(result) != len(set(result)):
        raise ValueError(f"{label} contains duplicates")
    return result


def relative_evidence_path(run_dir: Path, raw_path: str) -> str:
    evidence_root = (run_dir / "evidence").resolve()
    candidate = Path(raw_path).expanduser()
    if not candidate.is_absolute():
        candidate = run_dir / candidate
    candidate = candidate.resolve()
    try:
        relative = candidate.relative_to(evidence_root)
    except ValueError as exc:
        raise ValueError(f"artifact must stay under {evidence_root}: {raw_path}") from exc
    if not candidate.is_file():
        raise ValueError(f"artifact does not exist or is not a file: {candidate}")
    return str(Path("evidence") / relative)


def validate_evidence(rows: Any, run_dir: Path) -> tuple[list[dict[str, Any]], set[str]]:
    if not isinstance(rows, list) or not rows:
        raise ValueError("evidence must be a non-empty array")
    normalized: list[dict[str, Any]] = []
    ids: set[str] = set()
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            raise ValueError(f"evidence[{index}] must be an object")
        evidence_id = nonempty_string(row.get("id"), f"evidence[{index}].id")
        if evidence_id in ids:
            raise ValueError(f"duplicate evidence id: {evidence_id}")
        kind = nonempty_string(row.get("kind"), f"evidence[{index}].kind")
        if kind not in EVIDENCE_KINDS:
            raise ValueError(f"unsupported evidence kind: {kind}")
        artifact = relative_evidence_path(run_dir, nonempty_string(row.get("artifact"), f"evidence[{index}].artifact"))
        normalized.append(
            {
                "id": evidence_id,
                "kind": kind,
                "artifact": artifact,
                "summary": str(row.get("summary", "")).strip(),
            }
        )
        ids.add(evidence_id)
    return normalized, ids


def validate_nodes(rows: Any, evidence_ids: set[str]) -> tuple[list[dict[str, Any]], set[str]]:
    if not isinstance(rows, list) or not rows:
        raise ValueError("nodes must be a non-empty array")
    normalized: list[dict[str, Any]] = []
    ids: set[str] = set()
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            raise ValueError(f"nodes[{index}] must be an object")
        node_id = nonempty_string(row.get("id"), f"nodes[{index}].id")
        if node_id in ids:
            raise ValueError(f"duplicate node id: {node_id}")
        kind = nonempty_string(row.get("kind"), f"nodes[{index}].kind")
        if kind not in NODE_KINDS:
            raise ValueError(f"unsupported node kind: {kind}")
        confidence = str(row.get("confidence", "medium")).strip().lower()
        if confidence not in CONFIDENCE:
            raise ValueError(f"nodes[{index}].confidence must be one of {sorted(CONFIDENCE)}")
        evidence = string_list(row.get("evidence"), f"nodes[{index}].evidence")
        unknown = set(evidence).difference(evidence_ids)
        if unknown:
            raise ValueError(f"nodes[{index}] references unknown evidence: {sorted(unknown)}")
        normalized.append(
            {
                "id": node_id,
                "kind": kind,
                "label": nonempty_string(row.get("label"), f"nodes[{index}].label"),
                "confidence": confidence,
                "evidence": evidence,
                "notes": str(row.get("notes", "")).strip(),
            }
        )
        ids.add(node_id)
    return normalized, ids


def validate_probe(row: Any, label: str) -> dict[str, str]:
    if not isinstance(row, dict):
        raise ValueError(f"{label}.probe must be an object")
    missing = sorted(field for field in PROBE_FIELDS if not str(row.get(field, "")).strip())
    if missing:
        raise ValueError(f"{label}.probe missing: {', '.join(missing)}")
    return {field: str(row[field]).strip() for field in sorted(PROBE_FIELDS)}


def validate_relations(rows: Any, node_ids: set[str], evidence_ids: set[str]) -> list[dict[str, Any]]:
    if not isinstance(rows, list) or not rows:
        raise ValueError("relations must be a non-empty array")
    normalized: list[dict[str, Any]] = []
    ids: set[str] = set()
    for index, row in enumerate(rows, start=1):
        if not isinstance(row, dict):
            raise ValueError(f"relations[{index}] must be an object")
        relation_id = nonempty_string(row.get("id"), f"relations[{index}].id")
        if relation_id in ids:
            raise ValueError(f"duplicate relation id: {relation_id}")
        source = nonempty_string(row.get("from"), f"relations[{index}].from")
        target = nonempty_string(row.get("to"), f"relations[{index}].to")
        if source not in node_ids or target not in node_ids:
            raise ValueError(f"relations[{index}] endpoints must reference known nodes")
        status = str(row.get("status", "hypothesis")).strip().lower()
        if status not in RELATION_STATUS:
            raise ValueError(f"relations[{index}].status must be one of {sorted(RELATION_STATUS)}")
        confidence = str(row.get("confidence", "medium")).strip().lower()
        if confidence not in CONFIDENCE:
            raise ValueError(f"relations[{index}].confidence must be one of {sorted(CONFIDENCE)}")
        evidence = string_list(row.get("evidence"), f"relations[{index}].evidence")
        unknown = set(evidence).difference(evidence_ids)
        if unknown:
            raise ValueError(f"relations[{index}] references unknown evidence: {sorted(unknown)}")
        verification = [str(item).strip() for item in row.get("verification_evidence", []) if str(item).strip()]
        if set(verification).difference(evidence_ids):
            raise ValueError(f"relations[{index}] verification references unknown evidence")
        if status == "confirmed" and not verification:
            raise ValueError(f"relations[{index}] confirmed status requires verification_evidence")
        normalized.append(
            {
                "id": relation_id,
                "from": source,
                "to": target,
                "kind": nonempty_string(row.get("kind"), f"relations[{index}].kind"),
                "status": status,
                "confidence": confidence,
                "evidence": evidence,
                "verification_evidence": verification,
                "probe": validate_probe(row.get("probe"), f"relations[{index}]"),
                "impact_hint": str(row.get("impact_hint", "")).strip(),
                "notes": str(row.get("notes", "")).strip(),
            }
        )
        ids.add(relation_id)
    return normalized


def build_state(run_dir: Path, draft: dict[str, Any]) -> dict[str, Any]:
    target = nonempty_string(draft.get("target"), "target")
    evidence, evidence_ids = validate_evidence(draft.get("evidence"), run_dir)
    nodes, node_ids = validate_nodes(draft.get("nodes"), evidence_ids)
    relations = validate_relations(draft.get("relations"), node_ids, evidence_ids)
    return {
        "schema_version": SCHEMA_VERSION,
        "target": target,
        "run_dir": str(run_dir),
        "created_at": now(),
        "updated_at": now(),
        "evidence": evidence,
        "nodes": nodes,
        "relations": relations,
        "invariants": {
            "architecture_is_hypothesis_not_source_recovery": True,
            "model_inference_is_not_evidence": True,
            "confirmed_relation_requires_runtime_verification": True,
        },
    }


def relation_priority(relation: dict[str, Any]) -> tuple[int, int, str]:
    confidence_weight = {"high": 3, "medium": 2, "low": 1}[relation["confidence"]]
    impact_weight = 1 if relation.get("impact_hint") else 0
    return (-confidence_weight, -impact_weight, relation["id"])


def validate_state(payload: dict[str, Any]) -> None:
    if payload.get("schema_version") != SCHEMA_VERSION:
        raise ValueError("unsupported shadow architecture state schema")
    if not isinstance(payload.get("relations"), list) or not isinstance(payload.get("evidence"), list):
        raise ValueError("state is missing relations or evidence")


def command_validate(args: argparse.Namespace) -> int:
    run_dir = Path(args.run_dir).expanduser().resolve()
    if not (run_dir / "evidence").is_dir():
        raise ValueError(f"run directory has no evidence directory: {run_dir}")
    state = build_state(run_dir, read_json(Path(args.input).expanduser().resolve()))
    output = Path(args.output).expanduser().resolve()
    atomic_write(output, state)
    print(json.dumps({"result": "validated", "state": str(output), "nodes": len(state["nodes"]), "relations": len(state["relations"])}, ensure_ascii=False))
    return 0


def command_plan(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = read_json(state_path)
    validate_state(state)
    limit = max(1, args.limit)
    queue = [row for row in state["relations"] if row.get("status") == "hypothesis"]
    queue.sort(key=relation_priority)
    print(json.dumps({"state": str(state_path), "queue": queue[:limit], "remaining": max(0, len(queue) - limit)}, indent=2, ensure_ascii=False))
    return 0


def command_record(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = read_json(state_path)
    validate_state(state)
    evidence_ids = {row["id"] for row in state["evidence"]}
    provided = string_list(args.verification_evidence, "verification evidence")
    unknown = set(provided).difference(evidence_ids)
    if unknown:
        raise ValueError(f"unknown verification evidence: {sorted(unknown)}")
    status = args.status.strip().lower()
    if status not in {"confirmed", "discarded", "blocked"}:
        raise ValueError("record status must be confirmed, discarded, or blocked")
    relation = next((row for row in state["relations"] if row.get("id") == args.relation_id), None)
    if relation is None:
        raise ValueError(f"unknown relation id: {args.relation_id}")
    relation["status"] = status
    relation["verification_evidence"] = provided
    relation["verdict_note"] = args.note.strip()
    relation["verified_at"] = now()
    state["updated_at"] = now()
    atomic_write(state_path, state)
    print(json.dumps({"result": "recorded", "relation_id": relation["id"], "status": status}, ensure_ascii=False))
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="Validate evidence-backed shadow architecture hypotheses.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    validate = subparsers.add_parser("validate", help="Validate a model-produced draft against raw evidence.")
    validate.add_argument("--run-dir", required=True)
    validate.add_argument("--input", required=True)
    validate.add_argument("--output", required=True)

    plan = subparsers.add_parser("plan", help="List the highest-priority unverified relations.")
    plan.add_argument("--state", required=True)
    plan.add_argument("--limit", type=int, default=1)

    record = subparsers.add_parser("record", help="Attach real verification evidence to a relation verdict.")
    record.add_argument("--state", required=True)
    record.add_argument("--relation-id", required=True)
    record.add_argument("--status", required=True)
    record.add_argument("--verification-evidence", action="append", required=True)
    record.add_argument("--note", default="")

    args = parser.parse_args()
    try:
        if args.command == "validate":
            return command_validate(args)
        if args.command == "plan":
            return command_plan(args)
        return command_record(args)
    except ValueError as exc:
        print(json.dumps({"error": str(exc)}, ensure_ascii=False))
        return 2


if __name__ == "__main__":
    raise SystemExit(main())
