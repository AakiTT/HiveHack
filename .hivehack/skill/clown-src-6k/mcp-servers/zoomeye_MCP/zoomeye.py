"""ZoomEye(知道创宇) 资产搜索 MCP server (stdio).

官方 v2 API（https://github.com/zoomeye-ai/mcp_zoomeye 同款）：
- POST https://api.zoomeye.ai/v2/search
- Header: API-KEY
- Body: {"qbase64": <b64查询>, "page": n, "pagesize": n, "fields": "...", "sub_type": "v4|v6|web"}
- 成功码 60000；402/credits_insufficient = 积分不足；403 area = 区域限制（自动走代理重试）

网络策略：先直连；遇 403 区域限制/连接错误 → 自动切 ZOOMEYE_PROXY（默认 http://127.0.0.1:7890）重试。
查询语法：domain="x" / ip="x" / port="x" / host="x" / title="x" / app="x" / site="x" / service="x"
"""

from __future__ import annotations

import base64
import json
import os
from typing import Any

import httpx
from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP

load_dotenv()

mcp = FastMCP("zoomeyesearch")

ZOOMEYE_API = "https://api.zoomeye.ai/v2/search"
USER_AGENT = "zoomeye-mcp/1.0"
DEFAULT_FIELDS = "ip,port,domain,hostname,service,title,product,os,country,city"

ZOOMEYE_API_KEY = os.getenv("ZOOMEYE_API_KEY", "").strip()
ZOOMEYE_API_KEY_BACKUP = os.getenv("ZOOMEYE_API_KEY_BACKUP", "").strip()
ZOOMEYE_PROXY = os.getenv("ZOOMEYE_PROXY", "http://127.0.0.1:7890").strip()

_exhausted: set[str] = set()


def _key_list() -> list[tuple[str, str]]:
    keys = [("primary", ZOOMEYE_API_KEY), ("backup", ZOOMEYE_API_KEY_BACKUP)]
    valid = [k for k in keys if k[1]]
    live = [k for k in valid if k[0] not in _exhausted]
    dead = [k for k in valid if k[0] in _exhausted]
    return live + dead


def _is_quota_error(data: dict[str, Any]) -> bool:
    code = data.get("code")
    err = str(data.get("error") or "")
    msg = str(data.get("message") or data.get("msg") or "")
    if err in ("credits_insufficient",) or "insufficient" in msg or "积分" in msg:
        return True
    if str(data.get("status_code")) == "402":
        return True
    return False


def _is_area_block(data: dict[str, Any], text: str) -> bool:
    if "not available in your area" in text:
        return True
    if str(data.get("status_code")) == "403":
        return True
    return False


def build_query(
    domain: str = "",
    ip: str = "",
    port: str = "",
    host: str = "",
    title: str = "",
    app: str = "",
    service: str = "",
    site: str = "",
) -> str:
    parts: list[str] = []
    if domain:
        parts.append(f'domain="{domain}"')
    if ip:
        parts.append(f'ip="{ip}"')
    if port:
        parts.append(f'port="{port}"')
    if host:
        parts.append(f'host="{host}"')
    if title:
        parts.append(f'title="{title}"')
    if app:
        parts.append(f'app="{app}"')
    if service:
        parts.append(f'service="{service}"')
    if site:
        parts.append(f'site="{site}"')
    return " AND ".join(parts)


async def _post_once(key: str, body: dict[str, Any], use_proxy: bool) -> tuple[dict[str, Any], str, int]:
    headers = {"API-KEY": key, "Content-Type": "application/json", "User-Agent": USER_AGENT}
    client_kwargs = {"proxy": ZOOMEYE_PROXY} if use_proxy else {"trust_env": False}
    async with httpx.AsyncClient(**client_kwargs) as client:
        resp = await client.post(ZOOMEYE_API, headers=headers, json=body, timeout=40.0)
        text = resp.text
        try:
            data = resp.json()
        except Exception:
            data = {"status_code": resp.status_code, "message": text[:300]}
        return data, text, resp.status_code


async def _search_with_fallback(key: str, body: dict[str, Any]) -> tuple[dict[str, Any], str]:
    """直连优先；403 区域限制/连接错误 → 代理重试。返回 (data, note)。"""
    note = "direct"
    try:
        data, text, status = await _post_once(key, body, use_proxy=False)
        if _is_area_block(data, text):
            note = "direct-blocked->proxy"
            data, text, status = await _post_once(key, body, use_proxy=True)
        return data, note
    except Exception as e:
        # 直连网络错误 → 代理重试
        note = f"direct-error({type(e).__name__})->proxy"
        try:
            data, text, status = await _post_once(key, body, use_proxy=True)
            return data, note
        except Exception as e2:
            return {"status_code": 0, "message": f"direct: {e}; proxy: {e2}"}, note


@mcp.tool()
async def zoomeye_search(
    domain: str = "",
    ip: str = "",
    port: str = "",
    host: str = "",
    title: str = "",
    app: str = "",
    service: str = "",
    site: str = "",
    page: int = 1,
    pagesize: int = 100,
    sub_type: str = "v4",
    fields: str = "",
) -> str:
    """ZoomEye 资产搜索（组合查询，自动代理回退）。返回 ip/port/domain/service/title/product 等字段与 total。

    Args:
        domain: 根域名（如 qianxin.com）
        ip: IP 地址
        port: 端口
        host: 主机名
        title: 网页标题
        app: 应用/组件名（如 thinkphp）
        service: 服务名（如 http）
        site: 域名
        page: 页码
        pagesize: 每页（默认100）
        sub_type: v4=IPv4资产(默认) v6=IPv6 web=Web应用
        fields: 返回字段（逗号分隔，默认精简集）
    """
    query = build_query(domain, ip, port, host, title, app, service, site)
    if not query:
        return "错误：至少提供一个查询条件（domain/ip/port/host/title/app/service/site）"

    keys = _key_list()
    if not keys:
        return "错误：未配置 ZOOMEYE_API_KEY（在 opencode.json mcp.zoomeye.environment 或 zoomeye_MCP/.env 填入）"

    q_b64 = base64.b64encode(query.encode("utf-8")).decode("ascii")
    body = {
        "qbase64": q_b64,
        "page": page,
        "pagesize": pagesize,
        "sub_type": sub_type,
    }
    if fields:
        body["fields"] = fields
    else:
        body["fields"] = DEFAULT_FIELDS

    last_err = ""
    for label, key in keys:
        data, note = await _search_with_fallback(key, body)
        if _is_quota_error(data):
            _exhausted.add(label)
            last_err = f"{label}: 资源积分不足({data.get('error') or data.get('message')})，到 www.zoomeye.ai 个人中心充值/领取"
            continue
        if data.get("code") == 60000 and isinstance(data.get("data"), list):
            rows = []
            for it in data["data"]:
                t = it.get("title")
                if isinstance(t, list):
                    t = t[0] if t else None
                rows.append({
                    "ip": it.get("ip"),
                    "port": it.get("port"),
                    "domain": it.get("domain"),
                    "hostname": it.get("hostname"),
                    "service": it.get("service"),
                    "title": t,
                    "product": it.get("product"),
                    "os": it.get("os"),
                    "location": f"{it.get('country', '')} {it.get('city', '')}".strip() or None,
                })
            out = {
                "query": query,
                "total": data.get("total"),
                "count": len(rows),
                "page": page,
                "via": note,
                "rows": rows,
            }
            return json.dumps(out, ensure_ascii=False, default=str)
        last_err = f"{label}[{note}]: code={data.get('code') or data.get('status_code')} message={str(data.get('message'))[:150]}"
    return f"错误：全部 key 不可用。{last_err}"


if __name__ == "__main__":
    mcp.run()
