#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
import ssl
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qsl, urlencode, urljoin, urlparse, urlunparse
from urllib.request import HTTPSHandler, Request, build_opener


USER_AGENT = "clown21-CAS-ST/1.0"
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


def preview(text: str, limit: int = 240) -> str:
    compact = " ".join((text or "").split())
    return compact[:limit]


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


def load_services(file_path: str) -> list[str]:
    if not file_path:
        return []
    path = Path(file_path).expanduser().resolve()
    return [line.strip() for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def ticket_url(cas_base: str, tgt: str) -> str:
    return cas_base.rstrip("/") + "/v1/tickets/" + tgt


def append_ticket(service: str, ticket: str) -> str:
    parsed = urlparse(service)
    query_pairs = list(parse_qsl(parsed.query, keep_blank_values=True))
    query_pairs.append(("ticket", ticket))
    return urlunparse((parsed.scheme, parsed.netloc, parsed.path, parsed.params, urlencode(query_pairs), parsed.fragment))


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


def classify(status: int, st: str, error: str, body_text: str) -> str:
    if st:
        return "st-issued"
    if status in {403, 429}:
        return "blocked"
    if status in {404, 410}:
        return "tgt-not-found"
    if status == 401:
        return "unauthorized"
    if status == 400:
        return "invalid-service"
    if status == 0:
        return "network-error"
    if status == 200 and "<html" in (body_text or "").lower():
        return "unexpected-html"
    return "unexpected-response"


def extract_st(status: int, body_text: str) -> str:
    candidate = (body_text or "").strip()
    if status == 200 and candidate.startswith("ST-"):
        return candidate
    return ""


def per_service_next_steps(disposition: str, redeem_url: str, ban_event: str) -> list[str]:
    if disposition == "st-issued":
        return [
            "只对这个 service 做一次 ticket 兑换验证，先固定最小对照组。",
            f"可用浏览器或 http_request 访问 redeem_url：{redeem_url}",
            "如果服务侧出现新 host / 新系统，保留当前兑换或跳转来源；它是直接依赖时继续。",
        ]
    if disposition == "blocked":
        return [
            f"立即记 ban_guard 事件：{ban_event}",
            "停止继续换票，转入 passive-only / cooldown。",
        ]
    if disposition in {"tgt-not-found", "unauthorized"}:
        return [
            "优先确认 TGT 是否过期、是否已被消费或是否来自另一个 CAS 实例。",
            "不要在同一失效 TGT 上循环重试多个 service。",
        ]
    return [
        "先看 service 参数是否就是重定向里原始的 service 值，避免自己改坏。",
        "若返回 400/HTML，检查是否被前置网关改写，或该 service 需要精确 URL 匹配。",
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Exchange a CAS TGT for one or more service tickets.")
    parser.add_argument("--target", default="", help="CAS host / base / TGT URL. Optional if --tgt carries full location.")
    parser.add_argument("--tgt", required=True, help="TGT id or full TGT Location URL")
    parser.add_argument("--service", action="append", default=[], help="Repeatable service URL")
    parser.add_argument("--service-file", default="", help="File with one service URL per line")
    parser.add_argument("--param", action="append", default=[], help="Extra form field, repeatable KEY=VALUE")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="HTTP timeout seconds")
    parser.add_argument("--output", default="", help="Optional path to write JSON result")
    args = parser.parse_args()

    services = [item.strip() for item in args.service if item.strip()] + load_services(args.service_file)
    services = list(dict.fromkeys(services))
    if not services:
        raise SystemExit("At least one --service or --service-file entry is required")

    tgt = extract_tgt(args.tgt)
    if not tgt:
        raise SystemExit("Unable to extract TGT from --tgt")

    base_hint = args.target.strip() or args.tgt
    cas_base = derive_cas_base(base_hint)
    exchange_url = ticket_url(cas_base, tgt)
    extras = parse_kv(args.param)

    rows = []
    for service in services:
        fields = {"service": service, **extras}
        response = http_post(exchange_url, fields=fields, timeout=max(1, args.timeout))
        st = extract_st(response["status"], response["body_text"])
        ban_event = ban_event_for(response["status"], response["error"], response["body_text"])
        disposition = classify(response["status"], st, response["error"], response["body_text"])
        redeem_url = append_ticket(service, st) if st else ""
        rows.append(
            {
                "service": service,
                "service_host": urlparse(service).hostname or "",
                "response": {
                    "status": response["status"],
                    "final_url": response["final_url"],
                    "content_type": response["headers"].get("Content-Type", response["headers"].get("content-type", "")),
                    "error": response["error"],
                    "body_preview": preview(response["body_text"]),
                },
                "success": bool(st),
                "service_ticket": st,
                "redeem_url": redeem_url,
                "disposition": disposition,
                "ban_guard_event": ban_event,
                "should_run_ban_guard": bool(ban_event),
                "recommended_next_steps": per_service_next_steps(disposition, redeem_url, ban_event),
            }
        )

    success_count = sum(1 for row in rows if row["success"])
    result = {
        "target": args.target or "",
        "cas_base": cas_base,
        "tgt": tgt,
        "exchange_url": exchange_url,
        "services_requested": len(services),
        "success_count": success_count,
        "services": rows,
        "overall_next_steps": [
            "优先拿一个 service 做最小成功链，不要拿到 TGT 后立即横向扫一片。",
            "任何新 service host 先确认它来自当前认证链的直接依赖；任何 403/reset/captcha/429 先经过 ban_guard.py。",
        ],
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0 if success_count > 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
