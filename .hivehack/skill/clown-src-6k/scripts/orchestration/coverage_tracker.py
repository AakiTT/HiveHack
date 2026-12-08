#!/usr/bin/env python3
from __future__ import annotations

import argparse
import json
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlparse


ASSET_SCHEMA_VERSION = "clown21-asset-layer-v1"


def utc_now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def dedupe_preserve(values: list[str]) -> list[str]:
    seen: set[str] = set()
    ordered: list[str] = []
    for value in values:
        if value and value not in seen:
            seen.add(value)
            ordered.append(value)
    return ordered


def ensure_list(value: object) -> list[str]:
    if value is None:
        return []
    if isinstance(value, str):
        return [value] if value else []
    if isinstance(value, list):
        return [str(item) for item in value if str(item)]
    return [str(value)]


def url_path(value: str) -> str:
    parsed = urlparse(value)
    return parsed.path or value


def empty_pages_state(target: str = "") -> dict:
    return {
        "schema_version": ASSET_SCHEMA_VERSION,
        "asset_type": "pages_inventory",
        "target": target,
        "updated_at": utc_now(),
        "pages": [],
        "notes": [],
    }


def load_pages_state(path: Path, target: str = "") -> dict:
    if path.exists():
        state = json.loads(path.read_text(encoding="utf-8"))
    else:
        state = empty_pages_state(target)
    state.setdefault("schema_version", ASSET_SCHEMA_VERSION)
    state.setdefault("asset_type", "pages_inventory")
    state.setdefault("target", target or state.get("target", ""))
    state.setdefault("updated_at", utc_now())
    state.setdefault("pages", [])
    state.setdefault("notes", [])
    return state


def save_json(path: Path, payload: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def next_page_id(pages: list[dict]) -> str:
    max_id = 0
    for page in pages:
        raw_id = page.get("page_id", "")
        if raw_id.startswith("page-"):
            suffix = raw_id.split("-", 1)[-1]
            if suffix.isdigit():
                max_id = max(max_id, int(suffix))
    return f"page-{max_id + 1:04d}"


def next_func_id(functions: list[dict]) -> str:
    max_id = 0
    for func in functions:
        raw_id = func.get("func_id", "")
        if raw_id.startswith("func-"):
            suffix = raw_id.split("-", 1)[-1]
            if suffix.isdigit():
                max_id = max(max_id, int(suffix))
    return f"func-{max_id + 1:04d}"


def find_page(pages_state: dict, page_id: str, page_url: str) -> dict | None:
    for page in pages_state.get("pages", []):
        if page_id and page.get("page_id") == page_id:
            return page
        if page_url and page.get("url") == page_url:
            return page
    return None


def ensure_page(args: argparse.Namespace, pages_state: dict) -> dict:
    page_id = getattr(args, "page_id", "")
    page_url = getattr(args, "page_url", "") or getattr(args, "url", "")
    page = find_page(pages_state, page_id, page_url)
    now = utc_now()
    if page is None:
        url = page_url.strip()
        if not url:
            raise SystemExit("creating a page requires --url or --page-url")
        page = {
            "page_id": page_id or next_page_id(pages_state["pages"]),
            "url": url,
            "path": url_path(url),
            "name": getattr(args, "name", "") or getattr(args, "page_name", "") or url,
            "source": getattr(args, "source", "") or "manual",
            "module_hint": getattr(args, "module_hint", ""),
            "shape_hint": getattr(args, "shape_hint", ""),
            "first_seen_at": now,
            "last_seen_at": now,
            "visited": False,
            "visit_status": "pending",
            "visit_reason": "",
            "functions": [],
        }
        pages_state["pages"].append(page)
    else:
        page["last_seen_at"] = now
        name = getattr(args, "name", "")
        page_name = getattr(args, "page_name", "")
        source = getattr(args, "source", "")
        module_hint = getattr(args, "module_hint", "")
        shape_hint = getattr(args, "shape_hint", "")
        if name and not page.get("name"):
            page["name"] = name
        if page_name and not page.get("name"):
            page["name"] = page_name
        if source and not page.get("source"):
            page["source"] = source
        if module_hint and not page.get("module_hint"):
            page["module_hint"] = module_hint
        if shape_hint and not page.get("shape_hint"):
            page["shape_hint"] = shape_hint
    return page


def update_page_status(page: dict, visited: bool, blocked: bool, reason: str) -> None:
    if visited and blocked:
        raise SystemExit("--visited and --blocked cannot be used together")
    if visited:
        page["visited"] = True
        page["visit_status"] = "visited"
        page["visit_reason"] = reason
    elif blocked:
        page["visited"] = False
        page["visit_status"] = "blocked"
        page["visit_reason"] = reason or "blocked"


def update_function_status(func: dict, triggered: bool, blocked: bool, reason: str) -> None:
    if triggered and blocked:
        raise SystemExit("--triggered and --blocked cannot be used together")
    if triggered:
        func["triggered"] = True
        func["trigger_status"] = "triggered"
        func["trigger_reason"] = reason
    elif blocked:
        func["triggered"] = False
        func["trigger_status"] = "blocked"
        func["trigger_reason"] = reason or "blocked"


def derive_coverage_summary(pages_state: dict) -> dict:
    pages = pages_state.get("pages") or []
    page_counter = Counter()
    func_counter = Counter()
    blindspots: list[dict] = []
    module_buckets: dict[str, dict] = defaultdict(
        lambda: {
            "module_hint": "unassigned",
            "pages": 0,
            "functions": 0,
            "functions_triggered": 0,
            "functions_blocked": 0,
            "functions_pending": 0,
        }
    )
    page_sources = Counter()
    function_triggers = Counter()
    pending_pages: list[dict] = []
    pending_functions: list[dict] = []

    for page in pages:
        module_hint = page.get("module_hint") or "unassigned"
        module_bucket = module_buckets[module_hint]
        module_bucket["module_hint"] = module_hint
        module_bucket["pages"] += 1
        page_sources[page.get("source") or "unknown"] += 1
        page_counter["pages_total"] += 1
        effective_page_visited = bool(page.get("visited"))
        if not effective_page_visited:
            effective_page_visited = any(bool(func.get("triggered")) for func in (page.get("functions") or []))

        visit_status = page.get("visit_status") or ("visited" if effective_page_visited else "pending")
        if effective_page_visited:
            page_counter["pages_visited"] += 1
        elif visit_status == "blocked":
            page_counter["pages_blocked"] += 1
            item = {
                "page_id": page.get("page_id", ""),
                "url": page.get("url", ""),
                "name": page.get("name", ""),
                "status": "BLOCKED",
                "reason": page.get("visit_reason", ""),
            }
            pending_pages.append(item)
            blindspots.append(item)
        else:
            page_counter["pages_pending"] += 1
            pending_pages.append(
                {
                    "page_id": page.get("page_id", ""),
                    "url": page.get("url", ""),
                    "name": page.get("name", ""),
                    "status": "NEEDS",
                    "reason": page.get("visit_reason", "") or "page not yet visited",
                }
            )

        for func in page.get("functions") or []:
            module_bucket["functions"] += 1
            func_counter["functions_total"] += 1
            function_triggers[func.get("trigger") or "unknown"] += 1
            trigger_status = func.get("trigger_status") or ("triggered" if func.get("triggered") else "pending")
            if func.get("triggered"):
                func_counter["functions_triggered"] += 1
                module_bucket["functions_triggered"] += 1
            elif trigger_status == "blocked":
                func_counter["functions_blocked"] += 1
                module_bucket["functions_blocked"] += 1
                item = {
                    "page_id": page.get("page_id", ""),
                    "func_id": func.get("func_id", ""),
                    "name": func.get("name", ""),
                    "status": "BLOCKED",
                    "reason": func.get("trigger_reason", ""),
                }
                pending_functions.append(item)
                blindspots.append(item)
            else:
                func_counter["functions_pending"] += 1
                module_bucket["functions_pending"] += 1
                pending_functions.append(
                    {
                        "page_id": page.get("page_id", ""),
                        "func_id": func.get("func_id", ""),
                        "name": func.get("name", ""),
                        "status": "NEEDS",
                        "reason": func.get("trigger_reason", "") or "function not yet triggered",
                    }
                )

    return {
        "schema_version": ASSET_SCHEMA_VERSION,
        "asset_type": "coverage_summary",
        "target": pages_state.get("target", ""),
        "updated_at": utc_now(),
        "page_coverage": {
            "pages_total": page_counter["pages_total"],
            "pages_visited": page_counter["pages_visited"],
            "pages_blocked": page_counter["pages_blocked"],
            "pages_pending": page_counter["pages_pending"],
            "functions_total": func_counter["functions_total"],
            "functions_triggered": func_counter["functions_triggered"],
            "functions_blocked": func_counter["functions_blocked"],
            "functions_pending": func_counter["functions_pending"],
            "pending_pages": pending_pages,
            "pending_functions": pending_functions,
        },
        "module_summary": sorted(module_buckets.values(), key=lambda item: item["module_hint"]),
        "blindspots": blindspots,
        "by_source": {
            "page_sources": dict(sorted(page_sources.items())),
            "function_triggers": dict(sorted(function_triggers.items())),
        },
    }


def cmd_page(args: argparse.Namespace) -> int:
    pages_path = Path(args.pages).expanduser().resolve()
    pages_state = load_pages_state(pages_path, args.target)
    page = ensure_page(args, pages_state)
    page["name"] = page.get("name") or args.name or args.page_name or page.get("url", "")
    page["source"] = page.get("source") or args.source or "manual"
    page["module_hint"] = page.get("module_hint") or args.module_hint
    page["shape_hint"] = page.get("shape_hint") or args.shape_hint
    update_page_status(page, args.visited, args.blocked, args.reason)
    pages_state["updated_at"] = utc_now()
    save_json(pages_path, pages_state)
    maybe_write_coverage(args.coverage, pages_state)
    print(
        json.dumps(
            {
                "pages": str(pages_path),
                "page_id": page["page_id"],
                "url": page["url"],
                "visit_status": page.get("visit_status", "pending"),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def cmd_function(args: argparse.Namespace) -> int:
    pages_path = Path(args.pages).expanduser().resolve()
    pages_state = load_pages_state(pages_path, args.target)
    page = ensure_page(args, pages_state)
    functions = page.setdefault("functions", [])
    func = None
    for candidate in functions:
        if args.func_id and candidate.get("func_id") == args.func_id:
            func = candidate
            break
        if args.name and candidate.get("name") == args.name:
            func = candidate
            break

    now = utc_now()
    if func is None:
        func = {
            "func_id": args.func_id or next_func_id(functions),
            "name": args.name or "unnamed-function",
            "trigger": args.trigger or "unknown",
            "feature_hint": args.feature_hint,
            "module_hint": args.module_hint or page.get("module_hint", ""),
            "api_refs": dedupe_preserve(ensure_list(args.api_ref)),
            "tags": dedupe_preserve(ensure_list(args.tag)),
            "first_seen_at": now,
            "last_seen_at": now,
            "triggered": False,
            "trigger_status": "pending",
            "trigger_reason": "",
        }
        functions.append(func)
    else:
        func["last_seen_at"] = now
        if args.trigger and not func.get("trigger"):
            func["trigger"] = args.trigger
        if args.feature_hint and not func.get("feature_hint"):
            func["feature_hint"] = args.feature_hint
        if args.module_hint and not func.get("module_hint"):
            func["module_hint"] = args.module_hint
        func["api_refs"] = dedupe_preserve(ensure_list(func.get("api_refs")) + ensure_list(args.api_ref))
        func["tags"] = dedupe_preserve(ensure_list(func.get("tags")) + ensure_list(args.tag))

    update_function_status(func, args.triggered, args.blocked, args.reason)
    if args.triggered:
        page["visited"] = True
        page["visit_status"] = "visited"
        if not page.get("visit_reason"):
            page["visit_reason"] = "page marked visited because a child function was triggered"
    pages_state["updated_at"] = utc_now()
    save_json(pages_path, pages_state)
    maybe_write_coverage(args.coverage, pages_state)
    print(
        json.dumps(
            {
                "pages": str(pages_path),
                "page_id": page["page_id"],
                "func_id": func["func_id"],
                "name": func["name"],
                "trigger_status": func.get("trigger_status", "pending"),
            },
            indent=2,
            ensure_ascii=False,
        )
    )
    return 0


def maybe_write_coverage(path_value: str, pages_state: dict) -> None:
    if not path_value:
        return
    coverage_path = Path(path_value).expanduser().resolve()
    save_json(coverage_path, derive_coverage_summary(pages_state))


def cmd_summary(args: argparse.Namespace) -> int:
    pages_path = Path(args.pages).expanduser().resolve()
    pages_state = load_pages_state(pages_path)
    coverage = derive_coverage_summary(pages_state)
    if args.coverage:
        save_json(Path(args.coverage).expanduser().resolve(), coverage)
    coverage["pages_state"] = str(pages_path)
    if args.coverage:
        coverage["coverage_state"] = str(Path(args.coverage).expanduser().resolve())
    print(json.dumps(coverage, indent=2, ensure_ascii=False))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description="Manage clown21 structured page / function coverage state.")
    subparsers = parser.add_subparsers(dest="command", required=True)

    page = subparsers.add_parser("page", help="Create or update a page entry.")
    page.add_argument("--pages", required=True, help="Path to state/pages.json")
    page.add_argument("--coverage", default="", help="Optional state/coverage.json output path")
    page.add_argument("--target", default="", help="Optional target hint when creating a new pages state")
    page.add_argument("--page-id", default="", help="Existing page id to update")
    page.add_argument("--url", default="", help="Page URL or path")
    page.add_argument("--page-url", default="", help="Alias for --url when called from function updates")
    page.add_argument("--name", default="", help="Page display name")
    page.add_argument("--page-name", default="", help="Alias for page name")
    page.add_argument("--source", default="manual", help="Discovery source")
    page.add_argument("--module-hint", default="", help="Optional module hint")
    page.add_argument("--shape-hint", default="", help="Optional shape hint")
    page.add_argument("--visited", action="store_true", help="Mark page as visited")
    page.add_argument("--blocked", action="store_true", help="Mark page as blocked")
    page.add_argument("--reason", default="", help="Reason for visited/blocked override")
    page.set_defaults(func=cmd_page)

    function = subparsers.add_parser("function", help="Create or update a function entry under a page.")
    function.add_argument("--pages", required=True, help="Path to state/pages.json")
    function.add_argument("--coverage", default="", help="Optional state/coverage.json output path")
    function.add_argument("--target", default="", help="Optional target hint when creating a new pages state")
    function.add_argument("--page-id", default="", help="Existing page id to update")
    function.add_argument("--page-url", default="", help="Existing page URL or path")
    function.add_argument("--page-name", default="", help="Page display name when auto-creating page")
    function.add_argument("--source", default="manual", help="Discovery source when auto-creating page")
    function.add_argument("--module-hint", default="", help="Optional module hint")
    function.add_argument("--shape-hint", default="", help="Optional shape hint for auto-created page")
    function.add_argument("--func-id", default="", help="Existing function id to update")
    function.add_argument("--name", required=True, help="Function / action name")
    function.add_argument("--trigger", default="", help="button/link/form/api/route/etc.")
    function.add_argument("--feature-hint", default="", help="Optional feature hint")
    function.add_argument("--api-ref", action="append", default=[], help="Associated API ref")
    function.add_argument("--tag", action="append", default=[], help="Free-form tag")
    function.add_argument("--triggered", action="store_true", help="Mark function as triggered")
    function.add_argument("--blocked", action="store_true", help="Mark function as blocked")
    function.add_argument("--reason", default="", help="Reason for triggered/blocked override")
    function.set_defaults(func=cmd_function)

    summary = subparsers.add_parser("summary", help="Derive coverage summary from pages state.")
    summary.add_argument("--pages", required=True, help="Path to state/pages.json")
    summary.add_argument("--coverage", default="", help="Optional state/coverage.json output path")
    summary.set_defaults(func=cmd_summary)
    return parser


def main() -> int:
    parser = build_parser()
    args = parser.parse_args()
    return args.func(args)


if __name__ == "__main__":
    raise SystemExit(main())
