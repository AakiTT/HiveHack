#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path
from typing import Iterable


CANONICAL_STATUSES = {
    "lead",
    "primitive-confirmed",
    "conditional-impact",
    "impact-confirmed",
    "observation-only",
    "false-positive",
}
OBSERVATION_ALIASES = {"observation", "observation-only", "info", "informational"}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_records(path: Path) -> tuple[str, list]:
    text = path.read_text(encoding="utf-8-sig").replace("\ufeff", "").strip()
    if not text:
        return "empty", []
    try:
        payload = json.loads(text)
        if isinstance(payload, list):
            return "json-array", payload
        if isinstance(payload, dict) and isinstance(payload.get("results"), list):
            return "json-results", payload["results"]
        return "json-object", [payload]
    except json.JSONDecodeError:
        records = []
        for line in text.splitlines():
            line = line.replace("\ufeff", "").strip()
            if not line:
                continue
            try:
                records.append(json.loads(line))
            except json.JSONDecodeError:
                records.append(line)
        return "mixed-lines", records


def confidence_for_severity(severity: str | None, default: str) -> str:
    mapping = {
        "critical": "high",
        "high": "high",
        "medium": "medium",
        "low": "low",
        "info": "low",
    }
    return mapping.get((severity or "").lower(), default)


def next_steps_for(tool: str, phase: str, signal: str, severity: str | None) -> list[str]:
    signal_lower = signal.lower()
    if tool == "httpx":
        if any(keyword in signal_lower for keyword in ("login", "signin", "auth")):
            return ["切到 auth / jwt / oauth 路线，优先验证认证边界。"]
        if any(keyword in signal_lower for keyword in ("admin", "console", "dashboard")):
            return ["确认后台入口后做鉴权、默认凭据和越权验证。"]
        return ["继续做路径枚举、参数面和 JS/API 资源发现。"]
    if tool == "nuclei":
        if severity and severity.lower() in {"critical", "high"}:
            return ["进入 Phase 3 手工复核，补齐 baseline、差分和截图。"]
        return ["作为线索保留，除非有复现证据否则不直接定洞。"]
    if tool == "ffuf":
        return ["对命中路径做人工复核，确认是否为真实资源还是统一拦截页。"]
    if tool == "manual":
        return [f"围绕 `{signal}` 继续补请求/响应、截图和差分证据。"]
    if phase == "exploit":
        return ["补利用链记录、权限矩阵和清理步骤。"]
    return ["结合当前 Phase 继续补证据并决定是否升级到下一阶段。"]


def ensure_mapping(record: str | dict) -> dict | None:
    if isinstance(record, dict):
        return record
    if isinstance(record, str):
        try:
            parsed = json.loads(record)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return None
    return None


def normalize_httpx(record: dict, target: str, phase: str, tool: str, raw_path: str, index: int, default_confidence: str) -> dict:
    mapped = ensure_mapping(record)
    if mapped is None:
        return normalize_manual(record, target, phase, tool, raw_path, index, default_confidence)
    record = mapped
    url = record.get("url") or record.get("input") or target
    status = record.get("status_code")
    title = record.get("title") or record.get("webserver") or "HTTP asset"
    tech = record.get("tech") or []
    signal = f"{url} [{status}] {title}".strip()
    return {
        "id": f"finding-{index:04d}",
        "created_at": utc_now(),
        "target": target,
        "phase": phase,
        "tool": tool,
        "signal": signal,
        "severity": "info",
        "confidence": default_confidence,
        "raw_artifact_path": raw_path,
        "evidence": {
            "url": url,
            "status_code": status,
            "title": record.get("title"),
            "tech": tech,
            "webserver": record.get("webserver"),
            "location": record.get("location"),
        },
        "next_steps": next_steps_for(tool, phase, signal, "info"),
    }


def normalize_nuclei(record: dict, target: str, phase: str, tool: str, raw_path: str, index: int, default_confidence: str) -> dict:
    mapped = ensure_mapping(record)
    if mapped is None:
        return normalize_manual(record, target, phase, tool, raw_path, index, default_confidence)
    record = mapped
    info = record.get("info") or {}
    severity = (info.get("severity") or record.get("severity") or "info").lower()
    name = info.get("name") or record.get("template-id") or record.get("template") or "Nuclei hit"
    matched = record.get("matched-at") or record.get("host") or target
    signal = f"{matched} | {name}"
    return {
        "id": f"finding-{index:04d}",
        "created_at": utc_now(),
        "target": target,
        "phase": phase,
        "tool": tool,
        "signal": signal,
        "severity": severity,
        "confidence": confidence_for_severity(severity, default_confidence),
        "raw_artifact_path": raw_path,
        "evidence": {
            "matched_at": matched,
            "template_id": record.get("template-id"),
            "name": info.get("name"),
            "severity": severity,
            "description": info.get("description"),
            "extracted_results": record.get("extracted-results"),
        },
        "next_steps": next_steps_for(tool, phase, signal, severity),
    }


def normalize_ffuf(record: dict, target: str, phase: str, tool: str, raw_path: str, index: int, default_confidence: str) -> dict:
    mapped = ensure_mapping(record)
    if mapped is None:
        return normalize_manual(record, target, phase, tool, raw_path, index, default_confidence)
    record = mapped
    url = record.get("url") or record.get("input") or target
    status = record.get("status") or record.get("status_code")
    signal = f"{url} [{status}]"
    return {
        "id": f"finding-{index:04d}",
        "created_at": utc_now(),
        "target": target,
        "phase": phase,
        "tool": tool,
        "signal": signal,
        "severity": "info",
        "confidence": default_confidence,
        "raw_artifact_path": raw_path,
        "evidence": {
            "url": url,
            "status_code": status,
            "length": record.get("length"),
            "words": record.get("words"),
            "lines": record.get("lines"),
            "redirectlocation": record.get("redirectlocation"),
        },
        "next_steps": next_steps_for(tool, phase, signal, "info"),
    }


def normalize_manual(record: str | dict, target: str, phase: str, tool: str, raw_path: str, index: int, default_confidence: str) -> dict:
    if isinstance(record, dict):
        signal = record.get("signal") or record.get("title") or json.dumps(record, ensure_ascii=False)
        evidence = record
        severity = record.get("severity") or "info"
    else:
        signal = str(record)
        evidence = {"line": signal}
        severity = "info"
    return {
        "id": f"finding-{index:04d}",
        "created_at": utc_now(),
        "target": target,
        "phase": phase,
        "tool": tool,
        "signal": signal,
        "severity": severity,
        "confidence": confidence_for_severity(str(severity), default_confidence),
        "raw_artifact_path": raw_path,
        "evidence": evidence,
        "next_steps": next_steps_for(tool if tool else "manual", phase, signal, str(severity)),
    }


def select_normalizer(parser_name: str, tool: str):
    parser_name = (parser_name or "auto").lower()
    tool = (tool or "").lower()
    if parser_name == "auto":
        if tool == "httpx":
            return normalize_httpx
        if tool == "nuclei":
            return normalize_nuclei
        if tool == "ffuf":
            return normalize_ffuf
        return normalize_manual
    if parser_name == "httpx":
        return normalize_httpx
    if parser_name == "nuclei":
        return normalize_nuclei
    if parser_name == "ffuf":
        return normalize_ffuf
    return normalize_manual


def write_jsonl(path: Path, rows: Iterable[dict]) -> int:
    path.parent.mkdir(parents=True, exist_ok=True)
    count = 0
    with path.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
            count += 1
    return count


def normalize_status(record: str | dict, default: str) -> str:
    if not isinstance(record, dict):
        return default
    value = record.get("finding_status") or record.get("status") or record.get("level") or default
    status = str(value or default).strip().lower()
    if status in OBSERVATION_ALIASES:
        return "observation-only"
    if status not in CANONICAL_STATUSES:
        raise ValueError(f"unsupported finding status: {status}")
    return status


def attach_delivery_fields(row: dict, record: str | dict) -> None:
    """Preserve explicit impact-contract fields from a manually curated record."""
    if not isinstance(record, dict):
        return
    for field in ("impact_proof", "impact_evidence", "affected_systems", "verification", "reproduction"):
        if field in record:
            row[field] = record[field]


def main() -> int:
    parser = argparse.ArgumentParser(description="Normalize MCP/manual outputs into clown21 finding JSONL.")
    parser.add_argument("--input", required=True, help="Raw input file path.")
    parser.add_argument("--output", required=True, help="Normalized finding JSONL output path (non-observations only).")
    parser.add_argument("--observations-output", required=True, help="Normalized observation JSONL output path.")
    parser.add_argument("--target", required=True, help="Target associated with the findings.")
    parser.add_argument("--phase", required=True, help="Current clown21 phase.")
    parser.add_argument("--tool", default="manual", help="Tool name, e.g. httpx / nuclei / ffuf.")
    parser.add_argument("--parser", default="auto", help="auto | httpx | nuclei | ffuf | manual")
    parser.add_argument("--confidence", default="medium", help="Default confidence when parser cannot infer it.")
    parser.add_argument(
        "--default-status",
        default="observation-only",
        choices=sorted(CANONICAL_STATUSES),
        help="Status used when the raw record has no explicit status; generic tool output is observation-only by default.",
    )
    parser.add_argument("--raw-artifact-path", default="", help="Complete raw request/response or tool output under the run evidence directory.")
    args = parser.parse_args()

    input_path = Path(args.input).expanduser().resolve()
    output_path = Path(args.output).expanduser().resolve()
    observations_output_path = Path(args.observations_output).expanduser().resolve()
    if output_path == observations_output_path:
        raise SystemExit("--output and --observations-output must be different files")
    source_type, records = load_records(input_path)
    normalizer = select_normalizer(args.parser, args.tool)
    raw_artifact_path = Path(args.raw_artifact_path).expanduser().resolve() if args.raw_artifact_path else input_path
    if not raw_artifact_path.is_file():
        raise SystemExit(f"raw artifact does not exist: {raw_artifact_path}")

    finding_rows = []
    observation_rows = []
    for index, record in enumerate(records, start=1):
        row = normalizer(record, args.target, args.phase, args.tool.lower(), str(raw_artifact_path), index, args.confidence)
        try:
            row["finding_status"] = normalize_status(record, args.default_status)
        except ValueError as exc:
            raise SystemExit(str(exc)) from exc
        attach_delivery_fields(row, record)
        if row["finding_status"] == "observation-only":
            observation_rows.append(row)
        else:
            finding_rows.append(row)

    finding_count = write_jsonl(output_path, finding_rows)
    observation_count = write_jsonl(observations_output_path, observation_rows)
    summary = {
        "input": str(input_path),
        "raw_artifact_path": str(raw_artifact_path),
        "findings_output": str(output_path),
        "observations_output": str(observations_output_path),
        "source_type": source_type,
        "records_in": len(records),
        "findings_out": finding_count,
        "observations_out": observation_count,
        "tool": args.tool.lower(),
        "phase": args.phase,
    }
    print(json.dumps(summary, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
