#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import parse_qsl, urlparse


FRAMEWORK_PATTERNS = {
    "nextjs": ["__next", "_next/", "next/router"],
    "nuxt": ["__nuxt", "_nuxt/", "nuxt"],
    "react": ["react", "reactdom", 'id="root"', "data-reactroot"],
    "vue": ["vue", 'id="app"', "__vue__", "element-plus", "ant-design-vue"],
    "angular": ["ng-version", "angular"],
    "wmpf-miniapp": ["__wxconfig", "wx.request", "wx.login", "appservice", "webviewid", "miniprogram"],
}

MENU_HINTS = {
    "个人信息",
    "成绩",
    "成绩查询",
    "module",
    "选课",
    "学生",
    "教师",
    "用户管理",
    "角色管理",
    "组织管理",
    "租户",
    "日志",
    "配置",
    "通知",
    "审批",
    "导出",
    "文件",
    "系统管理",
    "dashboard",
    "profile",
    "settings",
    "admin",
}

IDENTITY_KEYS = {
    "username",
    "userName",
    "loginName",
    "nickname",
    "displayName",
    "realName",
    "name",
    "studentId",
    "studentNo",
    "teacherId",
    "employeeId",
    "role",
    "roleName",
    "tenantId",
    "deptId",
    "email",
    "phone",
}

OBJECT_KEY_PATTERNS = [
    re.compile(r"\b([A-Za-z_][A-Za-z0-9_]{0,40}(?:Id|ID|No|Code|Uuid|UUID|Uid))\b"),
    re.compile(r"\b(userid|studentid|studentno|teacherid|tenantid|deptid|fileid|orderid|taskid|roleid|classid|courseid|noticeid)\b", re.I),
]


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def load_text(path: str) -> str:
    if not path:
        return ""
    return Path(path).expanduser().resolve().read_text(encoding="utf-8")


def load_json(path: str) -> dict:
    if not path:
        return {}
    return json.loads(Path(path).expanduser().resolve().read_text(encoding="utf-8"))


def strip_tags(text: str) -> str:
    cleaned = re.sub(r"<script[\s\S]*?</script>", " ", text, flags=re.I)
    cleaned = re.sub(r"<style[\s\S]*?</style>", " ", cleaned, flags=re.I)
    cleaned = re.sub(r"<[^>]+>", " ", cleaned)
    cleaned = re.sub(r"\s+", " ", cleaned)
    return cleaned.strip()


def collect_html_texts(html: str) -> list[str]:
    texts = re.findall(r">(.*?)<", html, flags=re.S)
    results = []
    for raw in texts:
        value = re.sub(r"\s+", " ", raw).strip()
        if 1 < len(value) <= 32:
            results.append(value)
    return results


def dedupe(items: list[str]) -> list[str]:
    seen = set()
    result = []
    for item in items:
        if item in seen:
            continue
        seen.add(item)
        result.append(item)
    return result


def extract_title(html: str) -> str:
    match = re.search(r"<title[^>]*>(.*?)</title>", html, flags=re.I | re.S)
    return re.sub(r"\s+", " ", match.group(1)).strip() if match else ""


def detect_framework(html: str) -> str:
    lowered = html.lower()
    for name, tokens in FRAMEWORK_PATTERNS.items():
        if any(token.lower() in lowered for token in tokens):
            return name
    return ""


def extract_api_candidates(text: str) -> list[str]:
    results = []
    patterns = [
        re.compile(r"https?://[A-Za-z0-9._:-]+/api(?:/[A-Za-z0-9._/?=&%-]*)?", re.I),
        re.compile(r"['\"](/api(?:/[A-Za-z0-9._/?=&%-]*)?)['\"]", re.I),
        re.compile(r"(?:baseURL|baseUrl|apiBase|apiHost)\s*[:=]\s*['\"]([^'\"]+)['\"]", re.I),
        re.compile(r"wx\.request\s*\(\s*\{[\s\S]{0,240}?url\s*:\s*['\"]([^'\"]+)['\"]", re.I),
    ]
    for pattern in patterns:
        for match in pattern.findall(text):
            if isinstance(match, tuple):
                match = match[0]
            candidate = match.strip()
            if candidate:
                results.append(candidate)
    return dedupe(results)[:8]


def flatten_pairs(value, prefix: str = "") -> list[tuple[str, str]]:
    rows: list[tuple[str, str]] = []
    if isinstance(value, dict):
        for key, item in value.items():
            rows.extend(flatten_pairs(item, key if not prefix else f"{prefix}.{key}"))
    elif isinstance(value, list):
        for item in value[:5]:
            rows.extend(flatten_pairs(item, prefix))
    else:
        rows.append((prefix, str(value)))
    return rows


def extract_runtime_signals(text: str, url: str) -> dict:
    lowered = (text or "").lower()
    routes = sorted(set(re.findall(r"""(?:route|path)\s*[:=]\s*["']([^"'?#]{1,120})["']""", text or "", flags=re.I)))[:12]
    scenes = sorted(set(re.findall(r"scene(?:=|id[:=])(\d{3,6})", text or "", flags=re.I)))[:8]
    origins = sorted(set(re.findall(r"https?://[A-Za-z0-9._:-]+", text or "", flags=re.I)))[:12]
    return {
        "miniapp_runtime": any(token in lowered for token in ("__wxconfig", "wx.request", "wx.login", "appservice", "webview", "miniprogram"))
        or "servicewechat.com" in (url or "").lower(),
        "scene_values": scenes,
        "route_candidates": routes,
        "origin_candidates": origins,
    }


def extract_json_like(text: str):
    text = (text or "").strip()
    if not text:
        return None
    if text.startswith("{") or text.startswith("["):
        try:
            return json.loads(text)
        except json.JSONDecodeError:
            return None
    return None


def extract_identity(body_text: str, direct_identity: str, direct_role: str) -> dict:
    identity = {
        "logged_in": False,
        "username": "",
        "display_name": "",
        "role_guess": direct_role or "",
        "attributes": {},
    }
    payload = extract_json_like(body_text)
    pairs = flatten_pairs(payload) if payload is not None else []

    for key, value in pairs:
        leaf = key.split(".")[-1]
        if leaf not in IDENTITY_KEYS:
            continue
        identity["attributes"][leaf] = value
        if leaf in {"username", "userName", "loginName", "studentNo", "studentId", "employeeId"} and not identity["username"]:
            identity["username"] = value
        if leaf in {"displayName", "realName", "name", "nickname"} and not identity["display_name"]:
            identity["display_name"] = value
        if leaf in {"role", "roleName"} and not identity["role_guess"]:
            identity["role_guess"] = value

    if not identity["attributes"]:
        for key in sorted(IDENTITY_KEYS):
            pattern = re.compile(rf'["\']?{re.escape(key)}["\']?\s*[:=]\s*["\']([^"\']+)["\']')
            match = pattern.search(body_text)
            if not match:
                continue
            value = match.group(1).strip()
            identity["attributes"][key] = value
            if key in {"username", "userName", "loginName", "studentNo", "studentId", "employeeId"} and not identity["username"]:
                identity["username"] = value
            if key in {"displayName", "realName", "name", "nickname"} and not identity["display_name"]:
                identity["display_name"] = value
            if key in {"role", "roleName"} and not identity["role_guess"]:
                identity["role_guess"] = value

    if direct_identity:
        identity["username"] = direct_identity
    identity["logged_in"] = bool(identity["username"] or identity["display_name"] or identity["role_guess"])
    return identity


def extract_object_signals(url: str, text: str) -> dict:
    keys = []
    parsed = urlparse(url) if url else None
    if parsed:
        keys.extend(key for key, _ in parse_qsl(parsed.query, keep_blank_values=True))
    for pattern in OBJECT_KEY_PATTERNS:
        keys.extend(pattern.findall(text))
    normalized = sorted({str(item) for item in keys if str(item).strip()})
    return {
        "candidate_keys": normalized[:16],
        "has_object_reference": any(key.lower().endswith(("id", "no", "uuid", "uid", "code")) for key in normalized),
    }


def extract_menu_keywords(html: str) -> list[str]:
    texts = collect_html_texts(html)
    results = []
    for value in texts:
        lowered = value.lower()
        if value in MENU_HINTS or lowered in MENU_HINTS:
            results.append(value)
            continue
        if any(token in value for token in ["管理", "信息", "配置", "导出", "审批", "设置"]):
            results.append(value)
            continue
        if 2 <= len(value) <= 12 and re.search(r"[\u4e00-\u9fff]", value):
            results.append(value)
    return dedupe(results)[:12]


def classify_page(url: str, body_text: str, html: str, menu_keywords: list[str], object_signals: dict, runtime_signals: dict, surface_hint: str) -> str:
    lowered = body_text.lower()
    path = urlparse(url).path.lower() if url else ""
    if surface_hint == "miniapp-runtime" or runtime_signals.get("miniapp_runtime"):
        return "miniapp-runtime"
    if any(token in lowered for token in ["password", "signin", "login", "cas/login", "execution", "loginlt"]):
        return "login-page"
    if "<input" in html.lower() and 'type="file"' in html.lower():
        return "file-flow"
    if any(token in lowered for token in ["导出", "download", "export"]):
        return "export-flow"
    if any(token in lowered for token in ["用户管理", "角色管理", "系统管理", "权限配置"]) or any("管理" in item for item in menu_keywords):
        return "admin-panel"
    if any(token in lowered for token in ["progress", "queue", "任务", "作业"]) or "job" in path or "task" in path:
        return "async-job"
    if "/api/" in path:
        if object_signals["has_object_reference"]:
            return "api-detail"
        return "api-endpoint"
    if html.lower().count("<tr") >= 3 or any(token in lowered for token in ["列表", "搜索", "筛选", "pagination", "pageSize"]):
        return "list-page"
    if object_signals["has_object_reference"]:
        return "detail-page"
    return "unknown-surface"


def auth_signals(body_text: str, url: str) -> dict:
    lowered = body_text.lower()
    return {
        "login_related": any(token in lowered for token in ["password", "signin", "login", "cas/login", "loginlt", "execution"]),
        "sso_related": any(token in lowered for token in ["cas/login", "/cas/", "oauth", "saml", "sso", "loginlt", "execution"]),
        "captcha_related": "captcha" in lowered or "验证码" in body_text,
        "url_has_api": "/api/" in urlparse(url).path.lower() if url else False,
    }


def next_steps(page_archetype: str, profile: dict) -> list[str]:
    if page_archetype == "miniapp-runtime":
        return [
            "先确认目标小程序流量是否已真实进入 Burp 历史，并且 MCP 可以读取与重放至少一条 baseline 请求。",
            "优先追登录态、storage、页面路由、scene 与真实业务 API 的对应关系，并从 Burp 历史提取 auth material 与对象参数。",
            "请求、跳转、响应、JS 里发现的新 exact origin 默认并入当前 run，然后只刷新该 origin 的下一次 gate。",
        ]
    if page_archetype in {"login-page", "admin-panel", "list-page", "detail-page"}:
        return [
            "先把 observations 落到 notes/observations.jsonl。",
            "基于对象键、角色和菜单信号写 1~3 个假设，再挑 1 个最小验证。",
            "陌生模块先过 unknown_surface_router.py，不要直接批量枚举。",
        ]
    if page_archetype == "api-detail":
        return [
            "先确认对象参数是如何从正常业务流产生的。",
            "只做一次单对象差分；验证前先过 minimal_verify_gate.py。",
        ]
    if page_archetype == "file-flow":
        return [
            "先确认上传/下载/预览中的哪一环是核心边界。",
            "只做一个无害文件或一个最小下载对照，不要一上来堆 payload。",
        ]
    return [
        "先补正常业务流和页面结构观察，再形成假设。",
        "如果当前对象陌生，先跑 unknown_surface_router.py 建模。",
    ]


def next_observation_id(path: Path | None) -> int:
    if not path or not path.exists():
        return 1
    return sum(1 for line in path.read_text(encoding="utf-8").splitlines() if line.strip()) + 1


def append_observations(path: Path, target: str, phase: str, observations: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    index = next_observation_id(path)
    with path.open("a", encoding="utf-8") as handle:
        for row in observations:
            row["id"] = f"obs-{index:04d}"
            row["created_at"] = utc_now()
            row["target"] = target
            row["phase"] = phase
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
            index += 1


def build_observation_rows(url: str, request_meta: dict, profile: dict) -> list[dict]:
    rows = [
        {
            "type": "surface",
            "signal": f"{request_meta.get('status', 0)} {url}",
            "confidence": "high" if request_meta.get("status", 0) else "medium",
            "evidence": {"url": url, "status": request_meta.get("status", 0), "content_type": request_meta.get("content_type", "")},
        }
    ]
    if profile.get("page_archetype"):
        rows.append(
            {
                "type": "page-archetype",
                "signal": f"页面更像 {profile['page_archetype']}",
                "confidence": "medium",
                "evidence": {"page_archetype": profile["page_archetype"], "framework": profile["ui_signals"].get("framework", "")},
            }
        )
    identity = profile.get("current_identity", {})
    if identity.get("logged_in"):
        rows.append(
            {
                "type": "identity",
                "signal": f"当前身份疑似 {identity.get('username') or identity.get('display_name') or 'unknown-user'}",
                "confidence": "medium",
                "evidence": {"role_guess": identity.get("role_guess", ""), "attributes": identity.get("attributes", {})},
            }
        )
    if profile["ui_signals"].get("api_base_candidates"):
        rows.append(
            {
                "type": "api-base",
                "signal": "发现潜在 API base 候选",
                "confidence": "medium",
                "evidence": {"api_base_candidates": profile["ui_signals"]["api_base_candidates"]},
            }
        )
    if profile["object_signals"].get("candidate_keys"):
        rows.append(
            {
                "type": "object-keys",
                "signal": "发现潜在对象引用键",
                "confidence": "medium",
                "evidence": {"candidate_keys": profile["object_signals"]["candidate_keys"]},
            }
        )
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Observe a current page/API surface and write a reusable session profile.")
    parser.add_argument("--target", default="", help="Target URL or host")
    parser.add_argument("--url", default="", help="Observed page/API URL")
    parser.add_argument("--input-json", default="", help="Optional JSON input with body_text/headers/final_url")
    parser.add_argument("--html-file", default="", help="HTML file path")
    parser.add_argument("--body-file", default="", help="Body text file path")
    parser.add_argument("--title", default="", help="Optional page title override")
    parser.add_argument("--phase", default="observe", help="Current phase label")
    parser.add_argument("--surface-hint", default="unknown", help="Optional surface hint")
    parser.add_argument("--identity", default="", help="Optional direct identity hint")
    parser.add_argument("--role", default="", help="Optional direct role hint")
    parser.add_argument("--output", default="", help="Optional session-profile.json output path")
    parser.add_argument("--observations-output", default="", help="Optional observations.jsonl output path")
    args = parser.parse_args()

    payload = load_json(args.input_json)
    body_text = payload.get("body_text") or payload.get("body") or payload.get("html") or load_text(args.body_file) or load_text(args.html_file)
    headers = payload.get("headers") or payload.get("response", {}).get("headers") or {}
    final_url = payload.get("final_url") or payload.get("url") or payload.get("response", {}).get("final_url") or args.url or args.target
    target = args.target or payload.get("target") or final_url
    status = payload.get("status") or payload.get("response", {}).get("status") or 0
    content_type = headers.get("Content-Type", headers.get("content-type", ""))
    html = body_text if "<html" in body_text.lower() or "<body" in body_text.lower() else ""

    title = args.title or extract_title(html)
    framework = detect_framework(html or body_text)
    menu_keywords = extract_menu_keywords(html)
    api_candidates = extract_api_candidates(body_text)
    object_signals = extract_object_signals(final_url, body_text)
    identity = extract_identity(body_text, args.identity, args.role)
    runtime_signals = extract_runtime_signals(body_text, final_url)
    auth = auth_signals(body_text, final_url)
    page_archetype = classify_page(final_url, body_text, html, menu_keywords, object_signals, runtime_signals, args.surface_hint)

    profile = {
        "target": target,
        "observed_at": utc_now(),
        "phase": args.phase,
        "surface_hint": args.surface_hint,
        "url": final_url,
        "request": {
            "status": status,
            "content_type": content_type,
        },
        "page_title": title,
        "page_archetype": page_archetype,
        "current_identity": identity,
        "ui_signals": {
            "framework": framework,
            "menu_keywords": menu_keywords,
            "api_base_candidates": api_candidates,
        },
        "runtime_signals": runtime_signals,
        "object_signals": object_signals,
        "auth_signals": auth,
        "recommended_next_steps": next_steps(page_archetype, {}),
    }

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(profile, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.observations_output:
        obs_path = Path(args.observations_output).expanduser().resolve()
        append_observations(obs_path, target=target, phase=args.phase, observations=build_observation_rows(final_url, profile["request"], profile))

    print(json.dumps(profile, indent=2, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
