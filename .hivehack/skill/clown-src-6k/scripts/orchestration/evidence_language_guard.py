#!/usr/bin/env python3
"""Reject hype claims that are not backed by impact-confirmed evidence.

This is a language/record guard, not a vulnerability detector.  It prevents
progress labels, artifact filenames, or HTTP 200 responses from being reused
as if they were proof of impact.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any


HYPE_RE = re.compile(
    r"关键发现|关键突破|重大突破|重要突破|确认漏洞|突破成功|高危漏洞|严重漏洞|"
    r"\b(?:CONFIRMED|POTENTIAL|BREAKTHROUGH|CRITICAL)\b",
    re.IGNORECASE,
)
CLAIM_FIELDS = ("title", "summary", "headline", "claim", "status_label", "notes")


def load_jsonl(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        return []
    rows: list[dict[str, Any]] = []
    for line_no, raw in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), 1):
        if not raw.strip():
            continue
        value = json.loads(raw)
        if not isinstance(value, dict):
            raise ValueError(f"line {line_no} is not an object")
        rows.append(value)
    return rows


def validate_rows(rows: list[dict[str, Any]]) -> dict[str, Any]:
    errors: list[dict[str, Any]] = []
    warnings: list[dict[str, Any]] = []
    for row in rows:
        status = str(row.get("finding_status", "")).lower()
        identifier = row.get("id", "<missing-id>")
        text = " ".join(str(row.get(field, "")) for field in CLAIM_FIELDS)
        if HYPE_RE.search(text) and not (
            status == "impact-confirmed" and row.get("impact_proof") == "verified"
        ):
            errors.append(
                {
                    "id": identifier,
                    "reason": "hype claim requires finding_status=impact-confirmed and impact_proof=verified",
                }
            )
        raw_path = str(row.get("raw_artifact_path", ""))
        if status != "impact-confirmed" and Path(raw_path).name.lower().startswith(("vuln-", "confirmed-")):
            warnings.append(
                {
                    "id": identifier,
                    "reason": "artifact name implies a confirmed vulnerability; rename to obs-/lead-/primitive-",
                }
            )
    return {
        "verdict": "block" if errors else "allow",
        "errors": errors,
        "warnings": warnings,
        "checked": len(rows),
    }


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--findings", required=True, help="JSONL findings file")
    parser.add_argument("--strict", action="store_true", help="return non-zero on hype errors")
    args = parser.parse_args()
    findings_path = Path(args.findings).expanduser().resolve()
    if not findings_path.is_file():
        result = {
            "verdict": "block",
            "errors": [{"reason": f"structured findings file is missing: {findings_path}"}],
            "warnings": [],
            "checked": 0,
        }
    else:
        result = validate_rows(load_jsonl(findings_path))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 2 if args.strict and result["verdict"] == "block" else 0


if __name__ == "__main__":
    raise SystemExit(main())
