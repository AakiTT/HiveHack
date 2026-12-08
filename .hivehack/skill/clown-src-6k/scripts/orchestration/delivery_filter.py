#!/usr/bin/env python3
"""Produce the only finding set eligible for a final vulnerability list."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


CANONICAL_STATUSES = {
    "lead",
    "primitive-confirmed",
    "conditional-impact",
    "impact-confirmed",
    "observation-only",
    "false-positive",
}
CANONICAL_SEVERITIES = {"critical", "high", "medium", "low", "info"}
REQUIRED_FIELDS = {"id", "target", "signal", "severity", "finding_status", "raw_artifact_path", "evidence"}


def load_jsonl(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    rows: list[dict] = []
    for line_number, raw_line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        line = raw_line.strip()
        if not line:
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"invalid JSONL at line {line_number}: {exc.msg}") from exc
        if not isinstance(row, dict):
            raise ValueError(f"finding at line {line_number} is not an object")
        rows.append(row)
    return rows


def resolve_evidence_path(run_dir: Path, value: object) -> Path | None:
    if not isinstance(value, str) or not value.strip():
        return None
    path = Path(value).expanduser()
    if not path.is_absolute():
        path = run_dir / path
    return path.resolve()


def is_run_evidence(run_dir: Path, path: Path | None) -> bool:
    if path is None or not path.is_file():
        return False
    try:
        path.relative_to(run_dir / "evidence")
        return True
    except ValueError:
        return False


def validate_impact_record(run_dir: Path, row: dict) -> list[str]:
    errors = [f"missing {field}" for field in sorted(REQUIRED_FIELDS) if not row.get(field)]
    severity = str(row.get("severity", "")).lower()
    if severity not in CANONICAL_SEVERITIES:
        errors.append(f"noncanonical severity: {row.get('severity')!r}")
    raw_path = resolve_evidence_path(run_dir, row.get("raw_artifact_path"))
    if not is_run_evidence(run_dir, raw_path):
        errors.append("raw_artifact_path must resolve to an existing file under run/evidence")
    if row.get("impact_proof") != "verified":
        errors.append("impact_proof must be verified")
    impact_evidence = row.get("impact_evidence")
    if not isinstance(impact_evidence, list) or not impact_evidence:
        errors.append("impact_evidence must list at least one raw evidence artifact")
    else:
        invalid = [str(value) for value in impact_evidence if not is_run_evidence(run_dir, resolve_evidence_path(run_dir, value))]
        if invalid:
            errors.append(f"impact_evidence outside run/evidence or missing: {invalid}")
    return errors


def evaluate(run_dir: Path, rows: list[dict]) -> dict:
    eligible: list[dict] = []
    excluded: list[dict] = []
    invalid: list[dict] = []
    for row in rows:
        status = row.get("finding_status")
        identifier = row.get("id", "<missing-id>")
        if status not in CANONICAL_STATUSES:
            invalid.append({"id": identifier, "errors": [f"unsupported finding_status: {status!r}"]})
            continue
        if status != "impact-confirmed":
            excluded.append({"id": identifier, "finding_status": status, "reason": "not impact-confirmed; keep outside the final vulnerability list"})
            continue
        errors = validate_impact_record(run_dir, row)
        if errors:
            invalid.append({"id": identifier, "errors": errors})
            continue
        eligible.append(row)
    return {
        "verdict": "block" if invalid else "allow",
        "delivery_findings": eligible,
        "delivery_finding_ids": [row["id"] for row in eligible],
        "excluded": excluded,
        "invalid": invalid,
        "reason": "impact-confirmed records are delivery-ready" if not invalid else "repair invalid impact-confirmed records before delivery",
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Filter findings into the only set eligible for a final vulnerability list.")
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--findings", default="notes/findings.jsonl", help="Absolute path or run-relative JSONL path.")
    parser.add_argument("--output", default="state/delivery-findings.json", help="Absolute path or run-relative delivery manifest path.")
    args = parser.parse_args()

    run_dir = Path(args.run_dir).expanduser().resolve()
    findings = Path(args.findings).expanduser()
    if not findings.is_absolute():
        findings = run_dir / findings
    output = Path(args.output).expanduser()
    if not output.is_absolute():
        output = run_dir / output
    result = evaluate(run_dir, load_jsonl(findings.resolve()))
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    result["output"] = str(output.resolve())
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["verdict"] == "allow" else 2


if __name__ == "__main__":
    raise SystemExit(main())
