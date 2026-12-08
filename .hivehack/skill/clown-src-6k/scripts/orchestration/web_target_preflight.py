#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
import ssl
import subprocess
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen


USER_AGENT = "clown21-Preflight/1.0"


def normalize_url(value: str) -> str:
    cleaned = value.strip()
    if cleaned.startswith(("http://", "https://")):
        return cleaned
    return f"https://{cleaned}"


def fetch(url: str, timeout: int, max_body_bytes: int) -> dict:
    request = Request(url, headers={"User-Agent": USER_AGENT})
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    try:
        with urlopen(request, timeout=timeout, context=context) as response:
            body = response.read(max_body_bytes)
            return {
                "ok": True,
                "status": response.getcode(),
                "final_url": response.geturl(),
                "headers": dict(response.info().items()),
                "body_text": body.decode("utf-8", errors="ignore"),
                "error": "",
            }
    except HTTPError as exc:
        body = exc.read(max_body_bytes)
        return {
            "ok": False,
            "status": exc.code,
            "final_url": exc.geturl(),
            "headers": dict(exc.headers.items()),
            "body_text": body.decode("utf-8", errors="ignore"),
            "error": f"HTTPError:{exc.code}",
        }
    except URLError as exc:
        return {
            "ok": False,
            "status": 0,
            "final_url": url,
            "headers": {},
            "body_text": "",
            "error": f"URLError:{exc.reason}",
        }


def detect_traits(final_url: str, headers: dict, body: str) -> dict:
    lowered = body.lower()
    content_type = (headers.get("Content-Type", "") or headers.get("content-type", "")).lower()
    parsed = urlparse(final_url)

    traits = {
        "json": "json" in content_type,
        "login": any(token in lowered for token in ["password", "登录", "signin", "login", "username"]),
        "spa": any(token in lowered for token in ['id="root"', "id=\"app\"", "__next", "nuxt", "webpack", "react", "vue"]),
        "sso": any(token in lowered for token in ["cas/login", "/cas/", "sso", "oauth", "saml", "统一身份认证", "execution", "loginlt"]),
        "captcha": any(token in lowered for token in ["captcha", "验证码", "geetest", "滑块"]),
        "js-heavy": lowered.count("<script") >= 3 or any(token in lowered for token in ["main.js", "remoteentry", "chunk", "module federation"]),
        "api": "/api/" in parsed.path.lower() or "json" in content_type,
    }
    return traits


def playwright_status() -> dict:
    try:
        proc = subprocess.run(
            ["claude", "mcp", "get", "playwright"],
            capture_output=True,
            text=True,
            timeout=30,
        )
    except OSError as exc:
        return {"known": False, "connected": False, "detail": str(exc)}

    detail = (proc.stdout or "") + (("\n" + proc.stderr) if proc.stderr else "")
    connected = "✔ Connected" in detail or "Status: ✔ Connected" in detail
    return {"known": proc.returncode == 0, "connected": connected, "detail": detail.strip()}


def main() -> int:
    parser = argparse.ArgumentParser(description="Low-noise preflight for web targets before active probing.")
    parser.add_argument("--target", required=True, help="Target URL or host")
    parser.add_argument("--timeout", type=int, default=10, help="Fetch timeout seconds")
    parser.add_argument("--max-body-bytes", type=int, default=65536, help="Body bytes kept for detection")
    parser.add_argument("--output", default="", help="Optional path to write JSON result")
    args = parser.parse_args()

    url = normalize_url(args.target)
    fetch_result = fetch(url, timeout=max(1, args.timeout), max_body_bytes=max(1024, args.max_body_bytes))
    traits = detect_traits(fetch_result["final_url"], fetch_result["headers"], fetch_result["body_text"])
    browser_required = any([traits["login"], traits["spa"], traits["sso"], traits["captcha"], traits["js-heavy"]])

    pw = playwright_status()
    blockers = []
    if browser_required and not pw["connected"]:
        blockers.append("playwright-required-not-connected")

    protocol_hints = []
    if traits["sso"]:
        protocol_hints.append("sso")
    if "cas/login" in fetch_result["body_text"].lower() or "/cas/" in fetch_result["body_text"].lower():
        protocol_hints.append("cas")
    if traits["spa"]:
        protocol_hints.append("spa")
    if traits["captcha"]:
        protocol_hints.append("captcha")

    recommended_tools = ["wsl-secops.http_request"]
    if browser_required:
        recommended_tools.insert(0, "playwright")

    result = {
        "target": args.target,
        "normalized_url": url,
        "request": {
            "status": fetch_result["status"],
            "final_url": fetch_result["final_url"],
            "error": fetch_result["error"],
            "content_type": fetch_result["headers"].get("Content-Type", fetch_result["headers"].get("content-type", "")),
        },
        "traits": traits,
        "protocol_hints": sorted(set(protocol_hints)),
        "browser_required": browser_required,
        "playwright": {
            "known": pw["known"],
            "connected": pw["connected"],
        },
        "blocking_reasons": blockers,
        "should_block": bool(blockers),
        "recommended_first_tools": recommended_tools,
        "recommended_next_steps": [
            "先建 baseline，再进入参数面 / 登录流 / 认证边界分析。",
            "如果目标像 SPA/SSO/登录页，优先用 playwright 抓真实跳转和网络请求。",
            "在第一次主动探测前，把结果落盘到 notes/web-preflight.json。",
        ],
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 1 if result["should_block"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
