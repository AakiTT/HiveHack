#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urljoin, urlparse


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_json(path: str) -> dict:
    if not path:
        return {}
    return json.loads(Path(path).expanduser().resolve().read_text(encoding="utf-8"))


def load_text(path: str) -> str:
    if not path:
        return ""
    return Path(path).expanduser().resolve().read_text(encoding="utf-8")


def extract_body(payload: dict, args) -> str:
    return payload.get("body_text") or payload.get("body") or payload.get("html") or payload.get("response", {}).get("body_text") or load_text(args.body_file)


def extract_headers(payload: dict) -> dict:
    return payload.get("headers") or payload.get("response", {}).get("headers") or {}


def contains_any(text: str, needles: list[str]) -> bool:
    lowered = text.lower()
    return any(needle.lower() in lowered for needle in needles)


def looks_like_miniapp_runtime(body_text: str, surface_hint: str, url: str) -> bool:
    lowered = (body_text or "").lower()
    return surface_hint == "miniapp-runtime" or any(
        token in lowered for token in ("__wxconfig", "wx.request", "wx.login", "appservice", "webview", "miniprogram")
    ) or "servicewechat.com" in (url or "").lower()


def id_like_keys(url: str, body_text: str) -> list[str]:
    keys = [key for key, _ in parse_qsl(urlparse(url).query, keep_blank_values=True)] if url else []
    keys.extend(re.findall(r"\b([A-Za-z_][A-Za-z0-9_]{0,40}(?:Id|ID|No|Code|Uuid|UUID|Uid))\b", body_text))
    return sorted({item for item in keys if item})


def classify(url: str, method: str, status: int, content_type: str, location: str, body_text: str, surface_hint: str) -> str:
    path = urlparse(url).path.lower() if url else ""
    lowered_content_type = content_type.lower()
    if looks_like_miniapp_runtime(body_text, surface_hint, url):
        return "miniapp-runtime"
    if surface_hint in {"runtime-protocol", "websocket", "sse", "graphql-subscription"} or "text/event-stream" in lowered_content_type:
        return "runtime-protocol"
    if surface_hint == "integration-flow" or contains_any(body_text, ["webhook", "callback url", "callbackurl", "event bus", "第三方集成", "回调地址"]):
        return "integration-flow"
    if location and contains_any(location, ["cas/login", "/cas/", "oauth", "saml", "sso"]):
        return "login-gateway"
    if contains_any(body_text, ["password", "signin", "login", "execution", "loginlt"]) and "html" in content_type.lower():
        return "login-page"
    if 'type="file"' in body_text.lower() or contains_any(body_text, ["上传", "upload"]):
        return "file-flow"
    if contains_any(body_text, ["导出", "download", "export"]):
        return "export-flow"
    if contains_any(body_text, ["用户管理", "角色管理", "组织管理", "系统管理", "权限配置", "管理员", "系统设置"]) or "admin" in path:
        return "admin-panel"
    if contains_any(body_text, ["task", "job", "queue", "worker", "progress", "任务", "进度", "导入任务", "导出任务"]):
        return "async-job"
    if "/graphql" in path or surface_hint == "graphql":
        return "runtime-protocol"
    if "/api/" in path or "json" in lowered_content_type or surface_hint == "api":
        if method.upper() in {"POST", "PUT", "PATCH", "DELETE"}:
            return "api-state-change"
        if any(key.lower().endswith(("id", "no", "uuid", "uid", "code")) for key in id_like_keys(url, body_text)):
            return "api-detail"
        if contains_any(path, ["/list", "/search", "/page"]) or contains_any(body_text, ["list", "rows", "total", "pageSize", "分页"]):
            return "api-list"
        return "api-endpoint"
    if body_text.lower().count("<tr") >= 3 or contains_any(body_text, ["列表", "搜索", "筛选"]):
        return "list-page"
    if any(key.lower().endswith(("id", "no", "uuid", "uid", "code")) for key in id_like_keys(url, body_text)):
        return "detail-page"
    return "unknown-surface"


def known_facts(classification: str, url: str, status: int, content_type: str, location: str, body_text: str) -> list[str]:
    facts = [f"状态码 {status}", f"内容类型 {content_type or 'unknown'}", f"分类 {classification}"]
    if location:
        facts.append(f"跳转到 {location}")
    if contains_any(body_text, ["captcha", "验证码"]):
        facts.append("页面/响应里出现验证码信号")
    keys = id_like_keys(url, body_text)
    if keys:
        facts.append(f"存在对象样参数：{', '.join(keys[:6])}")
    return facts


def unknown_questions(classification: str) -> list[str]:
    mapping = {
        "login-gateway": [
            "gateway host 是否已经在授权范围内？",
            "service 参数是否就是后续真正的业务落点？",
            "验证码是前端流强制，还是后端流也强制？",
            "是否存在 CAS REST / 票据交换这类低噪声分支？",
        ],
        "login-page": [
            "当前登录页背后是真正认证后端，还是只是前端壳？",
            "隐藏参数、state、execution、loginLT 这类一次性值在哪里？",
            "当前身份边界和角色边界是否已知？",
        ],
        "api-detail": [
            "当前对象参数是如何从正常业务流产生的？",
            "是否存在 owner / tenant / dept 之类的授权边界字段？",
            "单对象差分是否可能触达他人数据？",
        ],
        "api-list": [
            "列表里的对象主键是什么？",
            "详情、导出、批量操作是否复用同一对象边界？",
            "筛选条件是否能越权扩大结果集？",
        ],
        "api-state-change": [
            "当前写操作是否作用于自己对象，还是可跨对象？",
            "是否存在前端假校验，后端未做真正授权？",
            "是否存在审批/状态机中间态可被单步重放？",
        ],
        "file-flow": [
            "上传/下载/预览/解析链里真正的边界在哪一环？",
            "文件对象主键、存储路径、回显 URL 是否已知？",
            "当前链路是对象授权问题，还是文件解析问题？",
        ],
        "export-flow": [
            "导出范围由当前用户/组织/筛选条件中的哪一项决定？",
            "是否存在异步任务或下载令牌？",
            "是否可以先做一个最小导出对照而不是直接批量拉全量数据？",
        ],
        "admin-panel": [
            "当前是普通管理员、组织管理员还是超级管理员？",
            "角色/组织/租户边界有没有明显的切换点？",
            "哪些模块最像高价值控制面（用户、角色、导出、配置）？",
        ],
        "async-job": [
            "任务创建和任务结果读取是否使用同一对象边界？",
            "是否存在异步回调、导出链接或状态查询对象？",
            "是否应该先固定一个任务 ID 的最小成功链？",
        ],
        "integration-flow": [
            "触发请求、持久化对象、worker/callback 和最终结果之间的身份是如何传递的？",
            "重试、撤销、超时和重复投递分别由谁授权，结果归属给谁？",
            "能否先用一个自有的最小任务证明完整链路，而不是枚举下游服务？",
        ],
        "runtime-protocol": [
            "哪个真实用户动作会发出 REST、GraphQL、WebSocket 或 SSE 消息？",
            "握手、订阅、重连和事件载荷是否沿用同一身份、租户和对象边界？",
            "是否已保存正常帧和单变量负对照，还是只看到了静态客户端代码？",
        ],
        "detail-page": [
            "详情对象是从哪个列表或入口跳过来的？",
            "对象主键是否可控？",
            "当前详情页是否还有编辑/删除/导出等写操作？",
        ],
    }
    return mapping.get(
        classification,
        [
            "这到底像哪一类常见业务对象？",
            "当前看到的是静态壳、前端路由、还是有真实后端数据？",
            "最小且安全的一步观察动作是什么？",
        ],
    )


def smallest_probe(classification: str, manifest: str, gateway_host: str, service_hint: str) -> dict:
    if classification == "miniapp-runtime":
        return {
            "action": "burp-history-baseline-sequence",
            "why": "先拿到 Burp 中的小程序真实请求链，再决定后续测 auth、object 还是 business flow。",
            "recommended_script": "burp-mcp-miniapp-sequence",
            "command_hint": "confirm target traffic in Burp history -> identify baseline request -> build API inventory -> extract auth surface -> choose one object/state variable plus negative control",
        }
    if classification == "login-gateway":
        return {
            "action": "single-redirect-map",
            "why": "先拉平 service -> gateway -> service 参数链，不直接继续打。",
            "recommended_script": "scripts/service_probe_matrix.py",
            "command_hint": f'python3 scripts/service_probe_matrix.py --url "<service-url>"{" --manifest " + manifest if manifest else ""}',
        }
    if classification == "runtime-protocol":
        return {
            "action": "one-user-action-protocol-trace",
            "why": "先把一个正常用户动作与真实请求、帧和状态变化关联，再验证单一身份、对象或订阅变量。",
            "recommended_script": "browser-runtime-trace",
            "command_hint": "capture one normal action -> preserve request/frame evidence -> choose one variable plus a negative control",
        }
    if classification in {"async-job", "integration-flow"}:
        return {
            "action": "one-owned-lifecycle-trace",
            "why": "先证明创建、状态、结果、重试或回调的最小闭环及其归属，再验证一个授权或状态变量。",
            "recommended_script": "scripts/session_observer.py",
            "command_hint": 'python3 scripts/session_observer.py --input-json "<normal-lifecycle.json>" --phase observe',
        }
    if classification in {"api-detail", "detail-page"}:
        return {
            "action": "single-object-diff",
            "why": "先只替换一次对象键，看是否触达他人对象。",
            "recommended_script": "scripts/minimal_verify_gate.py",
            "command_hint": 'python3 scripts/minimal_verify_gate.py --category bola --probe-kind single-object-diff --variable-count 1 --batch-size 1 --object-reference yes',
        }
    if classification == "api-list":
        return {
            "action": "normal-list-to-detail-trace",
            "why": "先从正常列表点击一次详情，确认对象主键和真实详情接口。",
            "recommended_script": "scripts/session_observer.py",
            "command_hint": 'python3 scripts/session_observer.py --url "<detail-url>" --input-json "<response.json>"',
        }
    if classification in {"file-flow", "export-flow"}:
        return {
            "action": "single-benign-flow",
            "why": "先证明上传/导出链的最小闭环，再决定是否深挖解析或授权。",
            "recommended_script": "scripts/minimal_verify_gate.py",
            "command_hint": 'python3 scripts/minimal_verify_gate.py --probe-kind single-request --variable-count 1 --batch-size 1 --action-noise low',
        }
    if classification == "admin-panel":
        return {
            "action": "identity-boundary-observe",
            "why": "先看当前用户、角色、组织和高价值菜单，不先乱点所有管理动作。",
            "recommended_script": "scripts/session_observer.py",
            "command_hint": 'python3 scripts/session_observer.py --input-json "<page.json>" --phase observe',
        }
    return {
        "action": "single-safe-observe",
        "why": "当前还不够懂，先做一次低噪声观察或单变量差分。",
        "recommended_script": "scripts/session_observer.py",
        "command_hint": 'python3 scripts/session_observer.py --input-json "<page.json>"',
    }


def build_recommended_scripts(classification: str, gateway_host: str, manifest: str) -> list[str]:
    scripts = ["scripts/session_observer.py", "scripts/hypothesis_ledger.py", "scripts/minimal_verify_gate.py"]
    if classification == "miniapp-runtime":
        scripts.insert(0, "burp-mcp-miniapp-sequence")
    if classification == "login-gateway":
        scripts.insert(0, "scripts/service_probe_matrix.py")
    return scripts


def recommended_lanes(classification: str) -> list[str]:
    mapping = {
        "runtime-protocol": ["references/lanes/runtime-protocol-assurance.md", "references/lanes/api-auth-assurance.md"],
        "integration-flow": ["references/lanes/async-integration-assurance.md"],
        "async-job": ["references/lanes/async-integration-assurance.md", "references/lanes/generic-business-logic.md"],
        "api-state-change": ["references/lanes/authenticated-workflow-assurance.md", "references/lanes/api-auth-assurance.md"],
    }
    return mapping.get(classification, [])


def append_unknowns(path: Path, target: str, phase: str, source: str, classification: str, questions: list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    next_index = 1
    if path.exists():
        next_index = sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip()) + 1
    with path.open("a", encoding="utf-8") as handle:
        for question in questions:
            handle.write(
                json.dumps(
                    {
                        "id": f"unk-{next_index:04d}",
                        "created_at": utc_now(),
                        "target": target,
                        "phase": phase,
                        "object": source,
                        "classification": classification,
                        "unknown": question,
                    },
                    ensure_ascii=False,
                )
                + "\n"
            )
            next_index += 1


def main() -> int:
    parser = argparse.ArgumentParser(description="Classify an unfamiliar surface and force a human-like next step.")
    parser.add_argument("--target", default="")
    parser.add_argument("--url", default="")
    parser.add_argument("--method", default="GET")
    parser.add_argument("--status", type=int, default=0)
    parser.add_argument("--content-type", default="")
    parser.add_argument("--location", default="")
    parser.add_argument("--surface-hint", default="unknown")
    parser.add_argument("--phase", default="observe")
    parser.add_argument("--manifest", default="")
    parser.add_argument("--input-json", default="")
    parser.add_argument("--body-file", default="")
    parser.add_argument("--output", default="")
    parser.add_argument("--unknowns-output", default="")
    args = parser.parse_args()

    payload = load_json(args.input_json)
    body_text = extract_body(payload, args)
    headers = extract_headers(payload)
    url = args.url or payload.get("url") or payload.get("final_url") or payload.get("response", {}).get("final_url") or args.target
    target = args.target or payload.get("target") or url
    status = args.status or payload.get("status") or payload.get("response", {}).get("status") or 0
    content_type = args.content_type or headers.get("Content-Type", headers.get("content-type", ""))
    raw_location = args.location or headers.get("Location", headers.get("location", "")) or payload.get("location", "")
    location = urljoin(url, raw_location) if raw_location else ""
    classification = classify(url, args.method, status, content_type, location, body_text, args.surface_hint)
    gateway_host = ""
    if location:
        location_host = urlparse(location).hostname or ""
        url_host = urlparse(url).hostname or ""
        gateway_host = location_host if location_host and location_host != url_host else ""

    questions = unknown_questions(classification)
    result = {
        "target": target,
        "url": url,
        "method": args.method.upper(),
        "status": status,
        "content_type": content_type,
        "classification": classification,
        "what_it_looks_like": classification,
        "what_is_known": known_facts(classification, url, status, content_type, location, body_text),
        "what_is_unknown": questions,
        "new_host_candidate": gateway_host,
        "smallest_safe_probe": smallest_probe(classification, args.manifest, gateway_host, ""),
        "recommended_scripts": build_recommended_scripts(classification, gateway_host, args.manifest),
        "recommended_lanes": recommended_lanes(classification),
        "stop_conditions": [
            "新 host 仅在当前页面跳转、运行时 XHR/WS、认证参数或响应明确返回的直接依赖时继续；先保存来源证据。",
            "没有正常业务流和对象边界时，不进入批量验证。",
            "遇到 403/reset/captcha/限速时，先回 ban_guard.py。",
        ],
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(result, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.unknowns_output:
        append_unknowns(Path(args.unknowns_output).expanduser().resolve(), target=target, phase=args.phase, source=url, classification=classification, questions=questions)

    print(json.dumps(result, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
