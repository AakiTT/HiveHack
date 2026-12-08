#!/usr/bin/env python3
"""Build a module/function inventory from already captured HTML or HAR evidence."""

from __future__ import annotations

import argparse
import json
import re
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.parse import urljoin


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


class SurfaceParser(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.items: list[dict] = []
        self._form: dict | None = None
        self._button: dict | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        data = {key.lower(): value or "" for key, value in attrs}
        if tag == "a" and data.get("href"):
            self.items.append({"kind": "link", "url": data["href"], "label": "", "trigger": "link"})
        elif tag == "form":
            self._form = {"kind": "form", "url": data.get("action", ""), "label": "", "trigger": "form", "method": data.get("method", "GET").upper(), "file": False}
        elif tag == "input" and self._form and data.get("type", "").lower() == "file":
            self._form["file"] = True
        elif tag == "button":
            self._button = {"kind": "button", "url": data.get("formaction", "") or data.get("data-url", ""), "label": "", "trigger": "button"}
        elif tag == "script" and data.get("src"):
            self.items.append({"kind": "asset", "url": data["src"], "label": "", "trigger": "script"})

    def handle_data(self, data: str) -> None:
        text = re.sub(r"\s+", " ", data).strip()
        if not text:
            return
        if self._button is not None:
            self._button["label"] = (self._button["label"] + " " + text).strip()

    def handle_endtag(self, tag: str) -> None:
        if tag == "form" and self._form:
            self.items.append(self._form)
            self._form = None
        elif tag == "button" and self._button:
            self.items.append(self._button)
            self._button = None


def classify(item: dict) -> str:
    text = f"{item.get('url', '')} {item.get('label', '')}".lower()
    if item.get("file") or any(word in text for word in ("upload", "attachment", "file", "import")):
        return "file-flow"
    if any(word in text for word in ("export", "download", "excel", "csv", "print")):
        return "export-flow"
    if any(word in text for word in ("login", "signin", "sso", "cas")):
        return "login-gateway"
    if any(word in text for word in ("admin", "manage", "config", "setting", "role")):
        return "admin-control-plane"
    if any(word in text for word in ("search", "query", "detail", "list")):
        return "list-detail-crud"
    return "navigation"


def load_evidence(path: Path) -> tuple[str, str]:
    text = path.read_text(encoding="utf-8", errors="replace")
    if path.suffix.lower() == ".json":
        try:
            payload = json.loads(text)
        except json.JSONDecodeError:
            return "", text
        url = str(payload.get("final_url") or payload.get("url") or "")
        body = str(payload.get("body_text") or payload.get("body") or payload.get("html") or "")
        return url, body
    return "", text


def main() -> int:
    parser = argparse.ArgumentParser(description="Discover modules from offline HTML/JSON evidence; it never sends a request.")
    parser.add_argument("--evidence", action="append", required=True, help="Captured HTML or JSON response file; repeatable")
    parser.add_argument("--base-url", default="", help="Fallback base URL for relative links")
    parser.add_argument("--output", required=True, help="state/module_inventory.json")
    args = parser.parse_args()

    discovered: dict[tuple[str, str, str], dict] = {}
    for raw_path in args.evidence:
        path = Path(raw_path).expanduser().resolve()
        observed_url, body = load_evidence(path)
        base_url = observed_url or args.base_url
        parser_instance = SurfaceParser()
        parser_instance.feed(body)
        for item in parser_instance.items:
            raw_url = item.get("url", "")
            absolute = urljoin(base_url, raw_url) if raw_url else ""
            shape = classify(item)
            key = (item["kind"], absolute, item.get("label", ""))
            discovered[key] = {
                "id": f"mod-{len(discovered) + 1:04d}",
                "kind": item["kind"],
                "name": item.get("label") or absolute or item["kind"],
                "url": absolute,
                "method": item.get("method", "GET"),
                "trigger": item["trigger"],
                "shape": shape,
                "status": "discovered",
                "evidence": [str(path)],
            }
    payload = {"schema_version": "clown21-module-inventory-v1", "generated_at": now(), "modules": list(discovered.values())}
    output = Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(output), "modules_total": len(payload["modules"])}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
