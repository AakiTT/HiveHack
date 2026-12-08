#!/usr/bin/env python3
"""Classify a response without mistaking routing or validation errors for auth bypass."""
from __future__ import annotations

import argparse
import json
from pathlib import Path


AUTH_MARKERS = ("401", "403", "unauthorized", "forbidden", "认证失败", "未登录", "请先登录")
ROUTE_MARKERS = ("failed to convert", "numberformatexception", "no handler", "not found", "404")
METHOD_MARKERS = ("method not supported", "request method", "405")
VALIDATION_MARKERS = ("用户不存在", "已删除", "参数错误", "不能为空", "不允许操作", "validation", "invalid")
SUCCESS_MARKERS = ("操作成功", '"code":200', '"code": 200', '"success":true', '"success": true')


def classify(status: int, body: str) -> str:
    lowered = body.lower()
    if status in {401, 403} or any(marker.lower() in lowered for marker in AUTH_MARKERS):
        return "auth-denied"
    if status == 404 or any(marker in lowered for marker in ROUTE_MARKERS):
        return "route-error"
    if status == 405 or any(marker in lowered for marker in METHOD_MARKERS):
        return "method-rejected"
    if status >= 500 or any(marker in lowered for marker in VALIDATION_MARKERS):
        return "validation-or-server-error"
    if any(marker in lowered for marker in SUCCESS_MARKERS):
        return "business-success"
    return "unknown"


def main() -> int:
    parser = argparse.ArgumentParser(description="Classify a candidate authorization response before promoting a finding.")
    parser.add_argument("--status", type=int, required=True)
    parser.add_argument("--body-file", required=True)
    parser.add_argument("--operation", choices=["read", "write", "state-change", "delete", "reset", "export"], required=True)
    parser.add_argument("--actor-scope", choices=["unauth", "self", "cross-user", "unknown"], default="unknown")
    parser.add_argument("--cross-object", choices=["yes", "no", "unknown"], default="unknown")
    parser.add_argument("--before-after-evidence", choices=["yes", "no", "unknown"], default="unknown")
    args = parser.parse_args()

    body_path = Path(args.body_file).expanduser().resolve()
    body = body_path.read_text(encoding="utf-8", errors="replace")
    response_class = classify(args.status, body)
    boundary_broken = response_class == "business-success" and args.actor_scope in {"unauth", "cross-user"}
    mutation = args.operation in {"write", "state-change", "delete", "reset"}
    impact_confirmed = boundary_broken and (
        (mutation and args.before_after_evidence == "yes")
        or (args.operation in {"read", "export"} and args.cross_object == "yes")
    )
    if response_class in {"route-error", "method-rejected", "validation-or-server-error", "auth-denied"}:
        disposition = "observation"
    elif impact_confirmed:
        disposition = "impact-confirmed"
    elif boundary_broken:
        disposition = "primitive-confirmed"
    else:
        disposition = "lead"
    result = {
        "response_class": response_class,
        "endpoint_reached": args.status > 0,
        "boundary_broken": boundary_broken,
        "impact_confirmed": impact_confirmed,
        "disposition": disposition,
        "reason": "A non-401 response is not authorization evidence unless a real business success crosses the stated boundary.",
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if disposition in {"primitive-confirmed", "impact-confirmed"} else 1


if __name__ == "__main__":
    raise SystemExit(main())
