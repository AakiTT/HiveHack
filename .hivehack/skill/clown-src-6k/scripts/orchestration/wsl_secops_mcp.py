#!/usr/bin/env python3
from __future__ import annotations

import json
import os
import shlex
import shutil
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Optional

from mcp.server.fastmcp import FastMCP


SKILL_ROOT = Path(__file__).resolve().parents[1]
DEFAULT_ARTIFACT_BASE = Path.home() / "clown21-artifacts" / "tool-runs"
DEFAULT_WORDLIST = SKILL_ROOT / "assets" / "wordlists" / "web-basic.txt"
DEFAULT_TAIL_CHARS = 2000
ASYNC_WORKER_ARG = "__run_job"

mcp = FastMCP("wsl-secops")


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def slugify(value: str, fallback: str = "target") -> str:
    cleaned = value.lower().strip()
    for prefix in ("http://", "https://"):
        if cleaned.startswith(prefix):
            cleaned = cleaned[len(prefix) :]
    safe = []
    for char in cleaned:
        safe.append(char if char.isalnum() or char in "._-" else "-")
    collapsed = "".join(safe).strip("-")
    while "--" in collapsed:
        collapsed = collapsed.replace("--", "-")
    return collapsed or fallback


def ensure_dir(path: Path) -> Path:
    path.mkdir(parents=True, exist_ok=True)
    return path


def artifact_dir(tool: str, label: str = "", base_dir: str = "") -> Path:
    root = Path(base_dir).expanduser() if base_dir else DEFAULT_ARTIFACT_BASE
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    suffix = slugify(label, fallback="run") if label else "run"
    return ensure_dir(root / f"{stamp}-{tool}-{suffix}")


def command_exists(binary: str) -> Optional[str]:
    return shutil.which(binary)


def parse_headers(value: str) -> list[str]:
    raw = (value or "").strip()
    if not raw:
        return []
    try:
        parsed = json.loads(raw)
    except json.JSONDecodeError:
        return [line.strip() for line in raw.splitlines() if line.strip()]

    headers: list[str] = []
    if isinstance(parsed, dict):
        for key, item in parsed.items():
            headers.append(f"{key}: {item}")
        return headers
    if isinstance(parsed, list):
        for item in parsed:
            if isinstance(item, str) and item.strip():
                headers.append(item.strip())
            elif isinstance(item, dict):
                for key, inner in item.items():
                    headers.append(f"{key}: {inner}")
        return headers
    raise ValueError("headers must be JSON object, JSON array, or newline-delimited header lines")


def env_snapshot() -> dict:
    keys = ["HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "all_proxy", "no_proxy"]
    return {key: os.environ.get(key, "") for key in keys if os.environ.get(key)}


def write_text(path: Path, content: str) -> None:
    ensure_dir(path.parent)
    path.write_text(content, encoding="utf-8")


def write_json(path: Path, payload: dict) -> None:
    ensure_dir(path.parent)
    temp_path = path.with_suffix(path.suffix + ".tmp")
    temp_path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    temp_path.replace(path)


def read_json(path: Path) -> dict:
    if not path.exists():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (json.JSONDecodeError, OSError):
        return {}


def file_size(path: Path) -> int:
    if not path.exists():
        return 0
    return path.stat().st_size


def tail_text(path: Path, max_chars: int = DEFAULT_TAIL_CHARS) -> str:
    if not path.exists() or max_chars <= 0:
        return ""
    with path.open("rb") as handle:
        handle.seek(0, os.SEEK_END)
        size = handle.tell()
        if size == 0:
            return ""
        read_size = min(size, max_chars * 4)
        handle.seek(-read_size, os.SEEK_END)
        return handle.read().decode("utf-8", errors="ignore")[-max_chars:]


def process_exists(pid: int | None) -> bool | None:
    if not pid:
        return None
    try:
        os.kill(pid, 0)
    except OSError:
        return False
    return True


def artifact_paths(tool: str, label: str = "", base_dir: str = "") -> dict[str, Path]:
    art_dir = artifact_dir(tool, label=label, base_dir=base_dir)
    return {
        "artifact_dir": art_dir,
        "stdout_path": art_dir / "stdout.txt",
        "stderr_path": art_dir / "stderr.txt",
        "meta_path": art_dir / "meta.json",
        "job_path": art_dir / "job.json",
    }


def base_meta(tool: str, cmd: list[str], paths: dict[str, Path], mode: str, status: str) -> dict:
    return {
        "tool": tool,
        "command": cmd,
        "command_string": shlex.join(cmd),
        "job_id": paths["artifact_dir"].name,
        "status": status,
        "mode": mode,
        "started_at": utc_now(),
        "finished_at": None,
        "return_code": None,
        "success": None,
        "artifact_dir": str(paths["artifact_dir"]),
        "stdout_path": str(paths["stdout_path"]),
        "stderr_path": str(paths["stderr_path"]),
    }


def update_meta(meta_path: Path, **updates: object) -> dict:
    meta = read_json(meta_path)
    meta.update(updates)
    write_json(meta_path, meta)
    return meta


def augment_meta(meta: dict, stdout_path: Path, stderr_path: Path, tail_chars: int = DEFAULT_TAIL_CHARS) -> dict:
    enriched = dict(meta)
    enriched["stdout_size"] = file_size(stdout_path)
    enriched["stderr_size"] = file_size(stderr_path)
    enriched["stdout_preview"] = tail_text(stdout_path, tail_chars)
    enriched["stderr_preview"] = tail_text(stderr_path, tail_chars)
    return enriched


def run_command_sync(tool: str, cmd: list[str], label: str = "", base_dir: str = "") -> dict:
    paths = artifact_paths(tool, label=label, base_dir=base_dir)
    write_text(paths["stdout_path"], "")
    write_text(paths["stderr_path"], "")
    meta = base_meta(tool, cmd, paths, mode="sync", status="running")
    write_json(paths["meta_path"], meta)

    with paths["stdout_path"].open("w", encoding="utf-8", errors="ignore") as stdout_handle:
        with paths["stderr_path"].open("w", encoding="utf-8", errors="ignore") as stderr_handle:
            completed = subprocess.run(
                cmd,
                stdout=stdout_handle,
                stderr=stderr_handle,
                text=True,
                encoding="utf-8",
                errors="ignore",
            )

    meta = update_meta(
        paths["meta_path"],
        finished_at=utc_now(),
        return_code=completed.returncode,
        success=completed.returncode == 0,
        status="completed" if completed.returncode == 0 else "failed",
    )
    meta["meta_path"] = str(paths["meta_path"])
    return augment_meta(meta, paths["stdout_path"], paths["stderr_path"])


def launch_command_async(tool: str, cmd: list[str], label: str = "", base_dir: str = "") -> dict:
    paths = artifact_paths(tool, label=label, base_dir=base_dir)
    write_text(paths["stdout_path"], "")
    write_text(paths["stderr_path"], "")
    meta = base_meta(tool, cmd, paths, mode="async", status="queued")
    write_json(paths["meta_path"], meta)
    write_json(
        paths["job_path"],
        {
            "tool": tool,
            "command": cmd,
            "meta_path": str(paths["meta_path"]),
            "stdout_path": str(paths["stdout_path"]),
            "stderr_path": str(paths["stderr_path"]),
        },
    )

    worker_cmd = [sys.executable, str(Path(__file__).resolve()), ASYNC_WORKER_ARG, str(paths["job_path"])]
    worker = subprocess.Popen(
        worker_cmd,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        stdin=subprocess.DEVNULL,
        start_new_session=True,
    )
    meta = update_meta(paths["meta_path"], runner_pid=worker.pid, queued_at=utc_now())
    meta["meta_path"] = str(paths["meta_path"])
    meta["job_path"] = str(paths["job_path"])
    meta["poll_hint"] = f"Use job_status(job='{meta['job_id']}') or wait_for_job(job='{meta['job_id']}')."
    return augment_meta(meta, paths["stdout_path"], paths["stderr_path"])


def resolve_job_ref(job: str, artifact_base: str = "") -> dict[str, Path] | None:
    raw = Path(job).expanduser()
    if raw.exists():
        artifact = raw if raw.is_dir() else raw.parent
    else:
        root = Path(artifact_base).expanduser() if artifact_base else DEFAULT_ARTIFACT_BASE
        artifact = root / job
        if not artifact.exists():
            return None

    return {
        "artifact_dir": artifact,
        "stdout_path": artifact / "stdout.txt",
        "stderr_path": artifact / "stderr.txt",
        "meta_path": artifact / "meta.json",
        "job_path": artifact / "job.json",
    }


def read_job_status(job: str, artifact_base: str = "", tail_chars: int = DEFAULT_TAIL_CHARS) -> dict:
    paths = resolve_job_ref(job, artifact_base=artifact_base)
    if not paths:
        return {
            "success": False,
            "error": "job not found",
            "hint": f"Pass a job_id, artifact directory, or meta.json path under {DEFAULT_ARTIFACT_BASE}.",
        }

    meta = read_json(paths["meta_path"])
    if not meta:
        return {
            "success": False,
            "error": "meta missing",
            "hint": f"Expected metadata at {paths['meta_path']}.",
        }

    meta = augment_meta(meta, paths["stdout_path"], paths["stderr_path"], tail_chars=tail_chars)
    meta["meta_path"] = str(paths["meta_path"])
    meta["job_path"] = str(paths["job_path"])
    meta["pid_alive"] = process_exists(meta.get("pid"))
    meta["runner_alive"] = process_exists(meta.get("runner_pid"))
    meta["success"] = meta.get("success")
    return meta


def run_job_worker(job_path: str) -> int:
    spec_path = Path(job_path).expanduser()
    spec = read_json(spec_path)
    if not spec:
        return 2

    meta_path = Path(spec["meta_path"])
    stdout_path = Path(spec["stdout_path"])
    stderr_path = Path(spec["stderr_path"])
    cmd = spec["command"]

    update_meta(meta_path, status="running", worker_started_at=utc_now(), worker_pid=os.getpid())

    try:
        with stdout_path.open("w", encoding="utf-8", errors="ignore") as stdout_handle:
            with stderr_path.open("w", encoding="utf-8", errors="ignore") as stderr_handle:
                process = subprocess.Popen(
                    cmd,
                    stdout=stdout_handle,
                    stderr=stderr_handle,
                    text=True,
                    encoding="utf-8",
                    errors="ignore",
                    start_new_session=True,
                )
                update_meta(meta_path, pid=process.pid)
                return_code = process.wait()
    except FileNotFoundError as exc:
        stderr_path.write_text(str(exc) + "\n", encoding="utf-8")
        update_meta(
            meta_path,
            status="failed",
            finished_at=utc_now(),
            return_code=127,
            success=False,
            error=str(exc),
        )
        return 127
    except Exception as exc:  # pragma: no cover - defensive worker path
        stderr_path.write_text(str(exc) + "\n", encoding="utf-8")
        update_meta(
            meta_path,
            status="failed",
            finished_at=utc_now(),
            return_code=1,
            success=False,
            error=str(exc),
        )
        return 1

    update_meta(
        meta_path,
        status="completed" if return_code == 0 else "failed",
        finished_at=utc_now(),
        return_code=return_code,
        success=return_code == 0,
    )
    return 0


@mcp.tool()
def tool_status() -> dict:
    """Return WSL secops tool availability, proxy env, and default artifact paths."""
    binaries = ["python3", "node", "npm", "curl", "nmap", "ffuf", "nuclei", "sqlmap"]
    availability = {binary: command_exists(binary) or "missing" for binary in binaries}
    return {
        "success": True,
        "skill_root": str(SKILL_ROOT),
        "default_artifact_base": str(DEFAULT_ARTIFACT_BASE),
        "default_wordlist": str(DEFAULT_WORDLIST),
        "tool_availability": availability,
        "proxy_env": env_snapshot(),
        "async_support": {
            "scan_tools_default_async": True,
            "status_tool": "job_status",
            "wait_tool": "wait_for_job",
        },
    }


@mcp.tool()
def job_status(job: str, artifact_base: str = "", tail_chars: int = DEFAULT_TAIL_CHARS) -> dict:
    """Read the current status and tail output of a previously launched job."""
    return read_job_status(job, artifact_base=artifact_base, tail_chars=tail_chars)


@mcp.tool()
def wait_for_job(
    job: str,
    artifact_base: str = "",
    timeout_sec: int = 300,
    poll_interval_sec: float = 2.0,
    tail_chars: int = DEFAULT_TAIL_CHARS,
) -> dict:
    """Poll a previously launched job until it finishes or times out."""
    deadline = time.time() + max(timeout_sec, 0)
    interval = max(poll_interval_sec, 0.2)

    while True:
        status = read_job_status(job, artifact_base=artifact_base, tail_chars=tail_chars)
        if status.get("success") is False:
            return status
        if status.get("status") in {"completed", "failed"}:
            return status
        if time.time() >= deadline:
            status["timed_out"] = True
            return status
        time.sleep(interval)


@mcp.tool()
def run_nmap(target: str, args: str = "-sV", label: str = "", artifact_base: str = "", wait: bool = False) -> dict:
    """Run a scoped nmap command. By default it launches asynchronously and writes artifacts while it runs."""
    binary = command_exists("nmap")
    if not binary:
        return {"success": False, "error": "nmap missing", "hint": "Install nmap in WSL PATH first."}
    cmd = [binary, *shlex.split(args), target]
    return run_command_sync("nmap", cmd, label=label or target, base_dir=artifact_base) if wait else launch_command_async("nmap", cmd, label=label or target, base_dir=artifact_base)


@mcp.tool()
def run_ffuf(
    url: str,
    wordlist: str = "",
    args: str = "-mc 200,204,301,302,307,401,403 -t 20 -rate 50",
    label: str = "",
    artifact_base: str = "",
    wait: bool = False,
) -> dict:
    """Run ffuf with a default built-in small wordlist if none is provided."""
    binary = command_exists("ffuf")
    if not binary:
        return {"success": False, "error": "ffuf missing", "hint": "Install ffuf in WSL PATH first."}
    chosen_wordlist = Path(wordlist).expanduser() if wordlist else DEFAULT_WORDLIST
    if not chosen_wordlist.exists():
        return {
            "success": False,
            "error": "wordlist missing",
            "hint": f"Provide --wordlist or ensure default exists: {chosen_wordlist}",
        }
    cmd = [binary, "-u", url, "-w", str(chosen_wordlist), *shlex.split(args)]
    return run_command_sync("ffuf", cmd, label=label or url, base_dir=artifact_base) if wait else launch_command_async("ffuf", cmd, label=label or url, base_dir=artifact_base)


@mcp.tool()
def http_request(
    url: str,
    method: str = "GET",
    headers: str = "",
    data: str = "",
    args: str = "-i -sS -k --max-time 20",
    label: str = "",
    artifact_base: str = "",
    wait: bool = True,
) -> dict:
    """Replay a single HTTP request with curl and persist the raw response."""
    binary = command_exists("curl")
    if not binary:
        return {"success": False, "error": "curl missing", "hint": "Install curl in WSL PATH first."}
    try:
        normalized_headers = parse_headers(headers)
    except ValueError as exc:
        return {"success": False, "error": "invalid headers", "hint": str(exc)}
    cmd = [binary, *shlex.split(args), "-X", method.upper(), url]
    for header in normalized_headers:
        cmd.extend(["-H", header])
    if data:
        cmd.extend(["--data", data])
    return run_command_sync("curl", cmd, label=label or url, base_dir=artifact_base) if wait else launch_command_async("curl", cmd, label=label or url, base_dir=artifact_base)


@mcp.tool()
def run_nuclei(
    target: str,
    severity: str = "",
    tags: str = "",
    templates: str = "",
    args: str = "-silent -disable-update-check",
    label: str = "",
    artifact_base: str = "",
    wait: bool = False,
) -> dict:
    """Run nuclei against a single target with optional filters."""
    binary = command_exists("nuclei")
    if not binary:
        return {"success": False, "error": "nuclei missing", "hint": "Install nuclei binary and templates first."}
    cmd = [binary, "-u", target]
    if severity:
        cmd.extend(["-severity", severity])
    if tags:
        cmd.extend(["-tags", tags])
    if templates:
        cmd.extend(["-t", templates])
    cmd.extend(shlex.split(args))
    return run_command_sync("nuclei", cmd, label=label or target, base_dir=artifact_base) if wait else launch_command_async("nuclei", cmd, label=label or target, base_dir=artifact_base)


@mcp.tool()
def run_sqlmap(
    url: str,
    data: str = "",
    args: str = "--batch --level=1 --risk=1 --flush-session",
    label: str = "",
    artifact_base: str = "",
    wait: bool = False,
) -> dict:
    """Run sqlmap in a constrained batch mode and save all output."""
    binary = command_exists("sqlmap")
    if not binary:
        return {"success": False, "error": "sqlmap missing", "hint": "Install sqlmap in WSL PATH first."}
    cmd = [binary, "-u", url]
    if data:
        cmd.extend(["--data", data])
    cmd.extend(shlex.split(args))
    return run_command_sync("sqlmap", cmd, label=label or url, base_dir=artifact_base) if wait else launch_command_async("sqlmap", cmd, label=label or url, base_dir=artifact_base)


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == ASYNC_WORKER_ARG:
        raise SystemExit(run_job_worker(sys.argv[2]))
    mcp.run()
