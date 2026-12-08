#!/usr/bin/env python3
"""Find duplicate candidates in clown21 findings without changing evidence."""
from __future__ import annotations

import argparse
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path
from urllib.parse import parse_qsl, urlparse


URL_RE = re.compile(r"https?://[^\s<>\"']+", re.IGNORECASE)
NUMERIC_SEGMENT_RE = re.compile(r"(?<=/)\d+(?=/|$)")
UUID_SEGMENT_RE = re.compile(r"(?<=/)[0-9a-f]{8}-[0-9a-f-]{27,35}(?=/|$)", re.IGNORECASE)
OBSERVATION_STATUSES = {"observation", "observation-only", "info", "informational", "false-positive"}
TYPE_ALIASES = {
    "idor": ("idor", "bola", "horizontal authorization", "horizontal privilege", "horizontal access", "水平越权", "横向越权"),
    "privilege-escalation": ("vertical authorization", "vertical privilege", "privilege escalation", "垂直越权", "权限提升"),
    "unauthorized-access": ("unauthorized", "missing auth", "auth bypass", "未授权", "认证绕过", "鉴权缺失"),
    "sql-injection": ("sql injection", "sqli", "sql注入"),
    "xss": ("xss", "cross site scripting", "跨站脚本"),
    "ssrf": ("ssrf", "server side request forgery", "服务端请求伪造"),
    "csrf": ("csrf", "cross site request forgery", "跨站请求伪造"),
    "file-upload": ("file upload", "arbitrary upload", "文件上传", "任意文件上传"),
    "file-read": ("file read", "path traversal", "lfi", "文件读取", "路径穿越"),
    "command-execution": ("rce", "command injection", "command execution", "命令执行", "代码执行"),
    "session": ("jwt", "session", "token", "会话", "令牌"),
    "cors": ("cors", "跨域"),
}


def read_jsonl(path: Path) -> list[dict]:
    rows: list[dict] = []
    for line_number, line in enumerate(path.read_text(encoding="utf-8-sig").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError as exc:
            raise ValueError(f"{path}:{line_number}: invalid JSON ({exc.msg})") from exc
        if not isinstance(row, dict):
            raise ValueError(f"{path}:{line_number}: row is not an object")
        rows.append(row)
    return rows


def text_for(row: dict) -> str:
    evidence = row.get("evidence") if isinstance(row.get("evidence"), dict) else {}
    return " ".join(
        str(value or "")
        for value in (
            row.get("vuln_type"), row.get("category"), row.get("title"), row.get("signal"), row.get("description"),
            evidence.get("url"), evidence.get("method"),
        )
    ).lower()


def canonical_type(row: dict) -> str:
    explicit = str(row.get("vuln_type") or row.get("category") or "").strip().lower()
    haystack = f"{explicit} {text_for(row)}"
    for canonical, aliases in TYPE_ALIASES.items():
        if any(alias in haystack for alias in aliases):
            return canonical
    return explicit.replace("_", "-").replace(" ", "-")[:48]


def extract_url(row: dict) -> str:
    evidence = row.get("evidence") if isinstance(row.get("evidence"), dict) else {}
    for value in (row.get("target_url"), row.get("url"), evidence.get("url"), row.get("target")):
        text = str(value or "").strip()
        if text.startswith(("http://", "https://")):
            return text
    match = URL_RE.search(text_for(row))
    return match.group(0).rstrip(".,;:!?") if match else ""


def normalize_endpoint(url: str) -> tuple[str, str]:
    if not url:
        return "", ""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    if parsed.port and parsed.port not in {80, 443}:
        host = f"{host}:{parsed.port}"
    path = (parsed.path or "/").rstrip("/") or "/"
    path = UUID_SEGMENT_RE.sub("{id}", path)
    path = NUMERIC_SEGMENT_RE.sub("{id}", path)
    params = sorted({key.lower() for key, _ in parse_qsl(parsed.query, keep_blank_values=True) if key})
    return host, path.lower() + ("?" + "&".join(params) if params else "")


def method_for(row: dict) -> str:
    evidence = row.get("evidence") if isinstance(row.get("evidence"), dict) else {}
    return str(row.get("method") or evidence.get("method") or "*").upper()[:12]


def fingerprint(row: dict) -> dict:
    host, endpoint = normalize_endpoint(extract_url(row))
    vuln_type = canonical_type(row)
    method = method_for(row)
    signature = "|".join((host, endpoint, method, vuln_type))
    return {
        "id": str(row.get("id") or "unnamed"),
        "host": host,
        "endpoint": endpoint,
        "method": method,
        "vuln_type": vuln_type,
        "signature": signature,
        "signature_sha256": hashlib.sha256(signature.encode("utf-8")).hexdigest(),
    }


def find_duplicate_groups(rows: list[dict]) -> list[dict]:
    buckets: dict[str, list[dict]] = defaultdict(list)
    for row in rows:
        status = str(row.get("finding_status") or row.get("status") or "").lower()
        if status in OBSERVATION_STATUSES:
            continue
        item = fingerprint(row)
        if not item["host"] or not item["endpoint"] or not item["vuln_type"]:
            continue
        buckets[item["signature"]].append(item)
    return [
        {
            "reason": "same host + normalized endpoint/parameter names + method + canonical vulnerability type",
            "signature": signature,
            "members": members,
        }
        for signature, members in buckets.items()
        if len(members) > 1
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Read-only duplicate-candidate detector for clown21 findings.")
    parser.add_argument("--findings", required=True, help="Path to notes/findings.jsonl.")
    parser.add_argument("--history", action="append", default=[], help="Optional previous findings JSONL; repeatable.")
    parser.add_argument("--output", default="", help="Optional JSON output path.")
    args = parser.parse_args()

    try:
        paths = [Path(args.findings).expanduser().resolve()] + [Path(value).expanduser().resolve() for value in args.history]
        rows = [row for path in paths for row in read_jsonl(path)]
    except (OSError, ValueError) as exc:
        raise SystemExit(str(exc)) from exc
    groups = find_duplicate_groups(rows)
    result = {
        "inputs": [str(path) for path in paths],
        "records_checked": len(rows),
        "duplicate_groups": groups,
        "verdict": "review-required" if groups else "no-duplicates-detected",
        "note": "This is advisory. Merge only after comparing the raw artifacts and impact evidence.",
    }
    if args.output:
        output = Path(args.output).expanduser().resolve()
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
