#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse


ASSET_SCHEMA_VERSION = "clown21-asset-layer-v1"
PRIVILEGED_ROLE_TOKENS = ("admin", "root", "super", "owner", "ops", "sec", "audit", "system", "manager")
ANON_ROLE_TOKENS = ("anon", "anonymous", "guest", "public", "unauth")
PRIVILEGED_PATH_PATTERN = re.compile(r"/(admin|manage|root|internal|system|console|ops|config)(/|$)", re.I)
ANOMALY_SEVERITY_ORDER = {"critical": 0, "high": 1, "medium": 2, "low": 3, "info": 4}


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
        "asset_type": "permission_matrix",
        "target": target,
        "updated_at": utc_now(),
        "roles": [],
        "endpoints": [],
        "notes": [],
    }


def load_state(path: Path, target: str = "") -> dict:
    if path.exists():
        state = json.loads(path.read_text(encoding="utf-8"))
    else:
        state = empty_state(target)
    state.setdefault("schema_version", ASSET_SCHEMA_VERSION)
    state.setdefault("asset_type", "permission_matrix")
    state.setdefault("target", target or state.get("target", ""))
    state.setdefault("updated_at", utc_now())
    state.setdefault("roles", [])
    state.setdefault("endpoints", [])
    state.setdefault("notes", [])
    return state


def save_state(path: Path, state: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(state, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def normalize_method(value: str | None) -> str:
    return (value or "").strip().upper() or "GET"


def url_path(value: str) -> str:
    parsed = urlparse(value)
    return parsed.path or value


def classify_role(role: str) -> str:
    lowered = role.strip().lower()
    if any(token in lowered for token in PRIVILEGED_ROLE_TOKENS):
        return "privileged"
    if any(token in lowered for token in ANON_ROLE_TOKENS):
        return "anonymous"
    return "standard"


def classify_outcome(status_code: int) -> str:
    if 200 <= status_code <= 299:
        return "allow"
    if 300 <= status_code <= 399:
        return "redirect"
    if status_code in {401, 403}:
        return "deny"
    if status_code == 404:
        return "missing"
    if status_code >= 500:
        return "server_error"
    return "unknown"


def next_endpoint_id(endpoints: list[dict]) -> str:
    max_id = 0
    for endpoint in endpoints:
        raw_id = endpoint.get("endpoint_id", "")
        if raw_id.startswith("endpoint-"):
            suffix = raw_id.split("-", 1)[-1]
            if suffix.isdigit():
                max_id = max(max_id, int(suffix))
    return f"endpoint-{max_id + 1:04d}"


def endpoint_key(url: str, method: str) -> str:
    return f"{normalize_method(method)} {url.strip()}"


def privileged_surface(endpoint: dict) -> bool:
    auth_hint = (endpoint.get("auth_hint") or "").strip().lower()
    if auth_hint in {"admin", "privileged", "internal", "high-privilege"}:
        return True
    if any(classify_role(role) == "privileged" for role in endpoint.get("expected_roles") or []):
        return True
    return bool(PRIVILEGED_PATH_PATTERN.search(endpoint.get("path") or ""))


def evaluate_endpoint(endpoint: dict) -> list[dict]:
    results = endpoint.get("results") or {}
    allowed_roles = [role for role, result in results.items() if result.get("outcome") == "allow"]
    denied_roles = [role for role, result in results.items() if result.get("outcome") == "deny"]
    expected_roles = set(endpoint.get("expected_roles") or [])
    anomalies: list[dict] = []

    if expected_roles:
        unexpected_allowed = [role for role in allowed_roles if role not in expected_roles]
        if unexpected_allowed:
            anomalies.append(
                {
                    "type": "unexpected-allow",
                    "severity": "high",
                    "roles": unexpected_allowed,
                    "reason": f"Allowed roles outside expected set {sorted(expected_roles)}",
                }
            )
    elif privileged_surface(endpoint):
        non_privileged_allowed = [role for role in allowed_roles if classify_role(role) != "privileged"]
        if non_privileged_allowed:
            anomalies.append(
                {
                    "type": "non-privileged-access-on-privileged-surface",
                    "severity": "high",
                    "roles": non_privileged_allowed,
                    "reason": "Privileged-looking endpoint allowed non-privileged role(s).",
                }
            )

    anonymous_allowed = [role for role in allowed_roles if classify_role(role) == "anonymous"]
    if anonymous_allowed and (endpoint.get("auth_hint") or "").strip():
        anomalies.append(
            {
                "type": "anonymous-access",
                "severity": "high",
                "roles": anonymous_allowed,
                "reason": "Endpoint with auth hint allowed anonymous/public role(s).",
            }
        )

    if allowed_roles and denied_roles:
        anomalies.append(
            {
                "type": "role-differential",
                "severity": "medium",
                "roles": allowed_roles + denied_roles,
                "reason": "Different roles observed materially different access outcomes.",
            }
        )

    return anomalies


def normalize_endpoint_record(raw: dict) -> dict:
    now = utc_now()
    url = str(raw.get("url", "")).strip()
    if not url:
        raise ValueError("permission record requires a non-empty url")
    method = normalize_method(raw.get("method"))
    status_code = int(raw.get("status_code"))
    if status_code < 100 or status_code > 599:
        raise ValueError("permission record requires a valid HTTP status code between 100 and 599")
    role = str(raw.get("role", "")).strip()
    if not role:
        raise ValueError("permission record requires a non-empty role")
    outcome = str(raw.get("outcome", "")).strip().lower() or classify_outcome(status_code)
    return {
        "key": endpoint_key(url, method),
        "url": url,
        "path": str(raw.get("path") or url_path(url)),
        "method": method,
        "source": str(raw.get("source", "")).strip() or "manual",
        "module_hint": str(raw.get("module_hint", "")).strip(),
        "auth_hint": str(raw.get("auth_hint", "")).strip(),
        "expected_roles": dedupe_preserve(ensure_list(raw.get("expected_roles"))),
        "role": role,
        "status_code": status_code,
        "outcome": outcome,
        "evidence_refs": dedupe_preserve(ensure_list(raw.get("evidence_refs"))),
        "notes": dedupe_preserve(ensure_list(raw.get("notes"))),
        "observed_at": now,
    }


def upsert_record(state: dict, raw: dict) -> dict:
    record = normalize_endpoint_record(raw)
    endpoint = None
    for candidate in state["endpoints"]:
        if candidate.get("key") == record["key"]:
            endpoint = candidate
            break

    if endpoint is None:
        endpoint = {
            "endpoint_id": next_endpoint_id(state["endpoints"]),
            "key": record["key"],
            "url": record["url"],
            "path": record["path"],
            "method": record["method"],
            "source": record["source"],
            "module_hint": record["module_hint"],
            "auth_hint": record["auth_hint"],
            "expected_roles": record["expected_roles"],
            "results": {},
            "anomalies": [],
        }
        state["endpoints"].append(endpoint)

    for field in ["source", "module_hint", "auth_hint"]:
        if not endpoint.get(field) and record.get(field):
            endpoint[field] = record[field]
    endpoint["expected_roles"] = dedupe_preserve(ensure_list(endpoint.get("expected_roles")) + record["expected_roles"])
    endpoint["results"][record["role"]] = {
        "status_code": record["status_code"],
        "outcome": record["outcome"],
        "observed_at": record["observed_at"],
        "evidence_refs": record["evidence_refs"],
        "notes": record["notes"],
    }
    endpoint["anomalies"] = evaluate_endpoint(endpoint)

    state["roles"] = sorted(dedupe_preserve(state.get("roles", []) + [record["role"]]))
    state["updated_at"] = utc_now()
    return endpoint


def summarize_state(state: dict) -> dict:
    endpoints = state.get("endpoints") or []
    anomalies: list[dict] = []
    for endpoint in endpoints:
        for anomaly in endpoint.get("anomalies") or []:
            anomalies.append(
                {
                    "endpoint_key": endpoint.get("key", ""),
                    "type": anomaly.get("type", ""),
                    "severity": anomaly.get("severity", "info"),
                    "roles": anomaly.get("roles", []),
                    "reason": anomaly.get("reason", ""),
                }
            )
    anomalies.sort(
        key=lambda item: (
            ANOMALY_SEVERITY_ORDER.get(item["severity"], 99),
            item["endpoint_key"],
            item["type"],
        )
    )
    outcome_counter = Counter()
    for endpoint in endpoints:
        for result in (endpoint.get("results") or {}).values():
            outcome_counter[result.get("outcome", "unknown")] += 1
    return {
        "roles_total": len(state.get("roles") or []),
        "roles": state.get("roles") or [],
        "endpoints_total": len(endpoints),
        "outcomes": outcome_counter,
        "anomalies_total": len(anomalies),
        "suspicious_endpoints_total": len({item["endpoint_key"] for item in anomalies if item["endpoint_key"]}),
        "top_anomalies": anomalies[:5],
    }


def build_record_from_args(args: argparse.Namespace) -> dict:
    return {
        "url": args.url,
        "method": args.method,
        "role": args.role,
        "status_code": args.status_code,
        "outcome": args.outcome,
        "source": args.source,
        "module_hint": args.module_hint,
        "auth_hint": args.auth_hint,
        "expected_roles": args.expected_role,
        "evidence_refs": args.evidence_ref,
        "notes": args.note,
    }


def cmd_record(args: argparse.Namespace) -> int:
    state_path = Path(args.state).expanduser().resolve()
    state = load_state(state_path, args.target)

    raw_records: list[dict] = []
    for payload in args.record_json:
        try:
            raw_records.append(json.loads(payload))
        except json.JSONDecodeError as exc:
            raise SystemExit(f"invalid --record-json payload: {exc.msg}") from exc
    if args.input_jsonl:
        input_path = Path(args.input_jsonl).expanduser().resolve()
        for line in input_path.read_text(encoding="utf-8-sig").splitlines():
            line = line.strip()
            if line:
                try:
                    raw_records.append(json.loads(line))
                except json.JSONDecodeError as exc:
                    raise SystemExit(f"invalid JSON line in {input_path}: {exc.msg}") from exc
    if not raw_records:
        if not args.url or not args.role or args.status_code is None:
            raise SystemExit("record requires --url --role --status-code when no JSON payload is supplied")
        raw_records.append(build_record_from_args(args))

    touched: list[str] = []
    for raw in raw_records:
        try:
            endpoint = upsert_record(state, raw)
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
        touched.append(endpoint.get("key", ""))

    save_state(state_path, state)
    print(
        json.dumps(
            {
                "state": str(state_path),
                "target": state.get("target", ""),
                "roles_total": len(state.get("roles", [])),
                "endpoints_total": len(state.get("endpoints", [])),
                "touched": touched,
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
    parser = argparse.ArgumentParser(description="Manage clown21 structured permission matrix state.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    record = subparsers.add_parser("record", help="Record one or more role/endpoint observations.")
    record.add_argument("--state", required=True, help="Path to state/permission_matrix.json")
    record.add_argument("--target", default="", help="Optional target hint when creating a new state file")
    record.add_argument("--record-json", action="append", default=[], help="Raw record JSON payload (repeatable)")
    record.add_argument("--input-jsonl", default="", help="Optional JSONL file with one record per line")
    record.add_argument("--url", default="", help="Endpoint URL or path")
    record.add_argument("--method", default="GET", help="HTTP method")
    record.add_argument("--role", default="", help="Role or identity label")
    record.add_argument("--status-code", type=int, default=None, help="Observed HTTP status code")
    record.add_argument("--outcome", default="", help="Optional explicit outcome override")
    record.add_argument("--source", default="manual", help="Observation source")
    record.add_argument("--module-hint", default="", help="Optional module hint")
    record.add_argument("--auth-hint", default="", help="Expected auth level such as admin/privileged/internal")
    record.add_argument("--expected-role", action="append", default=[], help="Expected allowed role (repeatable)")
    record.add_argument("--evidence-ref", action="append", default=[], help="Evidence path or ref")
    record.add_argument("--note", action="append", default=[], help="Free-form note")
    record.set_defaults(func=cmd_record)

    summary = subparsers.add_parser("summary", help="Print permission matrix summary.")
    summary.add_argument("--state", required=True, help="Path to state/permission_matrix.json")
    summary.set_defaults(func=cmd_summary)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
