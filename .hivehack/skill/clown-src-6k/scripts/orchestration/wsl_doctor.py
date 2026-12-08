#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from dataclasses import asdict, dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional


SKILL_ROOT = Path(__file__).resolve().parents[1]
HOME = Path.home()
WSL_SKILL_PATH = HOME / ".claude" / "skills" / "clown21"
VENV_PYTHON = HOME / ".claude" / "venvs" / "wsl-secops" / "bin" / "python"
PLAYWRIGHT_CACHE = HOME / ".cache" / "ms-playwright"
NUCLEI_TEMPLATES = HOME / "nuclei-templates"
ARTIFACT_ROOT = HOME / "clown21-artifacts" / "tool-runs"
REQUIRED_BINARIES = ["claude", "python3", "node", "npm", "curl", "nmap", "ffuf", "nuclei", "sqlmap"]
PASS = "pass"
WARN = "warn"
FAIL = "fail"


@dataclass
class CheckResult:
    name: str
    status: str
    required: bool
    summary: str
    detail: str = ""
    fix: str = ""


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def run(cmd: list[str], timeout: int = 30, env: Optional[dict[str, str]] = None) -> subprocess.CompletedProcess[str]:
    return subprocess.run(
        cmd,
        capture_output=True,
        text=True,
        timeout=timeout,
        env=env,
    )


def truncate(value: str, limit: int = 400) -> str:
    cleaned = (value or "").strip()
    if len(cleaned) <= limit:
        return cleaned
    return cleaned[: limit - 3] + "..."


def detect_wsl() -> bool:
    if os.environ.get("WSL_DISTRO_NAME") or os.environ.get("WSL_INTEROP"):
        return True
    try:
        proc_version = Path("/proc/version").read_text(encoding="utf-8", errors="ignore").lower()
    except OSError:
        proc_version = ""
    return "microsoft" in proc_version or "wsl" in proc_version


def icon(status: str) -> str:
    return {
        PASS: "[PASS]",
        WARN: "[WARN]",
        FAIL: "[FAIL]",
    }.get(status, "[?]")


def check_wsl_runtime() -> CheckResult:
    ok = detect_wsl()
    return CheckResult(
        name="WSL runtime",
        status=PASS if ok else FAIL,
        required=True,
        summary="当前 Python 进程运行在 WSL 中" if ok else "当前环境不像 WSL",
        detail=f"sys.platform={sys.platform}",
        fix="请在 WSL Ubuntu 里运行：python3 scripts/wsl_doctor.py",
    )


def check_skill_visibility() -> CheckResult:
    if not WSL_SKILL_PATH.exists():
        return CheckResult(
            name="WSL skill visibility",
            status=FAIL,
            required=True,
            summary="WSL 看不到 ~/.claude/skills/clown21",
            fix="mkdir -p ~/.claude/skills && ln -sfn /mnt/c/Users/<your-user>/.claude/skills/clown21 ~/.claude/skills/clown21",
        )

    try:
        resolved = WSL_SKILL_PATH.resolve()
    except OSError as exc:
        return CheckResult(
            name="WSL skill visibility",
            status=FAIL,
            required=True,
            summary="WSL skill 路径存在，但 resolve 失败",
            detail=str(exc),
            fix="检查 ~/.claude/skills/clown21 软链是否损坏",
        )

    if resolved != SKILL_ROOT:
        return CheckResult(
            name="WSL skill visibility",
            status=WARN,
            required=True,
            summary="WSL skill 可见，但不是当前脚本所在的 skill 根目录",
            detail=f"expected={SKILL_ROOT} current={resolved}",
            fix="确保 ~/.claude/skills/clown21 指向当前 clown21 skill",
        )

    label = "软链" if WSL_SKILL_PATH.is_symlink() else "目录"
    return CheckResult(
        name="WSL skill visibility",
        status=PASS,
        required=True,
        summary=f"WSL skill 路径正常（{label}）",
        detail=str(resolved),
    )


def check_binary(name: str) -> CheckResult:
    path = shutil.which(name)
    if path:
        return CheckResult(
            name=f"binary:{name}",
            status=PASS,
            required=True,
            summary=f"{name} 在 PATH 中",
            detail=path,
        )
    fixes = {
        "claude": "先确认 Claude Code CLI 已安装并在 PATH 中",
        "ffuf": "sudo apt-get install -y ffuf",
        "nuclei": "按 clown21 WSL 路线安装 nuclei 二进制并更新 templates",
        "node": "安装 Node.js",
        "npm": "安装 npm / Node.js",
        "python3": "安装 python3",
        "curl": "安装 curl",
        "nmap": "安装 nmap",
        "sqlmap": "安装 sqlmap",
    }
    return CheckResult(
        name=f"binary:{name}",
        status=FAIL,
        required=True,
        summary=f"{name} 不在 PATH 中",
        fix=fixes.get(name, f"把 {name} 安装到 WSL PATH"),
    )


def check_proxy_env() -> CheckResult:
    values = {key: os.environ.get(key, "") for key in ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY"]}
    present = {k: v for k, v in values.items() if v}
    if present:
        return CheckResult(
            name="proxy env",
            status=PASS,
            required=False,
            summary="检测到代理变量",
            detail=", ".join(f"{k}={v}" for k, v in present.items()),
        )
    return CheckResult(
        name="proxy env",
        status=WARN,
        required=False,
        summary="未检测到代理变量",
        fix="如果你依赖 Windows 代理，请先导出 HTTP_PROXY / HTTPS_PROXY",
    )


def check_venv_and_mcp() -> CheckResult:
    if not VENV_PYTHON.exists():
        return CheckResult(
            name="wsl-secops venv",
            status=FAIL,
            required=True,
            summary="wsl-secops venv 不存在",
            detail=str(VENV_PYTHON),
            fix="python3 -m venv ~/.claude/venvs/wsl-secops && ~/.claude/venvs/wsl-secops/bin/python -m pip install mcp",
        )
    proc = run([str(VENV_PYTHON), "-c", "import mcp; print('mcp import ok')"], timeout=30)
    if proc.returncode == 0:
        return CheckResult(
            name="wsl-secops venv",
            status=PASS,
            required=True,
            summary="venv 存在且可导入 mcp",
            detail=str(VENV_PYTHON),
        )
    return CheckResult(
        name="wsl-secops venv",
        status=FAIL,
        required=True,
        summary="venv 存在，但 mcp 导入失败",
        detail=truncate(proc.stderr or proc.stdout),
        fix="~/.claude/venvs/wsl-secops/bin/python -m pip install --upgrade pip mcp",
    )


def check_mcp_server(name: str, expected_token: str) -> CheckResult:
    proc = run(["claude", "mcp", "get", name], timeout=60)
    combined = (proc.stdout or "") + "\n" + (proc.stderr or "")
    if proc.returncode != 0:
        return CheckResult(
            name=f"mcp:{name}",
            status=FAIL,
            required=True,
            summary=f"{name} 未注册或无法查询",
            detail=truncate(combined),
            fix=f"claude mcp add --scope user {name} -- {expected_token}",
        )
    if "✔ Connected" in combined or "Status: ✔ Connected" in combined:
        return CheckResult(
            name=f"mcp:{name}",
            status=PASS,
            required=True,
            summary=f"{name} 已注册且已连接",
            detail=truncate(proc.stdout),
        )
    return CheckResult(
        name=f"mcp:{name}",
        status=FAIL,
        required=True,
        summary=f"{name} 已注册，但当前未连通",
        detail=truncate(combined),
        fix=f"先执行 claude mcp get {name} 看详细错误，再按 clown21 文档补依赖",
    )


def check_playwright_browser() -> CheckResult:
    if not PLAYWRIGHT_CACHE.exists():
        return CheckResult(
            name="playwright browser runtime",
            status=FAIL,
            required=True,
            summary="Playwright 浏览器缓存目录不存在",
            fix="npx -y playwright@latest install chromium",
        )
    browsers = sorted(path.name for path in PLAYWRIGHT_CACHE.glob("chromium-*"))
    if browsers:
        return CheckResult(
            name="playwright browser runtime",
            status=PASS,
            required=True,
            summary="检测到 Chromium 运行时",
            detail=", ".join(browsers[:5]),
        )
    return CheckResult(
        name="playwright browser runtime",
        status=FAIL,
        required=True,
        summary="未检测到 Chromium 运行时",
        detail=str(PLAYWRIGHT_CACHE),
        fix="npx -y playwright@latest install chromium",
    )


def check_nuclei_templates() -> CheckResult:
    if NUCLEI_TEMPLATES.exists() and any(NUCLEI_TEMPLATES.iterdir()):
        return CheckResult(
            name="nuclei templates",
            status=PASS,
            required=True,
            summary="检测到 nuclei templates",
            detail=str(NUCLEI_TEMPLATES),
        )
    return CheckResult(
        name="nuclei templates",
        status=FAIL,
        required=True,
        summary="未检测到 nuclei templates",
        fix="nuclei -update-templates",
    )


def check_artifact_root() -> CheckResult:
    try:
        ARTIFACT_ROOT.mkdir(parents=True, exist_ok=True)
        probe = ARTIFACT_ROOT / f".doctor-write-test-{os.getpid()}"
        probe.write_text("ok\n", encoding="utf-8")
        probe.unlink()
    except OSError as exc:
        return CheckResult(
            name="artifact root",
            status=FAIL,
            required=True,
            summary="工具产物目录不可写",
            detail=str(exc),
            fix=f"检查 {ARTIFACT_ROOT} 权限",
        )
    return CheckResult(
        name="artifact root",
        status=PASS,
        required=True,
        summary="工具产物目录可写",
        detail=str(ARTIFACT_ROOT),
    )


def check_wsl_secops_tool_status() -> CheckResult:
    if not VENV_PYTHON.exists():
        return CheckResult(
            name="wsl-secops tool_status",
            status=FAIL,
            required=True,
            summary="venv 缺失，无法执行 tool_status",
            fix="先修复 wsl-secops venv",
        )
    code = f"""
import importlib.util, json
spec = importlib.util.spec_from_file_location("wsl_secops_mcp", {json.dumps(str(SKILL_ROOT / 'scripts' / 'wsl_secops_mcp.py'))})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
print(json.dumps(module.tool_status(), ensure_ascii=False))
"""
    proc = run([str(VENV_PYTHON), "-c", code], timeout=60)
    if proc.returncode != 0:
        return CheckResult(
            name="wsl-secops tool_status",
            status=FAIL,
            required=True,
            summary="无法导入并执行 wsl_secops_mcp.tool_status()",
            detail=truncate(proc.stderr or proc.stdout),
            fix="检查 scripts/wsl_secops_mcp.py 与 venv 中的 mcp 依赖",
        )
    try:
        payload = json.loads(proc.stdout.strip())
    except json.JSONDecodeError as exc:
        return CheckResult(
            name="wsl-secops tool_status",
            status=FAIL,
            required=True,
            summary="tool_status 输出不是合法 JSON",
            detail=str(exc),
        )

    availability = payload.get("tool_availability") or {}
    missing = [name for name in ["curl", "nmap", "ffuf", "nuclei", "sqlmap"] if availability.get(name) == "missing"]
    if missing:
        return CheckResult(
            name="wsl-secops tool_status",
            status=FAIL,
            required=True,
            summary="wsl-secops 看到有关键工具缺失",
            detail=", ".join(missing),
            fix="补齐缺失 CLI 后重新运行自检",
        )
    return CheckResult(
        name="wsl-secops tool_status",
        status=PASS,
        required=True,
        summary="wsl-secops 可正常执行 tool_status",
        detail=truncate(proc.stdout, limit=600),
    )


def check_smoke_nmap() -> CheckResult:
    if not VENV_PYTHON.exists():
        return CheckResult(
            name="smoke:nmap",
            status=FAIL,
            required=False,
            summary="venv 缺失，跳过 nmap 冒烟",
        )
    code = f"""
import importlib.util, json
spec = importlib.util.spec_from_file_location("wsl_secops_mcp", {json.dumps(str(SKILL_ROOT / 'scripts' / 'wsl_secops_mcp.py'))})
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)
result = module.run_nmap("127.0.0.1", args="-Pn -p 22,80,443 --host-timeout 5s", label="doctor-smoke")
print(json.dumps(result, ensure_ascii=False))
"""
    proc = run([str(VENV_PYTHON), "-c", code], timeout=120)
    if proc.returncode != 0:
        return CheckResult(
            name="smoke:nmap",
            status=WARN,
            required=False,
            summary="nmap 冒烟未通过",
            detail=truncate(proc.stderr or proc.stdout),
            fix="检查 nmap 是否可执行，以及 wsl_secops_mcp.py 是否能正常落盘",
        )
    try:
        payload = json.loads(proc.stdout.strip())
    except json.JSONDecodeError as exc:
        return CheckResult(
            name="smoke:nmap",
            status=WARN,
            required=False,
            summary="nmap 冒烟输出不可解析",
            detail=str(exc),
        )
    success = bool(payload.get("success"))
    return CheckResult(
        name="smoke:nmap",
        status=PASS if success else WARN,
        required=False,
        summary="nmap 冒烟成功" if success else "nmap 冒烟返回失败",
        detail=payload.get("artifact_dir", ""),
    )


def build_results(include_smoke_nmap: bool) -> list[CheckResult]:
    results: list[CheckResult] = []
    results.append(check_wsl_runtime())
    results.append(check_skill_visibility())
    for binary in REQUIRED_BINARIES:
        results.append(check_binary(binary))
    results.append(check_proxy_env())
    results.append(check_venv_and_mcp())
    results.append(
        check_mcp_server(
            "playwright",
            "npx -y @playwright/mcp@latest",
        )
    )
    results.append(
        check_mcp_server(
            "wsl-secops",
            "/home/user/.claude/venvs/wsl-secops/bin/python /home/user/.claude/skills/clown21/scripts/wsl_secops_mcp.py",
        )
    )
    results.append(check_playwright_browser())
    results.append(check_nuclei_templates())
    results.append(check_artifact_root())
    results.append(check_wsl_secops_tool_status())
    if include_smoke_nmap:
        results.append(check_smoke_nmap())
    return results


def render_text(results: list[CheckResult]) -> str:
    lines = [
        "clown21 WSL Doctor",
        f"- time: {utc_now()}",
        f"- skill_root: {SKILL_ROOT}",
        f"- wsl_skill_path: {WSL_SKILL_PATH}",
        "",
    ]
    for item in results:
        level = "required" if item.required else "recommended"
        lines.append(f"{icon(item.status)} {item.name} [{level}] - {item.summary}")
        if item.detail:
            lines.append(f"  detail: {item.detail}")
        if item.status != PASS and item.fix:
            lines.append(f"  fix: {item.fix}")
    lines.append("")
    required_failures = sum(1 for item in results if item.required and item.status == FAIL)
    warnings = sum(1 for item in results if item.status == WARN)
    lines.append(
        f"Summary: required_failures={required_failures}, warnings={warnings}, total={len(results)}"
    )
    lines.append("Overall: PASS" if required_failures == 0 else "Overall: FAIL")
    return "\n".join(lines)


def render_json(results: list[CheckResult]) -> dict:
    required_failures = sum(1 for item in results if item.required and item.status == FAIL)
    warnings = sum(1 for item in results if item.status == WARN)
    return {
        "time": utc_now(),
        "skill_root": str(SKILL_ROOT),
        "wsl_skill_path": str(WSL_SKILL_PATH),
        "required_failures": required_failures,
        "warnings": warnings,
        "overall": "pass" if required_failures == 0 else "fail",
        "results": [asdict(item) for item in results],
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="One-click self-check for the clown21 WSL route.")
    parser.add_argument("--json", action="store_true", help="Print JSON instead of human-readable text.")
    parser.add_argument("--output", default="", help="Optional path to save the JSON report.")
    parser.add_argument(
        "--smoke-nmap",
        action="store_true",
        help="Also run a harmless localhost nmap smoke test through wsl-secops.",
    )
    args = parser.parse_args()

    results = build_results(include_smoke_nmap=args.smoke_nmap)
    payload = render_json(results)

    if args.output:
        output_path = Path(args.output).expanduser().resolve()
        output_path.parent.mkdir(parents=True, exist_ok=True)
        output_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")

    if args.json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        print(render_text(results))

    return 0 if payload["required_failures"] == 0 else 1


if __name__ == "__main__":
    raise SystemExit(main())
