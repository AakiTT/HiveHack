"""Quake(360) 资产搜索 MCP server (stdio).

多 key 轮换（主 QUAKE_API_KEY → backup QUAKE_API_KEY_BACKUP），配额不足自动切下一个。
查询语法映射：domain->domain:"X" / ip->ip:"X" / port->port:"X" / host->hostname:"X" / title->title:"X" / body->body:"X" / icp->icp:"X" / app->app:"X"
API: POST https://quake.360.net/api/v3/search/quake_service (服务) / quake_host (主机)
鉴权：Header X-QuakeToken
查询串需 Base64 编码（与鹰图一致的坑）
API 文档：https://quake.360.net/quake/#/help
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

mcp = FastMCP("quakesearch")

QUAKE_API_SERVICE = "https://quake.360.net/api/v3/search/quake_service"
QUAKE_API_HOST = "https://quake.360.net/api/v3/search/quake_host"
USER_AGENT = "quake-mcp/1.0"

QUAKE_API_KEY = os.getenv("QUAKE_API_KEY", "").strip()
QUAKE_API_KEY_BACKUP = os.getenv("QUAKE_API_KEY_BACKUP", "").strip()

_exhausted: set[str] = set()


def _key_list() -> list[tuple[str, str]]:
    keys = [("primary", QUAKE_API_KEY), ("backup", QUAKE_API_KEY_BACKUP)]
    valid = [k for k in keys if k[1]]
    live = [k for k in valid if k[0] not in _exhausted]
    dead = [k for k in valid if k[0] in _exhausted]
    return live + dead


def _is_quota_error(data: dict[str, Any]) -> bool:
    code = data.get("code")
    if code in ("2.", 400, "402"):
        pass  # code may be string like "0"; handle message below
    msg = str(data.get("message") or data.get("msg") or "")
    if any(w in msg for w in ("积分", "额度", "配额", "不足", "余额", "上限", "流量")):
        return True
    if str(code) == "402":
        return True
    return False


def build_query(
    domain: str = "",
    ip: str = "",
    port: str = "",
    host: str = "",
    body: str = "",
    title: str = "",
    icp: str = "",
    app: str = "",
    service: str = "",
) -> str:
    parts: list[str] = []
    if domain:
        parts.append(f'domain:"{domain}"')
    if ip:
        parts.append(f'ip:"{ip}"')
    if port:
        parts.append(f'port:"{port}"')
    if host:
        parts.append(f'hostname:"{host}"')
    if body:
        parts.append(f'body:"{body}"')
    if title:
        parts.append(f'title:"{title}"')
    if icp:
        parts.append(f'icp:"{icp}"')
    if app:
        parts.append(f'app:"{app}"')
    if service:
        parts.append(f'service:"{service}"')
    return " AND ".join(parts)


async def _search_once(key: str, query: str, page: int, size: int, ignore_cache: bool, endpoint: str) -> dict[str, Any]:
    payload = {
        "query": query,  # Quake v3 直接传明文（实测 Base64 会报 q3015）
        "start": (page - 1) * size,
        "size": size,
        "ignore_cache": ignore_cache,
    }
    headers = {
        "X-QuakeToken": key,
        "User-Agent": USER_AGENT,
        "Content-Type": "application/json",
    }
    async with httpx.AsyncClient() as client:
        resp = await client.post(endpoint, json=payload, headers=headers, timeout=30.0)
        try:
            data = resp.json()
        except Exception:
            data = {"code": resp.status_code, "message": resp.text[:300]}
        return data


@mcp.tool()
async def quake_search(
    domain: str = "",
    ip: str = "",
    port: str = "",
    host: str = "",
    body: str = "",
    title: str = "",
    icp: str = "",
    app: str = "",
    service: str = "",
    page: int = 1,
    page_size: int = 100,
    ignore_cache: bool = False,
    search_host: bool = False,
) -> str:
    """Quake(360) 资产搜索（组合查询）。返回 ip/port/hostname/service/title 等字段与配额信息。

    Args:
        domain: 根域名（如 qianxin.com）
        ip: IP 地址
        port: 端口
        host: 精确主机名
        body: 网页正文
        title: 网页标题
        icp: ICP 备案
        app: 应用/组件名（如 Apache-Shiro, ThinkPHP）
        service: 服务名（如 http, mysql）
        page: 页码
        page_size: 每页（默认100）
        ignore_cache: 忽略缓存拿最新
        search_host: False=服务搜索(默认) True=主机搜索
    """
    query = build_query(domain, ip, port, host, body, title, icp, app, service)
    if not query:
        return "错误：至少提供一个查询条件（domain/ip/port/host/title/body/icp/app/service）"

    keys = _key_list()
    if not keys:
        return "错误：未配置 QUAKE_API_KEY（在 opencode.json mcp.quake.environment 或 quake_MCP/.env 填入）"

    endpoint = QUAKE_API_HOST if search_host else QUAKE_API_SERVICE
    last_err = ""
    for label, key in keys:
        try:
            data = await _search_once(key, query, page, page_size, ignore_cache, endpoint)
        except Exception as e:
            last_err = f"{label}: {e}"
            continue
        if _is_quota_error(data):
            _exhausted.add(label)
            last_err = f"{label}: 配额不足({data.get('code')} {str(data.get('message'))[:100]})"
            continue
        if str(data.get("code")) == "0" and isinstance(data.get("data"), list):
            rows = []
            for it in data["data"]:
                loc = it.get("location") or {}
                svc = it.get("service") or {}
                http_info = svc.get("http") if isinstance(svc.get("http"), dict) else {}
                rows.append({
                    "ip": it.get("ip"),
                    "port": it.get("port"),
                    "hostname": (it.get("hostname") or [""])[0] if isinstance(it.get("hostname"), list) else it.get("hostname"),
                    "service": svc.get("name"),
                    "title": http_info.get("title") if http_info else None,
                    "component": [c.get("product_name") for c in svc.get("component", []) if isinstance(c, dict)][:3],
                    "location": f"{loc.get('province', '')}{loc.get('city', '')}",
                    "org": it.get("org") or "",
                })
            out = {
                "query": query,
                "total": data.get("meta") or {},
                "count": len(rows),
                "rows": rows,
                "user_quota": (data.get("user_quota") or {}),
            }
            return json.dumps(out, ensure_ascii=False, default=str)
        last_err = f"{label}: code={data.get('code')} message={str(data.get('message'))[:150]}"
    return f"错误：全部 key 不可用。{last_err}"


if __name__ == "__main__":
    mcp.run()
