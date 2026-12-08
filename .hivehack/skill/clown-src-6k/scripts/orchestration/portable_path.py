#!/usr/bin/env python3
from __future__ import annotations

import os
import re
from pathlib import Path


WINDOWS_DRIVE_RE = re.compile(r"^[A-Za-z]:[\\/]")
WSL_MNT_RE = re.compile(r"^/mnt/([A-Za-z])(?:/(.*))?$")


def translate_portable_path(value: str) -> str:
    text = (value or "").strip()
    if not text:
        return ""

    if os.name == "nt":
        match = WSL_MNT_RE.match(text)
        if match:
            drive = match.group(1).upper()
            rest = (match.group(2) or "").replace("/", "\\")
            return f"{drive}:\\{rest}" if rest else f"{drive}:\\"
        return text

    if WINDOWS_DRIVE_RE.match(text):
        drive = text[0].lower()
        rest = text[2:].lstrip("\\/").replace("\\", "/")
        return f"/mnt/{drive}/{rest}" if rest else f"/mnt/{drive}"

    if "\\" in text:
        return text.replace("\\", "/")

    return text


def resolve_portable_path(value: str | Path | None, *, base: Path | None = None) -> Path | None:
    if value is None:
        return None

    text = translate_portable_path(str(value))
    if not text:
        return None

    candidate = Path(text).expanduser()
    if candidate.is_absolute():
        return candidate.resolve()
    if base is not None:
        return (base / candidate).resolve()
    return candidate.resolve()
