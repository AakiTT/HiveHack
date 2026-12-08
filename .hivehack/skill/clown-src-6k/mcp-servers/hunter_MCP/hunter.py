"""鹰图(Qianxin HUNTER) 资产搜索 MCP server (stdio).

多 key 轮换（主 HUNTER_API_KEY → backup HUNTER_API_KEY_BACKUP），配额不足(code 402/积分耗尽)自动切下一个。
查询语法映射：domain->domain.suffix / ip->ip / port->port / host->domain / title->web.title / body->web.body / icp->icp.name / status_code->web.status_code
API 文档：https://hunter.qianxin.com/home/helpCenter?r=5-1-1
"""

from __future__ import annotations

import base64
import os
from typing import Any

import httpx
from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP

load_dotenv()

mcp = FastMCP("huntersearch")

HUNTER_API = "https://hunter.qianxin.com/openApi/search"
USER_AGENT = "hunter-mcp/1.0"

HUNTER_API_KEY = os.getenv("HUNTER_API_KEY", "").strip()
HUNTER_API_KEY_BACKUP = os.getenv("HUNTER_API_KEY_BACKUP", "").strip()

_exhausted: set[str] = set()


def _key_list() -> list[tuple[str, str]]:
    keys = [("primary", HUNTER_API_KEY), ("backup", HUNTER_API_KEY_BACKUP)]
    valid = [k for k in keys if k[1]]
    live = [k for k in valid if k[0] not in _exhausted]
    dead = [k for k in valid if k[0] in _exhausted]
    return live + dead


def _is_quota_error(data: dict[str, Any]) -> bool:
    code = data.get("code")
    if code in (402,):
        return True
    msg = str(data.get("message") or data.get("msg") or "")
    if any(w in msg for w in ("积分", "额度", "配额", "上限", "限制")):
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
    status_code: str = "",
) -> str:
    parts: list[str] = []
    if domain:
        parts.append(f'domain.suffix="{domain}"')
    if ip:
        parts.append(f'ip="{ip}"')
    if port:
        parts.append(f'port="{port}"')
    if host:
        parts.append(f'domain="{host}"')
    if body:
        parts.append(f'web.body="{body}"')
    if title:
        parts.append(f'web.title="{title}"')
    if icp:
        parts.append(f'icp.name="{icp}"')
    if status_code:
        parts.append(f'web.status_code="{status_code}"')
    return " && ".join(parts)


async def _search_once(key: str, query: str, page: int, page_size: int, is_web: int) -> dict[str, Any]:
    # hunter openApi 要求 search 参数为 URL-safe Base64
    q_b64 = base64.urlsafe_b64encode(query.encode("utf-8")).decode("ascii").rstrip("=")
    params = {
        "api-key": key,
        "search": q_b64,
        "page": page,
        "page_size": page_size,
        "is_web": is_web,
    }
    async with httpx.AsyncClient() as client:
        resp = await client.get(HUNTER_API, params=params, headers={"User-Agent": USER_AGENT}, timeout=30.0)
        try:
            data = resp.json()
        except Exception:
            data = {"code": resp.status_code, "message": resp.text[:300]}
        return data


@mcp.tool()
async def hunter_search(
    domain: str = "",
    ip: str = "",
    port: str = "",
    host: str = "",
    body: str = "",
    title: str = "",
    icp: str = "",
    status_code: str = "",
    page: int = 1,
    page_size: int = 100,
    is_web: int = 3,
) -> str:
    """鹰图资产搜索（组合查询）。is_web: 3=web资产 1=服务资产。返回 url/ip/port/domain/protocol/title 等字段与剩余积分。

    Args:
        domain: 根域名（后缀匹配，如 qianxin.com）
        ip: IP 地址
        port: 端口
        host: 精确域名
        body: 网页正文
        title: 网页标题
        icp: ICP 备案主体名
        status_code: HTTP 状态码（默认 200）
        page: 页码
        page_size: 每页（最大100）
        is_web: 资产类型 3=web 1=服务
    """
    query = build_query(domain, ip, port, host, body, title, icp, status_code)
    if not query:
        return "错误：至少提供一个查询条件（domain/ip/port/host/title/body/icp/status_code）"

    keys = _key_list()
    if not keys:
        return "错误：未配置 HUNTER_API_KEY（在 opencode.json mcp.hunter.environment 或 hunter_MCP/.env 填入）"

    last_err = ""
    for label, key in keys:
        try:
            data = await _search_once(key, query, page, page_size, is_web)
        except Exception as e:
            last_err = f"{label}: {e}"
            continue
        if _is_quota_error(data):
            _exhausted.add(label)
            last_err = f"{label}: 配额不足({data.get('code')} {data.get('message', '')})"
            continue
        if data.get("code") == 200 and isinstance(data.get("data"), dict):
            d = data["data"]
            arr = d.get("arr") or []
            rows = []
            for it in arr:
                rows.append({
                    "url": it.get("url"),
                    "ip": it.get("ip"),
                    "port": it.get("port"),
                    "domain": it.get("domain"),
                    "protocol": it.get("protocol"),
                    "title": it.get("title"),
                })
            quota = d.get("rest_quota")
            if isinstance(quota, dict):
                quota = quota.get("api_Surplus_Limit")
            out = {
                "query": query,
                "total": d.get("total"),
                "count": len(rows),
                "rows": rows,
                "rest_quota": quota,
            }
            import json
            return json.dumps(out, ensure_ascii=False)
        last_err = f"{label}: code={data.get('code')} message={str(data.get('message'))[:200]}"
    return f"错误：全部 key 不可用。{last_err}"


if __name__ == "__main__":
    mcp.run()
