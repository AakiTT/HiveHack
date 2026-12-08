#!/usr/bin/env python3
"""Detect reports that predate execution evidence or derived state."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


TRACKED_DIRECTORIES = ("evidence", "notes", "state")


def main() -> int:
    parser = argparse.ArgumentParser(description="Block a final report when newer execution artifacts exist.")
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--report", required=True)
    args = parser.parse_args()

    run_dir = Path(args.run_dir).expanduser().resolve()
    report = Path(args.report).expanduser().resolve()
    if not report.is_file():
        result = {"verdict": "block", "reason": f"report is missing: {report}", "newer_artifacts": []}
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 2
    report_mtime = report.stat().st_mtime
    newer: list[str] = []
    for name in TRACKED_DIRECTORIES:
        directory = run_dir / name
        if not directory.is_dir():
            continue
        for path in directory.rglob("*"):
            if path.is_file() and path.stat().st_mtime > report_mtime:
                newer.append(str(path.relative_to(run_dir)))
    newer.sort()
    result = {
        "verdict": "block" if newer else "allow",
        "report": str(report),
        "newer_artifacts": newer,
        "reason": "report predates execution artifacts; rebuild it from current evidence" if newer else "report is newer than tracked execution artifacts",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if not newer else 2


if __name__ == "__main__":
    raise SystemExit(main())
