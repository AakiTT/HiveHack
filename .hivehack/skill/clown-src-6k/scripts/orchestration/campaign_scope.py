#!/usr/bin/env python3
"""Keep public-discovery assets out of the active target run."""
from __future__ import annotations

import argparse
import json
from urllib.parse import urlparse


DIRECT_SOURCES = {"runtime", "redirect", "js", "auth-parameter", "response"}
PUBLIC_SOURCES = {"public-search", "crt", "dns", "certificate", "wordlist"}


def origin(value: str) -> tuple[str, str, int | None]:
    parsed = urlparse(value if "://" in value else f"https://{value}")
    return parsed.scheme.lower(), (parsed.hostname or "").lower(), parsed.port


def main() -> int:
    parser = argparse.ArgumentParser(description="Classify a discovered origin as direct dependency or separate campaign asset.")
    parser.add_argument("--run-target", required=True)
    parser.add_argument("--candidate", required=True)
    parser.add_argument("--source", choices=sorted(DIRECT_SOURCES | PUBLIC_SOURCES | {"manual"}), required=True)
    args = parser.parse_args()

    target = origin(args.run_target)
    candidate = origin(args.candidate)
    if target == candidate:
        result = {"classification": "same-run", "continue_in_run": True, "reason": "same exact origin"}
    elif args.source in DIRECT_SOURCES:
        result = {"classification": "direct-dependency", "continue_in_run": True, "reason": "origin came from live target behavior; preserve source evidence and namespace artifacts"}
    elif args.source in PUBLIC_SOURCES:
        result = {"classification": "separate-campaign", "continue_in_run": False, "reason": "public discovery is not a direct dependency; create a separate run and report"}
    else:
        result = {"classification": "manual-campaign", "continue_in_run": False, "reason": "manual candidate needs its own campaign/run"}
    result.update({"run_target": args.run_target, "candidate": args.candidate, "source": args.source})
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
