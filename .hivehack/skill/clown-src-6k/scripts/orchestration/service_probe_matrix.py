#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import ssl
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import parse_qs, urljoin, urlparse, urlunparse
from urllib.request import HTTPRedirectHandler, HTTPSHandler, Request, build_opener


USER_AGENT = "clown21-Service-Probe/1.0"
DEFAULT_TIMEOUT = 10
BODY_PREVIEW_BYTES = 4096


class NoRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def normalize_url(value: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned:
        return ""
    if cleaned.startswith(("http://", "https://")):
        return cleaned
    return f"https://{cleaned}"


def ssl_opener(follow_redirects: bool):
    context = ssl.create_default_context()
    context.check_hostname = False
    context.verify_mode = ssl.CERT_NONE
    handlers = [HTTPSHandler(context=context)]
    if not follow_redirects:
        handlers.insert(0, NoRedirectHandler())
    return build_opener(*handlers)


def http_get(url: str, timeout: int, follow_redirects: bool) -> dict:
    request = Request(url, headers={"User-Agent": USER_AGENT}, method="GET")
    opener = ssl_opener(follow_redirects=follow_redirects)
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


def preview(text: str, limit: int = 220) -> str:
    compact = " ".join((text or "").split())
    return compact[:limit]


def derive_gateway_base(location_url: str) -> str:
    parsed = urlparse(location_url)
    path = parsed.path or ""
    lowered = path.lower()
    for marker in ["/cas/login", "/cas/", "/cas"]:
        idx = lowered.find(marker)
        if idx >= 0:
            return urlunparse((parsed.scheme, parsed.netloc, path[: idx + 4], "", "", ""))
    return urlunparse((parsed.scheme, parsed.netloc, path.rstrip("/"), "", "", ""))


def detect_inline_login(body_text: str) -> dict:
    lowered = (body_text or "").lower()
    return {
        "login": any(token in lowered for token in ["password", "username", "login", "signin", "execution"]),
        "cas": any(token in lowered for token in ["cas/login", "/cas/", "loginlt", "execution"]),
        "captcha": "captcha" in lowered,
        "oauth": "oauth" in lowered,
        "saml": "saml" in lowered,
    }


def classify(original_url: str, response: dict) -> dict:
    original_host = urlparse(original_url).hostname or ""
    location = response["headers"].get("Location", response["headers"].get("location", ""))
    location_abs = urljoin(original_url, location) if location else ""
    parsed_location = urlparse(location_abs) if location_abs else None
    inline = detect_inline_login(response["body_text"])
    query = parse_qs(parsed_location.query) if parsed_location else {}

    auth_pattern = "unknown"
    gateway_base = ""
    gateway_host = ""
    service_hint = ""
    redirect_keys: list[str] = []

    if location_abs:
        lowered_loc = location_abs.lower()
        redirect_keys = sorted(query.keys())
        service_hint = (query.get("service") or [""])[0]
        if "/cas/" in lowered_loc or "cas/login" in lowered_loc:
            auth_pattern = "cas-redirect"
            gateway_base = derive_gateway_base(location_abs)
        elif "oauth" in lowered_loc:
            auth_pattern = "oauth-redirect"
            gateway_base = derive_gateway_base(location_abs)
        elif "saml" in lowered_loc or "sso" in lowered_loc:
            auth_pattern = "sso-redirect"
            gateway_base = derive_gateway_base(location_abs)
        gateway_host = parsed_location.hostname or ""
    elif inline["cas"]:
        auth_pattern = "cas-login-page"
        gateway_base = derive_gateway_base(response["final_url"])
        gateway_host = urlparse(gateway_base).hostname or ""
    elif inline["oauth"] or inline["saml"]:
        auth_pattern = "federated-login-page"
        gateway_base = derive_gateway_base(response["final_url"])
        gateway_host = urlparse(gateway_base).hostname or ""
    elif response["status"] in {200, 401, 403}:
        auth_pattern = "app-or-public"

    new_hosts = []
    if gateway_host and gateway_host != original_host:
        new_hosts.append(gateway_host)

    return {
        "auth_pattern": auth_pattern,
        "redirect_location": location_abs,
        "gateway_base": gateway_base,
        "gateway_host": gateway_host,
        "service_hint": service_hint,
        "redirect_query_keys": redirect_keys,
        "new_hosts": new_hosts,
        "inline_login": inline,
    }


def load_urls(path: str) -> list[str]:
    if not path:
        return []
    file_path = Path(path).expanduser().resolve()
    return [line.strip() for line in file_path.read_text(encoding="utf-8").splitlines() if line.strip()]


def row_next_steps(row: dict, manifest: str) -> list[str]:
    steps = []
    if row.get("new_hosts"):
        steps.append(f'保留跳转/响应来源证据后，将当前认证链直接依赖的 host 作为后续最小验证目标：{row["gateway_host"]}')
    if row["auth_pattern"] in {"cas-redirect", "cas-login-page"} and row["gateway_base"]:
        steps.append(f'再用 scripts/cas_rest_login.py --target "{row["gateway_base"]}" --username <user> --password-file <file>')
        if row["service_hint"]:
            steps.append(
                f'如果拿到 TGT，再用 scripts/cas_service_ticket.py --target "{row["gateway_base"]}" --tgt <TGT> --service "{row["service_hint"]}"'
            )
    return steps or ["当前结果更像普通页面；先回到 playbook 继续做低噪声入口确认。"]


def main() -> int:
    parser = argparse.ArgumentParser(description="Passively map service -> gateway -> service-hint flows before CAS deepening.")
    parser.add_argument("--url", action="append", default=[], help="Repeatable service URL")
    parser.add_argument("--url-file", default="", help="File with one service URL per line")
    parser.add_argument("--manifest", default="", help="Optional manifest path for sample scope-check commands")
    parser.add_argument("--follow-redirects", action="store_true", help="Follow redirects instead of preserving the first hop")
    parser.add_argument("--timeout", type=int, default=DEFAULT_TIMEOUT, help="HTTP timeout seconds")
    parser.add_argument("--output", default="", help="Optional path to write JSON result")
    args = parser.parse_args()

    urls = [normalize_url(item) for item in args.url if item.strip()] + [normalize_url(item) for item in load_urls(args.url_file)]
    urls = [item for item in urls if item]
    urls = list(dict.fromkeys(urls))
    if not urls:
        raise SystemExit("At least one --url or --url-file entry is required")

    rows = []
    all_gateway_hosts = set()
    for url in urls:
        response = http_get(url, timeout=max(1, args.timeout), follow_redirects=args.follow_redirects)
        classification = classify(url, response)
        all_gateway_hosts.update(classification["new_hosts"])
        rows.append(
            {
                "url": url,
                "service_host": urlparse(url).hostname or "",
                "response": {
                    "status": response["status"],
                    "final_url": response["final_url"],
                    "content_type": response["headers"].get("Content-Type", response["headers"].get("content-type", "")),
                    "error": response["error"],
                    "body_preview": preview(response["body_text"]),
                },
                **classification,
            }
        )

    for row in rows:
        row["recommended_next_steps"] = row_next_steps(row, args.manifest)

    result = {
        "services_requested": len(urls),
        "follow_redirects": args.follow_redirects,
        "gateway_hosts_discovered": sorted(all_gateway_hosts),
        "services": rows,
        "protocol_scripts": [
            "scripts/cas_rest_login.py",
            "scripts/cas_service_ticket.py",
        ],
        "overall_next_steps": [
            "先把 service -> gateway -> service 参数链拉平，再决定是否进入 CAS REST 或浏览器登录流。",
            "发现新 gateway host 时，保存当前跳转或响应来源；只有认证链的直接依赖继续进入最小验证。",
        ],
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
