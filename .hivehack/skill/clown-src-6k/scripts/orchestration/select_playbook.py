#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from urllib.parse import urlparse

from branch_manager import load_state, rebuild, save_state, utc_now


PHASE_READS = {
    "scope": [
        {
            "path": "references/compliance.md",
            "read_mode": "required",
            "reason": "先确认授权边界、停止条件和不可触碰区域。",
        },
        {
            "path": "references/output-contract.md",
            "read_mode": "recommended",
            "reason": "从一开始就知道证据、观察、分支和 findings 应该落到哪里。",
        },
    ],
    "recon": [
        {
            "path": "references/human-operator-loop.md",
            "read_mode": "required",
            "reason": "先观察、再建模、再分支、再做最小动作。",
        },
        {
            "path": "references/tool-selection.md",
            "read_mode": "required",
            "reason": "按运行时证据选择浏览器、HTTP、源码或本地分析执行面。",
        },
        {
            "path": "references/strategy/10-passive-recon.md",
            "read_mode": "recommended",
            "reason": "先把入口、指纹、对象和参数面拉平。",
        },
    ],
    "discover": [
        {
            "path": "references/human-operator-loop.md",
            "read_mode": "required",
            "reason": "保持 observation → hypothesis → minimal verify 的节奏。",
        },
        {
            "path": "references/output-contract.md",
            "read_mode": "required",
            "reason": "让观察、分支、findings 和报告骨架能衔接起来。",
        },
        {
            "path": "references/direct-execution-contract.md",
            "read_mode": "recommended",
            "reason": "保持 direct mode、最小差分、分支预算和真实覆盖标准。",
        },
        {
            "path": "references/strategy/01-attack-priority.md",
            "read_mode": "recommended",
            "reason": "帮助在多个入口里选高价值主线，而不是平均用力。",
        },
    ],
    "exploit": [
        {
            "path": "references/strategy/12-exploit-postexp.md",
            "read_mode": "required",
            "reason": "利用、提权、横移必须保持低噪声、可复现、可回退。",
        },
        {
            "path": "references/output-contract.md",
            "read_mode": "required",
            "reason": "让利用链证据、权限矩阵和报告骨架一致。",
        },
    ],
    "report": [
        {
            "path": "references/compliance.md",
            "read_mode": "required",
            "reason": "交付前重新确认边界与合规红线。",
        },
        {
            "path": "references/templates/report-pentest.md",
            "read_mode": "required",
            "reason": "按统一结构收敛报告。",
        },
        {
            "path": "references/output-contract.md",
            "read_mode": "required",
            "reason": "按已有 findings / branch / evidence 自动起骨架。",
        },
    ],
}


SHAPE_RULES = [
    {
        "name": "miniapp-runtime",
        "keywords": {"wmpf", "miniapp", "miniprogram", "wechat", "wx.request", "wx.login", "__wxconfig", "appservice", "webview", "scene=1005"},
        "reason": "miniapp runtime first",
    },
    {
        "name": "runtime-protocol",
        "keywords": {"websocket", "sse", "eventsource", "subscription", "graphql", "stream"},
        "reason": "存在实时或协议面，先从真实用户动作关联握手、消息和状态。",
    },
    {
        "name": "integration-flow",
        "keywords": {"webhook", "callback", "queue", "worker", "retry", "notification", "eventbus"},
        "reason": "存在异步或集成链，先验证任务/结果归属与信任传递。",
    },
    {
        "name": "authenticated-workflow",
        "keywords": {"profile", "member", "invite", "reset", "order", "checkout", "approval", "submit", "update", "delete"},
        "reason": "入口像已认证业务流，先建身份、对象、状态和运行时调用矩阵。",
    },
    {
        "name": "education-business",
        "keywords": {"student", "teacher", "course", "grade", "exam", "dorm", "campus", "classroom"},
        "reason": "入口包含教育业务对象，优先验证角色、记录、状态和导出范围。",
    },
    {
        "name": "commerce-transaction",
        "keywords": {"cart", "checkout", "payment", "coupon", "refund", "inventory", "invoice", "shipping"},
        "reason": "入口包含交易状态，优先还原订单归属、价格与回调绑定。",
    },
    {
        "name": "saas-multitenant",
        "keywords": {"workspace", "organization", "team", "tenant", "member", "project", "department"},
        "reason": "入口包含多租户语义，优先验证对象、成员、令牌和导出隔离。",
    },
    {
        "name": "login-gateway",
        "keywords": {
            "login",
            "signin",
            "auth",
            "oauth",
            "saml",
            "cas",
            "sso",
            "ticket",
            "execution",
            "passport",
        },
        "reason": "入口更像登录网关或认证边界，不宜直接当成普通业务页。",
    },
    {
        "name": "admin-control-plane",
        "keywords": {
            "admin",
            "manage",
            "console",
            "dashboard",
            "system",
            "config",
            "settings",
            "tenant",
            "role",
            "ops",
        },
        "reason": "入口更像后台或控制面，优先看角色边界、危险配置和维护接口。",
    },
    {
        "name": "list-detail-crud",
        "keywords": {
            "list",
            "detail",
            "profile",
            "query",
            "search",
            "page",
            "userid",
            "studentid",
            "fileid",
            "taskid",
            "orderid",
            "recordid",
        },
        "reason": "入口更像对象读取/修改面，优先考虑对象授权与隐藏参数。",
    },
    {
        "name": "file-flow",
        "keywords": {
            "upload",
            "download",
            "file",
            "files",
            "attachment",
            "preview",
            "import",
            "export",
            "image",
            "zip",
            "pdf",
        },
        "reason": "入口更像文件链，先拆上传、预览、下载、导入、导出是同一条还是多条链。",
    },
    {
        "name": "export-flow",
        "keywords": {"export", "download", "excel", "csv", "report", "pdf", "print"},
        "reason": "入口更像导出/下载，优先看作用域、任务归属与对象边界。",
    },
    {
        "name": "approval-workflow",
        "keywords": {"approve", "review", "audit", "workflow", "process", "submit", "revoke", "sign"},
        "reason": "入口更像状态流或审批流，先画状态机，再考虑 replay / race。",
    },
    {
        "name": "async-job",
        "keywords": {"async", "batch", "job", "queue", "progress", "callback", "schedule"},
        "reason": "入口更像异步任务，优先看任务归属、结果读取和回调面。",
    },
    {
        "name": "cms-sitebuilder",
        "keywords": {"cms", "content", "template", "builder", "editor", "publish", "article", "page"},
        "reason": "入口更像内容管理或页面构建系统，先拆内容对象、模板、发布链。",
    },
    {
        "name": "vpn-proxy",
        "keywords": {"webvpn", "vpn", "proxy", "tunnel", "gateway", "intranet", "jump"},
        "reason": "入口更像网关/代理，先区分壳与下游，再处理 scope 扩张。",
    },
    {
        "name": "cloud-console",
        "keywords": {"cloud", "cluster", "namespace", "bucket", "vpc", "iam", "ecs", "k8s", "project"},
        "reason": "入口更像云控制台，优先看租户边界、危险配置和高权限操作。",
    },
    {
        "name": "internal-identity",
        "keywords": {"ldap", "kerberos", "ntlm", "ad", "idp", "identity", "domain"},
        "reason": "入口更像身份基础设施，优先看信任边界、令牌和目录对象。",
    },
    {
        "name": "source-audit",
        "keywords": {"repo", "git", "source", "jar", "war", "decompile", "dependency", "package"},
        "reason": "对象更像源码或制品，不应按在线 Web 入口思考。",
    },
    {
        "name": "binary-service",
        "keywords": {"tcp", "udp", "banner", "socket", "daemon", "elf", "pe"},
        "reason": "目标更像网络/二进制服务，优先要协议、端口、崩溃和对象模型。",
    },
    {
        "name": "spa-shell",
        "keywords": {"spa", "react", "vue", "angular", "main.js", "chunk", "remoteentry", "id=app", "id=root"},
        "reason": "前端很可能只是壳，真实业务面在 JS/XHR/fetch 背后。",
    },
]


LANE_RULES = [
    {
        "name": "login-gateway",
        "path": "references/lanes/api-auth-assurance.md",
        "reason": "当前是认证边界，先还原身份、令牌、重定向和下游服务关系。",
    },
    {
        "name": "miniapp-runtime",
        "path": "references/lanes/miniapp-runtime.md",
        "reason": "miniapp runtime lane",
    },
    {
        "name": "spa-shell",
        "path": "references/lanes/spa-js-api-mining.md",
        "reason": "当前更像前端壳 + 动态 API，不宜先把每个 URL 当真实后端面。",
    },
    {
        "name": "list-detail-crud",
        "path": "references/lanes/generic-api-authz.md",
        "reason": "当前更像对象面，优先看 BOLA/IDOR/隐藏参数，而不是先打 payload。",
    },
    {
        "name": "authenticated-workflow",
        "path": "references/lanes/authenticated-workflow-assurance.md",
        "reason": "当前是已认证业务流，必须先完成身份、对象、状态和运行时对照。",
    },
    {
        "name": "runtime-protocol",
        "path": "references/lanes/runtime-protocol-assurance.md",
        "reason": "当前出现实时/GraphQL 协议面，先用真实动作建协议状态机。",
    },
    {
        "name": "integration-flow",
        "path": "references/lanes/async-integration-assurance.md",
        "reason": "当前出现回调、worker 或异步链，先验证任务、结果和信任边界。",
    },
    {
        "name": "approval-workflow",
        "path": "references/lanes/generic-business-logic.md",
        "reason": "当前更像状态机或审批流，优先看状态边界、actor 边界和 replay。",
    },
    {
        "name": "async-job",
        "path": "references/lanes/generic-business-logic.md",
        "reason": "当前更像异步任务流，优先看任务归属和状态/结果读取边界。",
    },
    {
        "name": "education-business",
        "path": "references/lanes/education-business-assurance.md",
        "reason": "当前是教育业务对象，优先验证记录、代办、状态和导出边界。",
    },
    {
        "name": "commerce-transaction",
        "path": "references/lanes/commerce-transaction-assurance.md",
        "reason": "当前是交易状态机，优先验证订单归属、金额状态和回调绑定。",
    },
    {
        "name": "saas-multitenant",
        "path": "references/lanes/saas-multitenant-assurance.md",
        "reason": "当前是多租户对象面，优先验证 tenant/workspace 隔离。",
    },
    {
        "name": "cms-sitebuilder",
        "path": "references/lanes/cms-content-assurance.md",
        "reason": "当前是内容生命周期，优先验证草稿、预览、发布和媒体归属。",
    },
    {
        "name": "admin-control-plane",
        "path": "references/lanes/admin-control-plane.md",
        "reason": "当前更像后台/控制面，优先看角色边界、配置写路径和隐藏维护接口。",
    },
    {
        "name": "cloud-console",
        "path": "references/lanes/admin-control-plane.md",
        "reason": "云控制台也是控制面的一种，优先看租户和高权限操作边界。",
    },
    {
        "name": "file-flow",
        "path": "references/lanes/file-flow.md",
        "reason": "当前更像文件链，先拆上传/预览/下载/导出/导入各自的边界。",
    },
    {
        "name": "export-flow",
        "path": "references/lanes/file-flow.md",
        "reason": "导出/下载通常属于文件链的一部分，应优先看范围和对象边界。",
    },
    {
        "name": "vpn-proxy",
        "path": "references/lanes/webvpn-internal-pivot.md",
        "reason": "当前更像代理/网关，先分清网关壳与下游系统的真实关系。",
    },
]


SPECIAL_LANE_RULES = [
    {
        "keywords": {"cas", "sso", "execution", "service", "ticket"},
        "required_shape": "login-gateway",
        "path": "references/lanes/edu-cas-sso.md",
        "reason": "现场明确是 CAS/SSO/service-ticket 路线时，再读取这条 lane。",
    }
]


SHADOW_ARCHITECTURE_LANE = {
    "path": "references/lanes/shadow-architecture.md",
    "read_mode": "conditional",
    "reason": "现场同时具备运行时与结构/业务流证据，可建立待证伪的影子架构并排队验证。",
}

RUNTIME_EVIDENCE_SIGNALS = {
    "runtime",
    "runtime-snapshot",
    "runtime-request",
    "runtime-response",
    "xhr",
    "fetch",
    "har",
    "request-log",
    "api-inventory",
    "wmpf",
    "websocket",
    "sse",
}

STRUCTURE_OR_FLOW_SIGNALS = {
    "js",
    "bundle",
    "route",
    "route-table",
    "openapi",
    "schema",
    "source",
    "workflow",
    "state",
    "auth",
    "callback",
    "queue",
    "worker",
    "graphql",
}


PLAYBOOK_RULES = [
    {
        "keys": {"upload", "multipart", "attachment", "file"},
        "reads": [
            ("references/playbooks/file-upload/00-index.md", "required", "存在文件入口，先区分上传、归档、预览、下载哪一段最关键。"),
        ],
        "capabilities": {"browser-observe", "http-replay"},
        "actions": ["先还原文件链，再决定是校验绕过、对象越权还是解析器链。"],
    },
    {
        "keys": {"api", "rest", "json"},
        "reads": [
            ("references/playbooks/api-rest/00-index.md", "required", "存在明显 API 面，优先拆对象、鉴权、导出、批量和隐藏参数。"),
        ],
        "capabilities": {"http-replay"},
        "actions": ["先拉平对象模型和鉴权边界，再打弱点。"],
    },
    {
        "keys": {"graphql"},
        "reads": [
            ("references/playbooks/api-rest/00-index.md", "required", "存在 GraphQL 面，先按 API 面建模。"),
            ("references/playbooks/api-rest/11-graphql.md", "recommended", "如果 endpoint 已确认，再细看 introspection、批量查询和 schema 暴露。"),
        ],
        "capabilities": {"http-replay"},
        "actions": ["GraphQL 先看 schema、对象与鉴权，再决定是否进入注入/越权分支。"],
    },
    {
        "keys": {"auth", "oauth", "saml", "jwt", "sso", "cas", "login"},
        "reads": [
            ("references/playbooks/oauth-saml-jwt/00-index.md", "required", "存在认证/令牌/重定向/票据类信号。"),
        ],
        "capabilities": {"browser-observe", "http-replay", "browser-storage"},
        "actions": ["先确认认证边界、状态值、令牌流与下游 service 关系。"],
    },
    {
        "keys": {"sqli", "sql", "blind", "time-based"},
        "reads": [
            ("references/playbooks/sqli.md", "required", "出现注入信号时，必须按真假差分验证，不许单包下结论。"),
        ],
        "capabilities": {"http-replay", "sql-verify"},
        "actions": ["先做真假/不存在三组差分，再决定是否引入 sqlmap。"],
    },
    {
        "keys": {"xss", "dom-xss", "script"},
        "reads": [
            ("references/playbooks/xss/00-index.md", "required", "出现 XSS 信号时，先按类型和 sink 建模。"),
        ],
        "capabilities": {"browser-observe", "http-replay", "js-resource-mining"},
        "actions": ["先证实 sink 与上下文，再构造最小 payload。"],
    },
    {
        "keys": {"ssrf", "metadata", "host-header", "cache"},
        "reads": [
            ("references/playbooks/ssrf-cache-host/00-index.md", "required", "出现 SSRF / Host / cache 信号。"),
        ],
        "capabilities": {"http-replay", "custom-poc"},
        "actions": ["先区分回显、盲打、缓存、主机头混淆，再进入具体验证。"],
    },
    {
        "keys": {"rce", "ssti", "deserialization", "jndi", "jackson", "jrmp"},
        "reads": [
            ("references/playbooks/rce/00-index.md", "required", "出现 RCE / 模板 / 反序列化信号。"),
        ],
        "capabilities": {"http-replay", "custom-poc"},
        "actions": ["先确认语言、框架、触发面和出包方式，再定制 PoC。"],
    },
    {
        "keys": {"lfi", "rfi", "traversal", "path"},
        "reads": [
            ("references/playbooks/path-traversal/00-index.md", "required", "出现路径/文件读取信号。"),
        ],
        "capabilities": {"http-replay"},
        "actions": ["先排除 SPA/WAF 假象，再做真实文件差分。"],
    },
    {
        "keys": {"csrf", "logic", "business", "workflow", "approve", "review"},
        "reads": [
            ("references/playbooks/logic-flaws/00-index.md", "required", "出现业务流/状态流/审批流信号。"),
        ],
        "capabilities": {"browser-observe", "http-replay"},
        "actions": ["先画状态机和 actor 边界，再考虑 replay、越权或 race。"],
    },
    {
        "keys": {"race", "concurrency", "toctou"},
        "reads": [
            ("references/playbooks/race-conditions.md", "required", "出现竞态信号时，先建立单次成功链，不直接并发。"),
        ],
        "capabilities": {"http-replay", "custom-poc"},
        "actions": ["先做单步重放，再决定是否需要并发或队列竞争。"],
    },
    {
        "keys": {"llm", "prompt", "rag", "agent"},
        "reads": [
            ("references/playbooks/llm-prompt-injection/00-index.md", "required", "出现 AI / prompt / agent / tool-use 信号。"),
        ],
        "capabilities": {"browser-observe", "custom-poc"},
        "actions": ["先区分 direct / indirect / tool-use 三种边界。"],
    },
    {
        "keys": {"internal", "intranet", "exchange", "sharepoint", "kerberos", "ntlm", "ldap", "adcs"},
        "reads": [
            ("references/playbooks/intranet-postexp/00-index.md", "required", "出现内网/身份基础设施/横移信号。"),
        ],
        "capabilities": {"scoped-scan", "custom-poc"},
        "actions": ["先明确信任边界和凭据可用性，再考虑提权/横移。"],
    },
]


CAPABILITY_MAP = {
    "browser-observe": {
        "preferred_tools": ["playwright"],
        "fallback": "手工浏览器 + 截图 + URL/跳转/错误状态记录",
    },
    "browser-storage": {
        "preferred_tools": ["playwright"],
        "fallback": "手工记录 cookie / localStorage / sessionStorage",
    },
    "http-replay": {
        "preferred_tools": ["wsl-secops.http_request"],
        "fallback": "curl / httpie / 手工重放",
    },
    "js-resource-mining": {
        "preferred_tools": ["playwright", "wsl-secops.http_request"],
        "fallback": "保存 JS、XHR、fetch 响应并手工提取接口",
    },
    "scoped-scan": {
        "preferred_tools": ["wsl-secops.run_nmap", "wsl-secops.run_ffuf"],
        "fallback": "手工最小范围探测，不做全域轰炸",
    },
    "template-check": {
        "preferred_tools": ["wsl-secops.run_nuclei"],
        "fallback": "按 playbook 手工收敛确认",
    },
    "sql-verify": {
        "preferred_tools": ["wsl-secops.run_sqlmap"],
        "fallback": "按真假差分手工验证",
    },
    "custom-poc": {
        "preferred_tools": ["python", "shell"],
        "fallback": "编写最小 PoC，不直接上大脚本",
    },
}


ANTI_PATTERN_BRANCHES = [
    {
        "name": "generic-cve-spray",
        "shape": "anti-pattern",
        "evidence_score": 0.6,
        "impact_ceiling": 1.2,
        "noise_cost": 4.8,
        "novelty": 0.4,
        "stall_count": 2,
        "reason": "当前没有版本/入口/真实触发证据，不应先全量 CVE 轰炸。",
    },
    {
        "name": "full-site-batch-fuzz-first",
        "shape": "anti-pattern",
        "evidence_score": 0.8,
        "impact_ceiling": 1.6,
        "noise_cost": 4.5,
        "novelty": 0.5,
        "stall_count": 2,
        "reason": "当前更需要系统建模与对象边界，不应先全站批量化。",
    },
]


def phase_alias(value: str) -> str:
    normalized = value.strip().lower()
    aliases = {
        "phase-1": "scope",
        "phase-2": "recon",
        "phase-2a": "recon",
        "phase-2b": "recon",
        "phase-2c": "discover",
        "phase-3": "discover",
        "phase-4": "exploit",
        "phase-5": "report",
    }
    return aliases.get(normalized, normalized)


def dedupe_by_path(items: list[dict]) -> list[dict]:
    seen = set()
    result = []
    for item in items:
        key = item["path"]
        if key in seen:
            continue
        seen.add(key)
        result.append(item)
    return result


def normalize_signals(values: list[str]) -> list[str]:
    tokens: list[str] = []
    for raw in values:
        raw = raw.strip().lower()
        if not raw:
            continue
        tokens.append(raw)
        for part in re.split(r"[\s,|/]+", raw):
            part = part.strip()
            if part:
                tokens.append(part)

    expansions = {
        "graphql": ["api"],
        "jwt": ["auth"],
        "oauth": ["auth"],
        "saml": ["auth"],
        "cas": ["auth", "login"],
        "sso": ["auth", "login"],
        "upload": ["file"],
        "download": ["file", "export"],
        "preview": ["file"],
        "export": ["file"],
        "approve": ["workflow", "business"],
        "review": ["workflow", "business"],
    }
    for token in list(tokens):
        tokens.extend(expansions.get(token, []))
    return sorted(set(tokens))


def looks_like_ip_or_cidr(value: str) -> bool:
    return bool(re.fullmatch(r"(?:\d{1,3}\.){3}\d{1,3}(?:/\d{1,2})?", value.strip()))


def detect_target_type(target: str, signals: list[str]) -> str:
    lowered = target.strip().lower()
    path = urlparse(lowered).path if lowered.startswith(("http://", "https://")) else lowered

    if any(token in signals for token in {"miniapp", "miniprogram", "wechat", "wmpf", "wx.request", "wx.login"}):
        return "mobile"
    if lowered.endswith((".apk", ".ipa")):
        return "mobile"
    if lowered.endswith((".jar", ".war", ".java", ".go", ".php", ".py", ".zip")) or any(
        token in signals for token in {"repo", "source", "git", "decompile", "dependency"}
    ):
        return "source"
    if lowered.endswith((".elf", ".exe", ".dll", ".so")) or any(
        token in signals for token in {"binary", "pwn", "socket", "banner"}
    ):
        return "binary"
    if looks_like_ip_or_cidr(lowered):
        return "network"
    if lowered.startswith(("http://", "https://")):
        if "/api/" in path or path.endswith("/api") or any(token in signals for token in {"api", "graphql", "json"}):
            return "api"
        return "web"
    if any(token in signals for token in {"api", "graphql", "json"}):
        return "api"
    return "web"


def target_text(target: str) -> str:
    lowered = target.lower()
    parsed = urlparse(lowered) if lowered.startswith(("http://", "https://")) else None
    parts = [lowered]
    if parsed:
        parts.extend([parsed.netloc, parsed.path, parsed.query])
    return " ".join(parts)


def keyword_matches(text: str, keyword: str) -> bool:
    if re.fullmatch(r"[a-z0-9_-]+", keyword):
        return bool(re.search(rf"(?<![a-z0-9_-]){re.escape(keyword)}(?![a-z0-9_-])", text))
    return keyword in text


def infer_shapes(target: str, target_type: str, signals: list[str]) -> list[dict]:
    text = f"{target_text(target)} {' '.join(signals)}"
    shapes: list[dict] = []
    for rule in SHAPE_RULES:
        hits = [keyword for keyword in rule["keywords"] if keyword_matches(text, keyword)]
        score = float(len(hits))
        if target_type == "api" and rule["name"] == "list-detail-crud":
            score += 1.5
        if target_type == "web" and rule["name"] == "spa-shell" and any(token in signals for token in {"spa", "react", "vue", "main.js"}):
            score += 1.5
        if target_type == "network" and rule["name"] == "binary-service":
            score += 2.0
        if target_type == "source" and rule["name"] == "source-audit":
            score += 2.0
        if target_type == "mobile" and rule["name"] == "spa-shell":
            score -= 0.5
        if score <= 0:
            continue
        shapes.append(
            {
                "name": rule["name"],
                "score": round(score, 2),
                "reason": rule["reason"],
                "matched_keywords": sorted(hits),
            }
        )

    if not shapes:
        defaults = {
            "api": ("list-detail-crud", "API 目标默认先按对象面建模。"),
            "web": ("spa-shell", "未知 Web 目标默认先区分前端壳与真实后端面。"),
            "network": ("binary-service", "网络目标默认先按协议/端口/服务面建模。"),
            "source": ("source-audit", "源码/制品目标默认先按入口点和信任边界建模。"),
            "binary": ("binary-service", "二进制目标默认先按协议和可控字节面建模。"),
            "mobile": ("list-detail-crud", "移动端默认先回到客户端调用的对象/API 边界。"),
        }
        name, reason = defaults.get(target_type, ("spa-shell", "未知目标默认先拉平入口。"))
        shapes.append({"name": name, "score": 1.0, "reason": reason, "matched_keywords": []})

    shapes.sort(key=lambda item: item["score"], reverse=True)
    return shapes


def lanes_for_shapes(shapes: list[dict], signals: list[str]) -> list[dict]:
    signal_set = set(signals)
    lanes: list[dict] = []
    for shape in shapes:
        for rule in LANE_RULES:
            if rule["name"] == shape["name"]:
                lanes.append({"path": rule["path"], "read_mode": "recommended", "reason": rule["reason"]})
        for rule in SPECIAL_LANE_RULES:
            if rule["required_shape"] == shape["name"] and rule["keywords"].intersection(signal_set):
                lanes.append({"path": rule["path"], "read_mode": "conditional", "reason": rule["reason"]})
    if lanes and signal_set.intersection(RUNTIME_EVIDENCE_SIGNALS) and signal_set.intersection(STRUCTURE_OR_FLOW_SIGNALS):
        lanes.append(dict(SHADOW_ARCHITECTURE_LANE))
    return dedupe_by_path(lanes)[:2]


def base_actions_for_phase(phase: str) -> list[str]:
    actions = {
        "scope": ["先把授权边界和禁止动作写清，再考虑任何主动验证。"],
        "recon": ["先拉平入口、指纹、对象类型和系统形态，再决定主线。"],
        "discover": ["先写 observation / hypothesis / branch，再做最小安全验证。"],
        "exploit": ["先评估影响和回退，再把已确认主线做深，而不是重新全盘扫描。"],
        "report": ["先从 findings 与 branch history 自动起骨架，再补缺口。"],
    }
    return actions.get(phase, ["先建立事实，再决定下一步。"])


def reads_and_capabilities_for_signals(signals: list[str]) -> tuple[list[dict], set[str], list[str]]:
    reads: list[dict] = []
    capabilities: set[str] = set()
    actions: list[str] = []
    signal_set = set(signals)

    for rule in PLAYBOOK_RULES:
        if not rule["keys"].intersection(signal_set):
            continue
        for path, read_mode, reason in rule["reads"]:
            reads.append({"path": path, "read_mode": read_mode, "reason": reason})
        capabilities.update(rule["capabilities"])
        actions.extend(rule["actions"])

    return dedupe_by_path(reads), capabilities, list(dict.fromkeys(actions))


def clamp(value: float, lower: float = 0.0, upper: float = 5.0) -> float:
    return max(lower, min(upper, round(value, 2)))


def add_branch(
    branches: list[dict],
    name: str,
    shape: str,
    evidence: float,
    impact: float,
    noise: float,
    novelty: float,
    reason: str,
) -> None:
    if any(branch["name"] == name for branch in branches):
        return
    branches.append(
        {
            "name": name,
            "shape": shape,
            "evidence_score": clamp(evidence),
            "impact_ceiling": clamp(impact),
            "noise_cost": clamp(noise),
            "novelty": clamp(novelty),
            "stall_count": 0,
            "reason": reason,
        }
    )


def propose_branches(target_type: str, shapes: list[dict], signals: list[str]) -> list[dict]:
    branches: list[dict] = []
    signal_set = set(signals)
    shape_names = [shape["name"] for shape in shapes[:4]]

    if "login-gateway" in shape_names:
        add_branch(branches, "auth-boundary-map", "login-gateway", 3.8, 4.0, 1.0, 2.6, "先拉平 login → gateway → service 的真实边界。")
        add_branch(branches, "ticket-state-replay", "login-gateway", 3.0, 3.8, 1.4, 2.2, "票据、state、redirect、remember-me 往往比通用 payload 更先出结果。")
    if "spa-shell" in shape_names:
        add_branch(branches, "js-api-topology", "spa-shell", 3.9, 3.6, 1.1, 2.8, "先抽 JS/XHR/fetch，找真实后端对象面。")
        add_branch(branches, "shell-vs-backend-diff", "spa-shell", 3.4, 3.4, 1.0, 2.5, "先区分壳、假 200、真实后端响应。")
    if "miniapp-runtime" in shape_names:
        add_branch(branches, "runtime-attach-and-hook", "miniapp-runtime", 4.1, 3.8, 0.8, 3.0, "miniapp runtime attach first")
        add_branch(branches, "webview-backend-chain", "miniapp-runtime", 3.8, 4.0, 0.9, 2.8, "trace webview to backend chain")
        add_branch(branches, "auth-material-trace", "miniapp-runtime", 3.7, 4.2, 1.0, 2.7, "trace wx.login, token, and storage")
        add_branch(branches, "scene-shell-vs-business-page", "miniapp-runtime", 3.5, 3.8, 0.8, 2.5, "separate shell scene from real business page")
    if "list-detail-crud" in shape_names:
        add_branch(branches, "object-authz-diff", "list-detail-crud", 4.2, 4.3, 1.0, 2.9, "已有对象键或详情接口时，单对象差分通常最值钱。")
        add_branch(branches, "hidden-parameter-diff", "list-detail-crud", 3.4, 3.7, 1.2, 2.3, "列表、详情、搜索接口常有 role/tenant/owner 边界缺失。")
    if "authenticated-workflow" in shape_names:
        add_branch(branches, "identity-object-state-matrix", "authenticated-workflow", 4.1, 4.4, 1.0, 2.9, "先完成身份、对象、状态和运行时调用的最小矩阵。")
        add_branch(branches, "field-scope-diff", "authenticated-workflow", 3.4, 3.8, 1.1, 2.3, "UI 脱敏、隐藏按钮和 API 字段范围常不一致。")
    if "runtime-protocol" in shape_names:
        add_branch(branches, "runtime-action-protocol-trace", "runtime-protocol", 4.0, 4.0, 0.9, 2.8, "从一个真实动作关联请求、帧、身份和可见状态。")
        add_branch(branches, "transport-consistency", "runtime-protocol", 3.2, 4.0, 1.1, 2.4, "比较同一业务状态在 HTTP、GraphQL 和实时通道的授权一致性。")
    if "integration-flow" in shape_names:
        add_branch(branches, "job-result-ownership", "integration-flow", 3.8, 4.2, 1.0, 2.6, "先验证任务创建、状态、结果和下载是否绑定同一归属。")
        add_branch(branches, "retry-cancel-boundary", "integration-flow", 3.2, 4.1, 1.1, 2.2, "重试、取消和回调最终状态通常需要重新检查授权。")
    if "education-business" in shape_names:
        add_branch(branches, "student-record-boundary", "education-business", 4.3, 4.5, 0.9, 3.0, "教育记录、附件和导出必须按真实角色与所属关系对照。")
    if "commerce-transaction" in shape_names:
        add_branch(branches, "order-ownership-lifecycle", "commerce-transaction", 4.2, 4.4, 1.0, 2.9, "订单、退款、地址和附件应当保持同一对象归属。")
    if "saas-multitenant" in shape_names:
        add_branch(branches, "tenant-object-consistency", "saas-multitenant", 4.2, 4.5, 0.9, 2.9, "先比较 tenant/workspace 在对象、导出、任务和附件中的一致隔离。")
    if "cms-sitebuilder" in shape_names:
        add_branch(branches, "draft-preview-boundary", "cms-sitebuilder", 3.5, 4.0, 1.0, 2.4, "先验证草稿、预览、发布和媒体对象的真实可见范围。")
    if "admin-control-plane" in shape_names or "cloud-console" in shape_names:
        add_branch(branches, "role-boundary-check", "admin-control-plane", 3.7, 4.4, 1.3, 2.5, "后台首先看角色边界和危险动作授权。")
        add_branch(branches, "config-write-path", "admin-control-plane", 3.1, 4.5, 1.5, 2.1, "配置写接口和维护接口通常比普通页面更高价值。")
    if "file-flow" in shape_names:
        add_branch(branches, "upload-parse-chain", "file-flow", 3.5, 4.2, 1.6, 2.4, "先还原上传、预览、解析、存储、回显是不是同一条链。")
        add_branch(branches, "file-object-boundary", "file-flow", 3.8, 3.9, 1.1, 2.2, "下载/预览/附件常先出对象边界问题。")
    if "export-flow" in shape_names:
        add_branch(branches, "export-scope-diff", "export-flow", 3.6, 4.1, 1.2, 2.4, "导出往往放大授权缺陷和范围错误。")
        add_branch(branches, "export-job-ownership", "export-flow", 3.0, 3.8, 1.3, 2.1, "异步导出任务经常暴露归属校验问题。")
    if "approval-workflow" in shape_names:
        add_branch(branches, "state-transition-gap", "approval-workflow", 3.8, 4.2, 1.2, 2.7, "先看状态机允许了不该发生的转换。")
        add_branch(branches, "actor-boundary-gap", "approval-workflow", 3.6, 4.0, 1.2, 2.4, "审批人、提交人、查看人三者边界最容易错。")
    if "async-job" in shape_names:
        add_branch(branches, "job-ownership-check", "async-job", 3.4, 3.9, 1.1, 2.3, "任务归属和结果读取边界通常先出问题。")
        add_branch(branches, "callback-result-boundary", "async-job", 2.9, 3.8, 1.5, 2.2, "回调与结果面常被默认信任。")
    if "vpn-proxy" in shape_names:
        add_branch(branches, "gateway-downstream-diff", "vpn-proxy", 3.5, 4.0, 1.4, 2.5, "先分清网关壳和真实下游系统，避免 scope 漂移。")
        add_branch(branches, "proxy-header-trust", "vpn-proxy", 2.8, 3.9, 1.6, 2.0, "代理头、service 参数、下游票据边界值得单步验证。")
    if target_type in {"network", "binary"}:
        add_branch(branches, "service-baseline-map", "binary-service", 3.8, 3.6, 1.0, 2.3, "先把端口、协议、banner 和对象格式跑通。")
        add_branch(branches, "protocol-state-diff", "binary-service", 3.1, 4.0, 1.3, 2.4, "二进制服务常见状态机和对象边界问题。")
    if target_type == "source":
        add_branch(branches, "runtime-entrypoint-map", "source-audit", 3.7, 4.0, 0.8, 2.7, "先找实际入口点、鉴权中间件和对象流。")
        add_branch(branches, "trust-boundary-config", "source-audit", 3.2, 4.1, 0.9, 2.2, "配置、签名、序列化、权限边界值得优先建模。")
    if target_type == "mobile":
        add_branch(branches, "client-api-boundary", "mobile", 3.6, 3.8, 1.0, 2.4, "移动端先拆客户端 API、证书校验和对象边界。")

    if {"sqli", "sql", "blind", "time-based"}.intersection(signal_set):
        add_branch(branches, "truth-false-sql-diff", "weakness-sqli", 4.1, 4.2, 1.4, 2.1, "有 SQL 信号时，真假差分值得尽快建立。")
    if {"xss", "dom-xss", "script"}.intersection(signal_set):
        add_branch(branches, "confirmed-sink-path", "weakness-xss", 3.6, 3.5, 1.1, 2.3, "有 XSS 信号时，先找真实 sink 和上下文。")
    if {"rce", "ssti", "deserialization", "jndi"}.intersection(signal_set):
        add_branch(branches, "language-trigger-surface", "weakness-rce", 3.4, 4.8, 1.8, 2.0, "有 RCE 信号时，先定位语言、框架和触发面。")
    if {"ssrf", "metadata", "host-header", "cache"}.intersection(signal_set):
        add_branch(branches, "egress-behavior-diff", "weakness-ssrf", 3.3, 4.1, 1.5, 2.1, "先确认是否存在真实出站与缓存/主机头分歧。")
    if {"logic", "business", "workflow", "race"}.intersection(signal_set):
        add_branch(branches, "state-machine-check", "weakness-logic", 3.5, 4.3, 1.2, 2.4, "业务流类信号优先落在状态机和 actor 边界。")

    branches.extend(ANTI_PATTERN_BRANCHES)
    return branches


def build_branch_state(
    target: str,
    phase: str,
    candidates: list[dict],
    activate_top: int,
    min_active_score: float,
    previous: dict | None = None,
) -> dict:
    previous_by_name = {str(item.get("name", "")): item for item in (previous or {}).get("branches") or []}
    for candidate in candidates:
        prior = previous_by_name.get(str(candidate.get("name", "")), {})
        for key in ("stall_count", "consecutive_failures", "ui_failure_count", "last_outcome", "last_failure_reason", "last_updated"):
            if key in prior:
                candidate[key] = prior[key]
    state = {
        "updated_at": utc_now(),
        "target": target,
        "phase": phase,
        "branches": candidates,
        "top_branches": [],
        "deprioritized_branches": [],
        "reframe_required": False,
    }
    return rebuild(state, activate_top=activate_top, min_active_score=min_active_score)


def base_preflight_scripts(target_type: str, shapes: list[dict], phase: str) -> list[dict]:
    shape_names = {shape["name"] for shape in shapes}
    entries: list[dict] = []
    if target_type in {"web", "api"} and phase in {"recon", "discover", "exploit"}:
        entries.append(
            {
                "script": "scripts/web_target_preflight.py",
                "when": "第一次主动碰 Web/API 目标前",
                "reason": "先区分 browser-heavy、SPA、登录跳转、假 200 和 browser 依赖。",
            }
        )
    if {"authenticated-workflow", "education-business", "commerce-transaction", "saas-multitenant", "integration-flow"}.intersection(shape_names):
        entries.append(
            {
                "script": "scripts/test_prerequisites.py",
                "when": "进入已认证业务、异步或领域状态机前",
                "reason": "先确认测试身份、对象、状态和运行时证据是否齐全；缺项只标注对应缺口。",
            }
        )
    entries.append(
        {
            "script": "scripts/ban_guard.py",
            "when": "遇到 reset / 403 / captcha / 限速后",
            "reason": "先决定是降噪、被动、冷却，还是继续。",
        }
    )
    if {"miniapp-runtime", "spa-shell", "runtime-protocol", "source-audit"}.intersection(shape_names):
        entries.append(
            {
                "script": "scripts/runtime_source_correlator.py",
                "when": "已有运行时快照与前端包、源码或 HAR 可关联时",
                "reason": "让真实调用优先于静态路径候选，减少无效枚举。",
            }
        )
    return entries


def protocol_scripts(shapes: list[dict], signals: list[str]) -> list[dict]:
    shape_names = {shape["name"] for shape in shapes}
    signal_set = set(signals)
    entries: list[dict] = []
    if "login-gateway" in shape_names and {"auth", "oauth", "saml", "jwt", "sso", "cas", "login"}.intersection(signal_set):
        entries.append(
            {
                "script": "scripts/service_probe_matrix.py",
                "when": "发现 302/301 跳到 login / CAS / SSO / OAuth 网关后",
                "reason": "先拉平 service → gateway → service 参数，不要先盲点前端。",
            }
        )
        if {"cas", "sso"}.intersection(signal_set):
            entries.append(
                {
                    "script": "scripts/cas_rest_login.py",
                    "when": "确认标准 CAS REST `/cas/v1/tickets` 可达后",
                    "reason": "低噪声验证 TGT 能否取得，而不是先暴力重放整个前端登录页。",
                }
            )
            entries.append(
                {
                    "script": "scripts/cas_service_ticket.py",
                    "when": "已拿到 TGT 且准备验证单个下游 service 时",
                    "reason": "按单 service 固定最小成功链，不先横向扩散。",
                }
            )
    return entries


def behavior_scripts(target_type: str, phase: str) -> list[dict]:
    entries: list[dict] = []
    if target_type in {"web", "api", "mobile"} and phase in {"recon", "discover", "exploit"}:
        entries.append(
            {
                "script": "scripts/session_observer.py",
                "when": "第一个有价值页面/API 响应后，或切换身份/模块后",
                "reason": "先抽身份、对象键、菜单、API base 和当前页面类型。",
            }
        )
    if phase in {"recon", "discover", "exploit"}:
        entries.extend(
            [
                {
                    "script": "scripts/unknown_surface_router.py",
                    "when": "遇到陌生页面、接口、模块、文件链或新服务时",
                    "reason": "先回答“像什么、知道什么、还缺什么、最小探针是什么”。",
                },
                {
                    "script": "scripts/hypothesis_ledger.py",
                    "when": "准备从 observation 进入主动验证前",
                    "reason": "把假设、最小动作、成功条件和失败条件写下来。",
                },
                {
                    "script": "scripts/minimal_verify_gate.py",
                    "when": "准备发出第一个主动验证请求或切重型工具前",
                    "reason": "阻断多变量、批量化、高噪声和对象边界不清的动作。",
                },
                {
                    "script": "scripts/finding_gate.py",
                    "when": "准备把线索推进为漏洞前",
                    "reason": "避免把自操作、开放数据、单点 observation 误写成漏洞。",
                },
                {
                    "script": "scripts/assumption_breaker.py",
                    "when": "只有一条叙事在主导、连续两步沿同一故事推进、或怀疑自己被旧案例锚定时",
                    "reason": "主动打断锚定，迫使自己提出替代 shape 和替代 branch。",
                },
                {
                    "script": "scripts/false_closure_guard.py",
                    "when": "准备说“差不多测完了”“只剩 0day 了”或准备结束 phase 前",
                    "reason": "阻断 coverage 幻觉和过早收工。",
                },
                {
                    "script": "scripts/branch_manager.py",
                    "when": "第一个有价值 observation 后、进入新系统后、停滞两步后",
                    "reason": "保持 2~4 条有效分支，避免 tunnel vision。",
                },
            ]
        )
    if phase == "report":
        entries.append(
            {
                "script": "scripts/report_stub.py",
                "when": "进入报告阶段时",
                "reason": "从 findings 和 branch history 自动起报告骨架。",
            }
        )
        entries.append(
            {
                "script": "scripts/coverage_integrity_check.py",
                "when": "报告前",
                "reason": "确保 verified/partial/blocked 覆盖标签与基线、差分、负对照和原始证据一致。",
            }
        )
    return entries


def blocking_requirements(target_type: str, shapes: list[dict], signals: list[str]) -> list[dict]:
    signal_set = set(signals)
    shape_names = {shape["name"] for shape in shapes}
    requirements: list[dict] = []

    if target_type in {"web", "api"} or {"spa-shell", "login-gateway", "admin-control-plane", "file-flow"}.intersection(shape_names):
        requirements.append(
            {
                "requirement": "playwright-connected",
                "severity": "blocking",
                "reason": "当前更像浏览器驱动场景；没有 browser 视角很容易误判壳、登录流和动态接口。",
            }
        )

    if {"sqli", "sql", "blind", "time-based"}.intersection(signal_set):
        requirements.append(
            {
                "requirement": "truth-false-baseline",
                "severity": "blocking",
                "reason": "SQLi 没有真假/不存在三组差分时，不允许下结论。",
            }
        )

    if {"vpn-proxy", "login-gateway"}.intersection(shape_names):
        requirements.append(
            {
                "requirement": "runtime-direct-dependency-evidence",
                "severity": "evidence-required",
                "reason": "网关/代理/SSO 场景的新 host 必须来自当前跳转、运行时请求、认证参数或响应；保存来源证据后直接继续。",
            }
        )

    if {"authenticated-workflow", "education-business", "commerce-transaction", "saas-multitenant", "integration-flow"}.intersection(shape_names):
        requirements.append(
            {
                "requirement": "test-prerequisites-recorded",
                "severity": "coverage-precondition",
                "reason": "身份、对象、状态和运行时证据缺失时只影响对应业务覆盖标签，不阻断其它模块。",
            }
        )

    if "runtime-protocol" in shape_names:
        requirements.append(
            {
                "requirement": "runtime-baseline-captured",
                "severity": "coverage-precondition",
                "reason": "必须有一个真实动作、请求或帧及其结果，静态路径不能替代协议覆盖。",
            }
        )

    if "miniapp-runtime" in shape_names:
        requirements.append(
            {
                "requirement": "burp-traffic-captured-or-runtime-captured",
                "severity": "blocking",
                "reason": "miniapp evidence should come from Burp-captured request chains first; runtime attach is only a fallback supplement when network traffic cannot answer the key question.",
            }
        )
    return requirements


def capability_entries(capabilities: set[str]) -> list[dict]:
    if not capabilities:
        capabilities = {"browser-observe", "http-replay"}
    return [
        {"capability": capability, **CAPABILITY_MAP[capability]}
        for capability in sorted(capabilities)
        if capability in CAPABILITY_MAP
    ]


def branch_commands(branch_state_path: str | None) -> dict:
    state = branch_state_path or "./artifacts/<run-id>/notes/branch-state.json"
    return {
        "path": "scripts/branch_manager.py",
        "summary": f"python3 scripts/branch_manager.py summary --state {state}",
        "update": f"python3 scripts/branch_manager.py update --state {state} --name <branch-name> --stall-delta 1 --reason \"<why>\"",
    }


def stop_conditions() -> list[str]:
    return [
        "新 host 只有在当前跳转、运行时请求、认证参数或响应明确显示为直接依赖时继续；先保存来源证据。",
        "没有 observation / hypothesis / minimal-verify，就不进入主动验证。",
        "没有 baseline / 差分 / 原始证据，就不写 confirmed finding。",
        "所有 active branch 停滞或低价值时，先 reframe，不继续惯性推进。",
        "工具缺失允许降级，但不允许跳过证据记录和 branch 管理。",
    ]


def main() -> int:
    parser = argparse.ArgumentParser(description="Route clown21 reads, lanes, branches, and capabilities by system shape.")
    parser.add_argument("--target", required=True, help="Target URL, host, file, or scope label.")
    parser.add_argument("--phase", default="discover", help="scope | recon | discover | exploit | report")
    parser.add_argument("--signal", action="append", default=[], help="Repeatable observed signal keyword or phrase.")
    parser.add_argument("--plan-output", default="", help="Optional playbook-plan.json path to write the routing snapshot.")
    parser.add_argument("--branch-state", default="", help="Optional branch-state.json path to write proposed branches.")
    parser.add_argument("--activate-top", type=int, default=2, help="How many branches remain active.")
    parser.add_argument("--min-active-score", type=float, default=2.8, help="Below this, reframe_required becomes more likely.")
    args = parser.parse_args()

    phase = phase_alias(args.phase)
    signals = normalize_signals(args.signal)
    target_type = detect_target_type(args.target, signals)
    shapes = infer_shapes(args.target, target_type, signals)
    lanes = lanes_for_shapes(shapes, signals)
    playbook_reads, capabilities, signal_actions = reads_and_capabilities_for_signals(signals)
    reads = dedupe_by_path(list(PHASE_READS.get(phase, [])) + lanes + playbook_reads)

    if target_type == "api":
        capabilities.add("http-replay")
    if any(shape["name"] == "spa-shell" for shape in shapes):
        capabilities.update({"browser-observe", "js-resource-mining"})
    if any(shape["name"] in {"login-gateway", "admin-control-plane", "file-flow"} for shape in shapes):
        capabilities.add("browser-observe")
    if any(shape["name"] in {"binary-service", "vpn-proxy"} for shape in shapes):
        capabilities.add("scoped-scan")

    candidates = propose_branches(target_type, shapes, signals)
    branch_state_path = args.branch_state.strip() or ""
    previous_branch_state = load_state(Path(branch_state_path).expanduser().resolve()) if branch_state_path else {}
    branch_state = build_branch_state(
        target=args.target,
        phase=phase,
        candidates=candidates,
        activate_top=args.activate_top,
        min_active_score=args.min_active_score,
        previous=previous_branch_state,
    )

    if branch_state_path:
        save_state(Path(branch_state_path).expanduser().resolve(), branch_state)

    result = {
        "target": args.target,
        "phase": phase,
        "target_type": target_type,
        "signals": signals,
        "surface_shape": shapes[0]["name"] if shapes else "unknown",
        "surface_shapes": shapes,
        "lane_reads": lanes,
        "recommended_reads": reads,
        "preflight_scripts": base_preflight_scripts(target_type, shapes, phase),
        "protocol_scripts": protocol_scripts(shapes, signals),
        "behavior_scripts": behavior_scripts(target_type, phase),
        "blocking_requirements": blocking_requirements(target_type, shapes, signals),
        "preferred_capabilities": capability_entries(capabilities),
        "recommended_actions": base_actions_for_phase(phase) + signal_actions,
        "branch_candidates": branch_state["branches"],
        "top_branches": branch_state["top_branches"],
        "deprioritized_branches": branch_state["deprioritized_branches"],
        "reframe_required": branch_state["reframe_required"],
        "branch_state_path": branch_state_path,
        "branch_script": branch_commands(branch_state_path or None),
        "mcp_policy_reference": "references/tool-selection.md",
        "output_contract_reference": "references/output-contract.md",
        "stop_conditions": stop_conditions(),
    }

    if args.plan_output.strip():
        plan_path = Path(args.plan_output).expanduser().resolve()
        plan_path.parent.mkdir(parents=True, exist_ok=True)
        plan_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
