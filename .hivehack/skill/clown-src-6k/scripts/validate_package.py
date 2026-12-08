#!/usr/bin/env python3
"""Validate the Clown 2.1 skill package."""

from __future__ import annotations

import json
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]
REQUIRED = (
    "SKILL.md",
    "AGENTS.md",
    "README.md",
    "manifest.json",
    "config.toml",
    "skills/skill/SKILL.md",
    "skills/skill/knowledge-base/README.md",
    "skills/specialized/snoweyes-collector/SKILL.md",
    "skills/specialized/api-security/SKILL.md",
    "skills/specialized/business-logic-attack/SKILL.md",
    "skills/specialized/src-hunt-lane/SKILL.md",
    "skills/specialized/src-report-paradigm/SKILL.md",
    "skills/specialized/target-profiling/SKILL.md",
    "skills/specialized/snoweyes-collector/extension/manifest.json",
    "skills/specialized/snoweyes-collector/references/collection-workflow.md",
    "skills/specialized/snoweyes-collector/references/result-schema.json",
    "mcp-servers/snoweyes-mcp/snoweyes-mcp.js",
    "references/integrations/snoweyes-collection-adapter.md",
    "references/integrations/trae-codex-specialist-registry.md",
    "references/experts/README.md",
    "references/architecture/route-contract.md",
    "references/architecture/skill-registry.json",
)
ALLOWED_SUFFIXES = {
    ".md", ".txt", ".json", ".toml", ".yaml", ".yml", ".py", ".ps1",
    ".mjs", ".js", ".css", ".html", ".lock", ".example", ".gitignore",
    ".python-version",
}
ALLOWED_NAMES = {".gitignore", ".python-version"}
FORBIDDEN_SUFFIXES = {
    ".doc", ".docx", ".pdf", ".xls", ".xlsx", ".ppt", ".pptx",
    ".png", ".jpg", ".jpeg", ".gif", ".bmp", ".webp", ".svg", ".ico",
    ".mp3", ".wav", ".mp4", ".mkv", ".avi", ".mov",
    ".zip", ".7z", ".rar", ".tar", ".gz", ".pyc", ".pyo",
    ".woff", ".woff2", ".ttf", ".otf",
}


def codepoints(*values: int) -> str:
    return "".join(chr(value) for value in values)


FORBIDDEN_TERMS = tuple(
    codepoints(*values)
    for values in (
        (21271, 23665),
        (35838, 31243, 24635, 32467),
        (35838, 31243, 35270, 39057),
        (35838, 31243, 26041, 27861, 35770),
        (35838, 31243, 26448, 26009),
        (20108, 24320, 38634, 30643),
        (38634, 30643),
        (36164, 26009),
        (26041, 27861, 35770),
        (104, 97, 99, 107, 46, 115, 107, 105, 108, 108, 115),
        (104, 97, 99, 107, 45, 115, 107, 105, 108, 108, 115),
        (115, 111, 117, 114, 99, 101, 45, 99, 111, 112, 117, 115),
        (99, 111, 117, 114, 101, 45, 99, 111, 110, 116, 101, 103, 114, 97, 116, 105, 111, 110),
        (118, 105, 100, 101, 111, 45, 105, 110, 100, 101, 120),
        (101, 120, 116, 101, 110, 115, 105, 111, 110, 45, 115, 111, 117, 114, 99, 101),
    )
)


def main() -> int:
    errors: list[str] = []
    for item in REQUIRED:
        if not (ROOT / item).exists():
            errors.append(f"missing {item}")

    for file in ROOT.rglob("*"):
        if not file.is_file():
            continue
        relative = file.relative_to(ROOT)
        suffix = file.suffix.lower()
        if suffix in FORBIDDEN_SUFFIXES:
            errors.append(f"forbidden file type: {relative}")
        if file.name.lower() == ".env" or "__pycache__" in file.parts:
            errors.append(f"runtime secret/cache file: {relative}")
        if file.name.lower().endswith((".bak", ".backup", ".orig")):
            errors.append(f"backup file: {relative}")
        if suffix not in ALLOWED_SUFFIXES and file.name.lower() not in ALLOWED_NAMES:
            errors.append(f"unapproved file type: {relative}")
        text = file.read_text(encoding="utf-8", errors="replace").lower()
        for term in FORBIDDEN_TERMS:
            if term.lower() in text or term.lower() in str(relative).lower():
                errors.append(f"forbidden marker in {relative}")
                break

    for json_path in (
        ROOT / "manifest.json",
        ROOT / "skills/specialized/snoweyes-collector/extension/manifest.json",
        ROOT / "skills/specialized/snoweyes-collector/references/result-schema.json",
    ):
        if json_path.exists():
            try:
                json.loads(json_path.read_text(encoding="utf-8"))
            except json.JSONDecodeError as exc:
                errors.append(f"invalid JSON {json_path.relative_to(ROOT)}: {exc}")

    if errors:
        print("INVALID")
        for error in errors[:80]:
            print(f"- {error}")
        if len(errors) > 80:
            print(f"- ... {len(errors) - 80} more")
        return 1

    files = [file for file in ROOT.rglob("*") if file.is_file()]
    specialized = list((ROOT / "skills/specialized").glob("*/SKILL.md"))
    experts = list((ROOT / "references/experts").glob("*/SKILL.md"))
    playbooks = list((ROOT / "references/playbooks").rglob("*.md"))
    extension = ROOT / "skills/specialized/snoweyes-collector/extension"
    extension_files = [path for path in extension.rglob("*") if path.is_file()]
    print("VALID")
    print(f"files={len(files)}")
    print(f"bytes={sum(file.stat().st_size for file in files)}")
    print(f"specialized_skills={len(specialized)}")
    print(f"expert_modules={len(experts)}")
    print(f"playbooks={len(playbooks)}")
    print(f"snoweyes_extension_files={len(extension_files)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
