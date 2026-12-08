#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


FINDING_STATUSES = {"lead", "primitive-confirmed", "conditional-impact", "impact-confirmed", "false-positive"}
OBSERVATION_STATUSES = {"observation", "observation-only", "info", "informational"}
REQUIRED_FINDING_FIELDS = {"id", "target", "phase", "tool", "signal", "severity", "confidence", "finding_status", "raw_artifact_path", "evidence", "next_steps"}
CLEAN_STATUSES = {"clean", "verified-clean", "not-required", "not-created", "rolled-back"}


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def read_json(path: Path) -> dict:
    if not path.exists() or not path.read_text(encoding="utf-8-sig").strip():
        return {}
    return json.loads(path.read_text(encoding="utf-8-sig"))


def read_jsonl(path: Path, blockers: list[str], label: str) -> list[dict]:
    if not path.exists() or not path.read_text(encoding="utf-8-sig").strip():
        return []
    rows: list[dict] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            payload = json.loads(line)
        except json.JSONDecodeError as exc:
            blockers.append(f"{label} has invalid JSON on line {line_number}: {exc.msg}.")
            continue
        if not isinstance(payload, dict):
            blockers.append(f"{label} line {line_number} is not an object.")
            continue
        rows.append(payload)
    return rows


def resolve_artifact(run_dir: Path, value: object) -> Path | None:
    text = str(value or "").strip()
    if not text:
        return None
    candidate = Path(text).expanduser()
    if not candidate.is_absolute():
        candidate = run_dir / candidate
    return candidate.resolve()


def is_under(path: Path, root: Path) -> bool:
    try:
        path.relative_to(root)
        return True
    except ValueError:
        return False


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only clown21 artifact consistency check. It never controls execution.")
    parser.add_argument("--run-dir", required=True, help="clown21 artifact directory to inspect.")
    parser.add_argument("--output", default="", help="Optional JSON result file.")
    args = parser.parse_args()

    run_dir = Path(args.run_dir).expanduser().resolve()
    evidence_dir = run_dir / "evidence"
    notes_dir = run_dir / "notes"
    state_dir = run_dir / "state"
    blockers: list[str] = []
    warnings: list[str] = []

    if not run_dir.is_dir():
        blockers.append(f"run directory does not exist: {run_dir}")
    manifest = read_json(run_dir / "manifest.json")
    findings = read_jsonl(notes_dir / "findings.jsonl", blockers, "findings.jsonl")
    observations = read_jsonl(notes_dir / "observations.jsonl", blockers, "observations.jsonl")
    cleanup = read_jsonl(notes_dir / "cleanup.jsonl", blockers, "cleanup.jsonl")

    for index, row in enumerate(findings, start=1):
        label = str(row.get("id") or f"finding-{index}")
        status = str(row.get("finding_status") or row.get("status") or row.get("level") or "").lower()
        if status in OBSERVATION_STATUSES:
            blockers.append(f"{label} is an observation stored in findings.jsonl; move it to observations.jsonl.")
        elif status not in FINDING_STATUSES:
            blockers.append(f"{label} has unsupported finding_status={status or '(empty)'}.")
        missing = sorted(field for field in REQUIRED_FINDING_FIELDS if not row.get(field))
        if missing:
            blockers.append(f"{label} is missing required fields: {', '.join(missing)}.")
        artifact = resolve_artifact(run_dir, row.get("raw_artifact_path"))
        if artifact is None or not artifact.is_file():
            blockers.append(f"{label} does not reference an existing raw artifact.")
        elif not is_under(artifact, evidence_dir):
            blockers.append(f"{label} raw artifact must be under the run evidence directory.")

    for index, row in enumerate(observations, start=1):
        label = str(row.get("id") or f"observation-{index}")
        status = str(row.get("finding_status") or row.get("status") or row.get("level") or "observation-only").lower()
        if status not in OBSERVATION_STATUSES:
            blockers.append(f"{label} is not an observation but is stored in observations.jsonl.")

    newest_record = max((path.stat().st_mtime for path in (notes_dir / "findings.jsonl", notes_dir / "observations.jsonl") if path.exists()), default=0)
    stale_state = []
    for filename in ("summary.json", "coverage.json"):
        path = state_dir / filename
        if findings and (not path.exists() or path.stat().st_mtime < newest_record):
            stale_state.append(filename)
    if stale_state:
        blockers.append("derived state is stale relative to findings: " + ", ".join(stale_state) + ".")

    report_path = run_dir / "reports" / "report.md"
    if findings and (not report_path.exists() or "Pentest Report Stub" in report_path.read_text(encoding="utf-8-sig", errors="ignore")):
        blockers.append("findings exist but report.md is still missing or a stub.")
    if findings and str(manifest.get("status", "")).lower() == "initialized":
        blockers.append("manifest is still initialized after findings were recorded.")
    if findings and not (notes_dir / "decisions.jsonl").exists():
        warnings.append("findings exist without decisions.jsonl; the branch choice cannot be replayed.")
    if findings and not (notes_dir / "branch-state.json").exists():
        warnings.append("findings exist without branch-state.json; progress cannot be resumed safely.")

    pending_cleanup = [str(row.get("resource") or row.get("entry_id") or "unnamed") for row in cleanup if str(row.get("status", "")).lower() not in CLEAN_STATUSES]
    if pending_cleanup:
        blockers.append("cleanup ledger has unresolved resources: " + ", ".join(pending_cleanup) + ".")

    result = {
        "checked_at": now(),
        "run_dir": str(run_dir),
        "verdict": "ready" if not blockers else "incomplete",
        "findings": len(findings),
        "observations": len(observations),
        "cleanup_entries": len(cleanup),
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
