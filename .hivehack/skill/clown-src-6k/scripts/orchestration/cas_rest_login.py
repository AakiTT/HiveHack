#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
import ssl
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin, urlparse, urlunparse
from urllib.request import HTTPSHandler, Request, build_opener


USER_AGENT = "clown21-CAS-REST/1.0"
DEFAULT_TIMEOUT = 12
BODY_PREVIEW_BYTES = 4096


def normalize_url(value: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        return ""
    if cleaned.startswith(("http://", "https://")):
        return cleaned
    return f"https://{cleaned}"


def derive_cas_base(target: str) -> str:
    normalized = normalize_url(target)
    parsed = urlparse(normalized)
    path = parsed.path or ""
    lowered = path.lower()

    if "/v1/tickets/" in lowered:
        idx = lowered.find("/v1/tickets/")
        path = path[:idx]
        lowered = path.lower()
    elif lowered.endswith("/v1/tickets"):
        path = path[: -len("/v1/tickets")]
        lowered = path.lower()

    cas_index = lowered.find("/cas")
    if cas_index >= 0:
        base_path = path[: cas_index + 4]
    else:
        trimmed = path.rstrip("/")
        base_path = trimmed if trimmed else "/cas"

    return urlunparse((parsed.scheme, parsed.netloc, base_path, "", "", ""))


def build_tickets_url(cas_base: str) -> str:
    return cas_base.rstrip("/") + "/v1/tickets"


def ssl_opener():
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    return build_opener(HTTPSHandler(context=context))


def http_post(url: str, fields: dict[str, str], timeout: int) -> dict:
    payload = urlencode(fields).encode("utf-8")
    request = Request(
        url,
        data=payload,
        headers={
            "User-Agent": USER_AGENT,
            "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "*/*",
        },
        method="POST",
    )
    opener = ssl_opener()
    try:
        with opener.open(request, timeout=timeout) as response:
            body = response.read(BODY_PREVIEW_BYTES)
            return {
                "status": response.getcode(),
                "final_url": response.geturl(),
                "headers": dict(response.info().items()),
                "body_text": body.decode("utf-8", errors="ignore"),
                "error": "",
            }
    except HTTPError as exc:
        body = exc.read(BODY_PREVIEW_BYTES)
        return {
            "status": exc.code,
            "final_url": exc.geturl(),
            "headers": dict(exc.headers.items()),
            "body_text": body.decode("utf-8", errors="ignore"),
            "error": f"HTTPError:{exc.code}",
        }
    except URLError as exc:
        return {
            "status": 0,
            "final_url": url,
            "headers": {},
            "body_text": "",
            "error": f"URLError:{exc.reason}",
        }


def parse_kv(items: list[str]) -> dict[str, str]:
    parsed: dict[str, str] = {}
    for item in items:
        if "=" not in item:
            raise ValueError(f"Invalid --param item: {item!r}")
        key, value = item.split("=", 1)
        key = key.strip()
        if not key:
            raise ValueError(f"Invalid --param item: {item!r}")
        parsed[key] = value
    return parsed


def read_password(args) -> str:
    if args.password:
        return args.password
    if args.password_file:
        return Path(args.password_file).expanduser().resolve().read_text(encoding="utf-8").strip()
    if args.password_stdin:
        import sys

        return sys.stdin.read().strip()
    return ""


def extract_tgt(text: str) -> str:
    if not text:
        return ""
    match = re.search(r"/v1/tickets/(TGT-[^/?#\s]+)", text)
    if match:
        return match.group(1)
    match = re.search(r"\b(TGT-[A-Za-z0-9._:-]+)\b", text)
    if match:
        return match.group(1)
    return ""


def preview(text: str, limit: int = 240) -> str:
    compact = " ".join((text or "").split())
    return compact[:limit]


def ban_event_for(status: int, error: str, body_text: str) -> str:
    lowered_error = (error or "").lower()
    lowered_body = (body_text or "").lower()
    if status == 403:
        return "waf_403"
    if status == 429:
        return "rate_limit"
    if status >= 500:
        return "service_500"
    if "captcha" in lowered_body:
        return "captcha"
    if "timed out" in lowered_error or "timeout" in lowered_error:
        return "timeout"
    if "reset" in lowered_error:
        return "connection_reset"
    return ""


def summarize_disposition(status: int, tgt: str, error: str, body_text: str) -> str:
    lowered_body = (body_text or "").lower()
    if tgt:
        return "tgt-issued"
    if status == 401:
        return "auth-failed"
    if status in {403, 429}:
        return "blocked"
    if status == 404:
        return "rest-endpoint-not-found"
    if status == 405:
        return "method-not-allowed"
    if status == 0:
        return "network-error"
    if status == 200 and any(token in lowered_body for token in ["<html", "captcha", "loginlt", "execution"]):
        return "fallback-login-page"
    return "unexpected-response"


def next_steps_for(disposition: str, cas_base: str, tgt: str, ban_event: str) -> list[str]:
    if disposition == "tgt-issued":
        return [
            "立即用 scripts/cas_service_ticket.py 对单个 service 换 ST，不要盲目在浏览器里横向乱点。",
            "先固定一个最小 service 对照组，再决定是否进入 service 侧授权验证。",
            f"若发现新下游 host，保留当前跳转或认证参数来源；它是直接依赖时继续做最小验证。CAS base: {cas_base}",
        ]
    if disposition == "auth-failed":
        return [
            "CAS REST 端点存在，但当前凭据未通过；先确认用户名、密码、认证域和值班窗口，不要直接加大请求量。",
            "如果前端登录页强制验证码而 REST 无验证码，优先记录这一差异，再决定是否继续验证。",
        ]
    if disposition == "blocked":
        return [
            f"立即把事件记入 scripts/ban_guard.py --event {ban_event}，切到 caution/passive-only 再说。",
            "停止继续发 REST 登录请求，先整理证据和 scope/impact。",
        ]
    if disposition == "fallback-login-page":
        return [
            "当前不像标准 CAS REST 响应，更像登录页或前置网关回退页面。",
            "先用 scripts/service_probe_matrix.py 和 scripts/web_target_preflight.py 把真实认证流拉平。",
        ]
    return [
        "先看状态码、Location 和 body preview，确认这是端点不存在、网络错误，还是被前置网关改写。",
        "如遇 reset/403/captcha/限速，先记 ban_guard，不要直接重试放大噪声。",
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Low-noise CAS REST TGT bootstrap helper.")
    parser.add_argument("--target", required=True, help="CAS host / base / login URL")
    parser.add_argument("--username", required=True, help="Username for CAS REST login")
    parser.add_argument("--password", default="", help="Password for CAS REST login")
    parser.add_argument("--password-file", default="", help="Read password from file")
    parser.add_argument("--password-stdin", action="store_true", help="Read password from stdin")
    parser.add_argument("--param", action="append", default=[], help="Extra form field, repeatable KEY=VALUE")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="HTTP timeout seconds")
    parser.add_argument("--output", default="", help="Optional path to write JSON result")
    args = parser.parse_args()

    password = read_password(args)
    if not password:
        raise SystemExit("Password is required via --password, --password-file, or --password-stdin")

    extras = parse_kv(args.param)
    cas_base = derive_cas_base(args.target)
    tickets_url = build_tickets_url(cas_base)
    fields = {"username": args.username, "password": password, **extras}

    response = http_post(tickets_url, fields=fields, timeout=max(1, args.timeout))
    location = response["headers"].get("Location", response["headers"].get("location", ""))
    location_abs = urljoin(cas_base.rstrip("/") + "/", location) if location else ""
    tgt = extract_tgt(location_abs or location or response["body_text"])
    ban_event = ban_event_for(response["status"], response["error"], response["body_text"])
    disposition = summarize_disposition(response["status"], tgt, response["error"], response["body_text"])

    result = {
        "target": args.target,
        "cas_base": cas_base,
        "tickets_url": tickets_url,
        "username": args.username,
        "submitted_field_names": sorted(fields.keys()),
        "response": {
            "status": response["status"],
            "final_url": response["final_url"],
            "location": location_abs or location,
            "content_type": response["headers"].get("Content-Type", response["headers"].get("content-type", "")),
            "error": response["error"],
            "body_preview": preview(response["body_text"]),
        },
        "success": bool(tgt),
        "tgt": tgt,
        "tgt_location": location_abs or location,
        "disposition": disposition,
        "ban_guard_event": ban_event,
        "should_run_ban_guard": bool(ban_event),
        "recommended_next_steps": next_steps_for(disposition, cas_base, tgt, ban_event),
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if result["success"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
