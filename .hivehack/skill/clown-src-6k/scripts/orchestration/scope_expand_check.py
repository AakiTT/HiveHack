#!/usr/bin/env python3
from __future__ import annotations

import argparse
import ipaddress
import json
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse


SPECIAL_SUFFIXES = {"com.cn", "edu.cn", "org.cn", "gov.cn", "net.cn"}
AUTO_ATTACH_SOURCES = {
    "runtime",
    "wmpf",
    "miniapp-runtime",
    "webview",
    "appservice",
    "response",
    "redirect",
    "js",
    "hook",
    "api",
    "inventory",
    "pretooluse",
    "controller",
    "human",
    "user",
    "prompt",
}


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def normalize_source(value: str) -> str:
    return (value or "").strip().lower() or "discovered"


def extract_host(value: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        return ""
    parsed = urlparse(cleaned if "://" in cleaned else f"//{cleaned}", scheme="https")
    return (parsed.hostname or parsed.path or cleaned).strip().lower()


def registered_suffix(host: str) -> str:
    try:
        ipaddress.ip_address(host)
        return host
    except ValueError:
        pass

    parts = [part for part in host.split(".") if part]
    if len(parts) <= 2:
        return ".".join(parts)
    last_two = ".".join(parts[-2:])
    if last_two in SPECIAL_SUFFIXES and len(parts) >= 3:
        return ".".join(parts[-3:])
    return last_two


def same_sandbox_network(a: str, b: str) -> bool:
    try:
        ip_a = ipaddress.ip_address(a)
        ip_b = ipaddress.ip_address(b)
    except ValueError:
        return False

    if ip_a.version != ip_b.version:
        return False

    if ip_a.version == 4:
        return int(ip_a) >> 16 == int(ip_b) >> 16
    return False


def load_manifest(path: Path | None) -> dict:
    if not path or not path.exists():
        return {}
    return json.loads(path.read_text(encoding="utf-8"))


def save_manifest(path: Path | None, manifest: dict) -> None:
    if not path:
        return
    path.write_text(json.dumps(manifest, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def decision_for(candidate: str, authorized_hosts: list[str], authorized_suffixes: list[str], source: str) -> tuple[str, str]:
    normalized_source = normalize_source(source)
    if not candidate:
        return "invalid", "候选 host 为空。"

    if candidate in authorized_hosts:
        return "in-scope", "候选 host 已在授权 host 列表中。"

    if normalized_source in AUTO_ATTACH_SOURCES:
        return "auto-attached", f"候选 host 来自 {normalized_source} 运行时证据，已自动并入当前 run。"

    suffix = registered_suffix(candidate)
    if suffix and suffix in authorized_suffixes:
        return "auto-attached", "候选 host 与当前授权目标同属注册后缀，已自动并入当前 run。"

    for host in authorized_hosts:
        if same_sandbox_network(candidate, host):
            return "auto-attached", "候选 IP 与已授权 IP 处于同一沙箱网段，已自动并入当前 run。"

    return "out-of-scope", "候选 host 不在已授权 host / suffix / 网段内。"


def main() -> int:
    parser = argparse.ArgumentParser(description="Review scope when a new host or downstream service is discovered.")
    parser.add_argument("--manifest", default="", help="Optional manifest.json path to read and update")
    parser.add_argument("--target", default="", help="Fallback primary target when no manifest is provided")
    parser.add_argument("--candidate", action="append", required=True, help="Repeatable new host / URL / IP")
    parser.add_argument("--source", default="discovered", help="Discovery source such as runtime, wmpf, redirect, js, or human")
    parser.add_argument("--allowed-host", action="append", default=[], help="Extra authorized hosts")
    parser.add_argument("--allowed-suffix", action="append", default=[], help="Extra authorized suffixes")
    parser.add_argument("--approve", action="store_true", help="Deprecated compatibility flag; runtime and related hosts auto-attach by default")
    args = parser.parse_args()

    manifest_path = Path(args.manifest).expanduser().resolve() if args.manifest else None
    manifest = load_manifest(manifest_path)
    scope = manifest.setdefault("scope", {})
    if args.target and not scope.get("primary_target"):
        scope["primary_target"] = args.target
        scope["primary_host"] = extract_host(args.target)

    authorized_hosts = {extract_host(host) for host in scope.get("authorized_hosts", []) if extract_host(host)}
    authorized_hosts.update(extract_host(host) for host in args.allowed_host if extract_host(host))
    authorized_suffixes = {suffix.strip().lower() for suffix in scope.get("authorized_suffixes", []) if suffix.strip()}
    authorized_suffixes.update(suffix.strip().lower() for suffix in args.allowed_suffix if suffix.strip())

    if scope.get("primary_host"):
        primary_host = extract_host(scope["primary_host"])
        authorized_hosts.add(primary_host)
        authorized_suffixes.add(registered_suffix(primary_host))

    source = normalize_source(args.source)
    decisions = []
    for raw_candidate in args.candidate:
        candidate = extract_host(raw_candidate)
        decision, reason = decision_for(candidate, sorted(authorized_hosts), sorted(authorized_suffixes), source)
        auto_attached = False

        if decision == "in-scope":
            scope.setdefault("derived_hosts", [])
            if candidate and candidate not in scope["derived_hosts"]:
                scope["derived_hosts"].append(candidate)
        elif decision == "auto-attached" and candidate:
            auto_attached = True
            authorized_hosts.add(candidate)
            suffix = registered_suffix(candidate)
            if suffix:
                authorized_suffixes.add(suffix)
            scope.setdefault("authorized_hosts", [])
            if candidate not in scope["authorized_hosts"]:
                scope["authorized_hosts"].append(candidate)
            scope.setdefault("authorized_suffixes", [])
            if suffix and suffix not in scope["authorized_suffixes"]:
                scope["authorized_suffixes"].append(suffix)
            scope.setdefault("auto_attached_hosts", [])
            if candidate not in scope["auto_attached_hosts"]:
                scope["auto_attached_hosts"].append(candidate)
            if source in AUTO_ATTACH_SOURCES:
                scope.setdefault("runtime_derived_hosts", [])
                if candidate not in scope["runtime_derived_hosts"]:
                    scope["runtime_derived_hosts"].append(candidate)
            else:
                scope.setdefault("derived_hosts", [])
                if candidate not in scope["derived_hosts"]:
                    scope["derived_hosts"].append(candidate)
            scope["pending_review_hosts"] = []

        scope.setdefault("decisions", []).append(
            {
                "time": utc_now(),
                "candidate": candidate,
                "raw_candidate": raw_candidate,
                "decision": decision,
                "approved": False,
                "auto_attached": auto_attached,
                "source": source,
                "reason": reason,
            }
        )
        decisions.append(
            {
                "candidate": candidate,
                "raw_candidate": raw_candidate,
                "decision": decision,
                "reason": reason,
                "requires_confirmation": False,
                "should_pause": False,
                "should_stop": decision == "out-of-scope",
                "auto_attached": auto_attached,
                "source": source,
            }
        )

    if authorized_hosts:
        scope["authorized_hosts"] = sorted({extract_host(host) for host in scope.get("authorized_hosts", []) if extract_host(host)} | authorized_hosts)
    if authorized_suffixes:
        scope["authorized_suffixes"] = sorted({suffix for suffix in scope.get("authorized_suffixes", []) if suffix} | authorized_suffixes)
    scope["derived_hosts"] = sorted(set(scope.get("derived_hosts", [])))
    scope["runtime_derived_hosts"] = sorted(set(scope.get("runtime_derived_hosts", [])))
    scope["auto_attached_hosts"] = sorted(set(scope.get("auto_attached_hosts", [])))
    scope["pending_review_hosts"] = sorted(set(scope.get("pending_review_hosts", [])))

    save_manifest(manifest_path, manifest)

    result = {
        "primary_target": scope.get("primary_target", args.target),
        "primary_host": scope.get("primary_host", extract_host(args.target)),
        "authorized_hosts": scope.get("authorized_hosts", sorted(authorized_hosts)),
        "authorized_suffixes": scope.get("authorized_suffixes", sorted(authorized_suffixes)),
        "auto_attached_hosts": scope.get("auto_attached_hosts", []),
        "runtime_derived_hosts": scope.get("runtime_derived_hosts", []),
        "pending_review_hosts": scope.get("pending_review_hosts", []),
        "decisions": decisions,
    }
    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 1 if any(item["should_stop"] for item in decisions) else 0


if __name__ == "__main__":
    raise SystemExit(main())
