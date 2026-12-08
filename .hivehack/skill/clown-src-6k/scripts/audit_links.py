#!/usr/bin/env python3
"""Audit real local Markdown links without treating code samples as links."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit


ROOT = Path(__file__).resolve().parents[1]
LINK_RE = re.compile(r"(?<!!)\[([^\]]+)\]\(([^)\s]+)(?:\s+['\"][^)]*['\"])?\)")
PATH_PREFIXES = ("./", "../", "skills/", "references/", "scripts/", "mcp-servers/")


def strip_fenced_blocks(text: str) -> str:
    return re.sub(r"(?ms)^```.*?^```\s*$", "", text)


def is_local_path(target: str) -> bool:
    if not target or target.startswith("#"):
        return False
    parsed = urlsplit(target)
    if parsed.scheme or parsed.netloc:
        return False
    path = unquote(parsed.path)
    return path.startswith(PATH_PREFIXES) or path.endswith((".md", ".json", ".toml"))


def resolve(source: Path, target: str) -> Path:
    path = unquote(urlsplit(target).path)
    relative = (source.parent / path).resolve()
    if relative.is_file():
        return relative
    if path.startswith(("skills/", "references/", "scripts/", "mcp-servers/")):
        return ROOT / path
    return relative


def main() -> int:
    missing: list[str] = []
    checked = 0
    for source in ROOT.rglob("*.md"):
        text = strip_fenced_blocks(source.read_text(encoding="utf-8", errors="replace"))
        for _, target in LINK_RE.findall(text):
            if not is_local_path(target):
                continue
            checked += 1
            resolved = resolve(source, target)
            if not resolved.is_file():
                missing.append(f"{source.relative_to(ROOT)} -> {target}")
    print(f"checked_local_links={checked}")
    if missing:
        print("BROKEN")
        for item in missing[:120]:
            print(f"- {item}")
        if len(missing) > 120:
            print(f"- ... {len(missing) - 120} more")
        return 1
    print("LINKS_VALID")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
