"""微步在线(ThreatBook) 威胁情报 MCP server (stdio).

社区版可用接口（已实测）：
- ip_reputation: IP 信誉（is_malicious/severity/judgments/asn/scene）
- dns: 域名失陷检测（域名信誉/威胁判定）

高级接口（ip/query、domain/query、sub_domains、domain_context）需付费套餐；
调用会返回"没有访问接口权限"，保留入口以便 key 升级后即用。

SRC 用途：进站前查目标 IP/域名信誉（是否恶意/扫描源）、ASN/地理位置背景、可疑资产风险评估。

API: https://api.threatbook.cn/v3/*
鉴权：query 参数 apikey（不是 header）；查询参数名 resource
文档: https://x.threatbook.com/v5/apiDocs
"""

from __future__ import annotations

import json
import os
from typing import Any

import httpx
from dotenv import load_dotenv
from mcp.server.fastmcp import FastMCP

load_dotenv()

mcp = FastMCP("threatbooksearch")

THREATBOOK_BASE = "https://api.threatbook.cn/v3"
USER_AGENT = "threatbook-mcp/1.0"

THREATBOOK_API_KEY = os.getenv("THREATBOOK_API_KEY", "").strip()
THREATBOOK_API_KEY_BACKUP = os.getenv("THREATBOOK_API_KEY_BACKUP", "").strip()

_exhausted: set[str] = set()

SCENES = {
    "ip": ("scene/ip_reputation", "IP 信誉（is_malicious/severity/judgments/asn/scene，支持逗号分隔批量100个）"),
    "dns": ("scene/dns", "域名失陷检测（域名威胁判定）"),
    "ip_query": ("ip/query", "IP 全维度分析（需付费权限）"),
    "domain": ("domain/query", "域名全维度分析（需付费权限）"),
    "subdomains": ("domain/sub_domains", "子域名查询（需付费权限）"),
}


def _key_list() -> list[tuple[str, str]]:
    keys = [("primary", THREATBOOK_API_KEY), ("backup", THREATBOOK_API_KEY_BACKUP)]
    valid = [k for k in keys if k[1]]
    live = [k for k in valid if k[0] not in _exhausted]
    dead = [k for k in valid if k[0] in _exhausted]
    return live + dead


def _is_quota_error(data: dict[str, Any]) -> bool:
    code = str(data.get("response_code"))
    msg = str(data.get("verbose_msg") or data.get("message") or "")
    # 注意：权限不足不是配额问题。若把“权限”并入这里，会把这个 key 标记为
    # 全场景耗尽，导致同一会话内免费的 scene=ip/dns 也被连带禁用。
    if any(w in msg for w in ("积分", "额度", "配额", "不足", "余额", "过期", "上限", "绑定")):
        return True
    if code in ("402", "403", "1001", "1002", "1003", "1004", "1005", "1006"):
        return True
    return False


async def _get(key: str, path: str, resource: str) -> dict[str, Any]:
    url = f"{THREATBOOK_BASE}/{path}"
    params = {"apikey": key, "resource": resource, "lang": "zh"}
    async with httpx.AsyncClient() as client:
        resp = await client.get(url, params=params, headers={"User-Agent": USER_AGENT}, timeout=30.0)
        try:
            data = resp.json()
        except Exception:
            data = {"response_code": resp.status_code, "verbose_msg": resp.text[:300]}
        return data


@mcp.tool()
async def threatbook_lookup(
    resource: str,
    scene: str = "ip",
) -> str:
    """微步威胁情报查询。scene: ip=IP信誉(默认,is_malicious/severity/judgments/asn,支持批量逗号分隔) / dns=域名失陷检测 / ip_query=IP全维度(付费) / domain=域名全维度(付费) / subdomains=子域名(付费)。

    Args:
        resource: IP 或域名（ip 场景支持逗号分隔最多 100 个）
        scene: ip | dns | ip_query | domain | subdomains
    """
    if scene not in SCENES:
        return f"错误：scene 只支持 {' / '.join(SCENES)}"

    keys = _key_list()
    if not keys:
        return "错误：未配置 THREATBOOK_API_KEY（在 opencode.json mcp.threatbook.environment 或 threatbook_MCP/.env 填入）"

    path, desc = SCENES[scene]
    last_err = ""
    for label, key in keys:
        try:
            data = await _get(key, path, resource)
        except Exception as e:
            last_err = f"{label}: {e}"
            continue
        if _is_quota_error(data):
            _exhausted.add(label)
            last_err = f"{label}: 配额/权限不足({data.get('response_code')} {str(data.get('verbose_msg'))[:100]})"
            continue
        code = data.get("response_code")
        if str(code) == "0":
            return json.dumps(data, ensure_ascii=False, default=str)
        # -1 无权限时给出可用替代提示
        hint = ""
        if "权限" in str(data.get("verbose_msg")):
            hint = f"（{desc} 在当前 key 无权限；社区版可用 scene=ip / dns）"
        last_err = f"{label}: response_code={code} verbose_msg={str(data.get('verbose_msg'))[:150]}{hint}"
    return f"错误：全部 key 不可用。{last_err}"


if __name__ == "__main__":
    mcp.run()
