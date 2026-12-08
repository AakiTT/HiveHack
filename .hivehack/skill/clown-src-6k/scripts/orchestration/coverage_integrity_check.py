#!/usr/bin/env python3
"""Check whether clown21 coverage labels have sufficient local evidence."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


VALID_STATUSES = {"verified", "partial", "blocked", "not-applicable", "discovered"}


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def read_json(path: Path) -> dict:
    if not path.exists() or not path.read_text(encoding="utf-8-sig").strip():
        return {}
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_jsonl(path: Path) -> list[dict]:
    if not path.exists():
        return []
    rows = []
    for line in path.read_text(encoding="utf-8-sig").splitlines():
        if line.strip():
            try:
                value = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(value, dict):
                rows.append(value)
    return rows


def modules_from(payload: dict) -> list[dict]:
    modules = payload.get("modules") or payload.get("coverage") or []
    if isinstance(modules, list):
        return [item for item in modules if isinstance(item, dict)]
    if isinstance(modules, dict):
        result = []
        for name, item in modules.items():
            row = dict(item) if isinstance(item, dict) else {"status": item}
            row.setdefault("name", name)
            result.append(row)
        return result
    return []


def present(row: dict, *names: str) -> bool:
    return any(bool(row.get(name)) for name in names)


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only coverage integrity check; it never alters a run or executes tests.")
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--output", default="")
    parser.add_argument("--require-coverage", action="store_true")
    args = parser.parse_args()

    run_dir = Path(args.run_dir).expanduser().resolve()
    coverage_path = run_dir / "state" / "coverage.json"
    coverage = read_json(coverage_path)
    modules = modules_from(coverage)
    findings = {str(row.get("id")): row for row in read_jsonl(run_dir / "notes" / "findings.jsonl") if row.get("id")}
    blockers: list[str] = []
    warnings: list[str] = []

    if not coverage_path.exists():
        message = "state/coverage.json is missing."
        (blockers if args.require_coverage else warnings).append(message)
    if coverage_path.exists() and not modules:
        (blockers if args.require_coverage else warnings).append("coverage.json has no module records.")

    for index, module in enumerate(modules, start=1):
        name = str(module.get("name") or module.get("id") or f"module-{index}")
        status = str(module.get("status") or "").lower()
        if status not in VALID_STATUSES:
            blockers.append(f"{name} has unsupported coverage status: {status or '(empty)'}.")
            continue
        if status == "verified":
            if not present(module, "evidence", "raw_artifact_path", "evidence_paths"):
                blockers.append(f"{name} is verified without raw evidence.")
            if not present(module, "baseline", "baseline_artifact", "baseline_evidence"):
                blockers.append(f"{name} is verified without a baseline record.")
            if not present(module, "variant", "variant_artifact", "validation_evidence"):
                blockers.append(f"{name} is verified without a single-variable validation record.")
            if not present(module, "negative_control", "negative_control_artifact"):
                blockers.append(f"{name} is verified without a negative control record.")
        if status in {"partial", "blocked", "not-applicable"} and not present(module, "reason", "blocker", "not_applicable_reason"):
            blockers.append(f"{name} is {status} without an evidence-backed reason.")
        for finding_id in module.get("finding_ids") or []:
            if str(finding_id) not in findings:
                blockers.append(f"{name} references missing finding {finding_id}.")

    result = {
        "checked_at": now(),
        "run_dir": str(run_dir),
        "modules": len(modules),
        "verified_modules": sum(str(item.get("status", "")).lower() == "verified" for item in modules),
        "verdict": "ready" if not blockers else "incomplete",
        "blockers": blockers,
        "warnings": warnings,
    }
    if args.output:
        output = Path(args.output).expanduser().resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if not blockers else 2


if __name__ == "__main__":
    raise SystemExit(main())
