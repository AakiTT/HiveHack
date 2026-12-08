#!/usr/bin/env python3
"""Turn discovered modules into low-noise, non-executing test candidates."""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timezone
from pathlib import Path


PLAYBOOK = {
    "file-flow": ("browser-observe", "Map upload, preview, storage, and download as one feature chain before any validation."),
    "export-flow": ("browser-observe", "Observe export creation, ownership, and download flow with one normal object."),
    "login-gateway": ("browser-observe", "Capture the normal redirect and state transition without submitting credentials."),
    "admin-control-plane": ("browser-observe", "Map visible role boundaries and dangerous actions; do not infer bypass from route names."),
    "list-detail-crud": ("browser-observe", "Capture one normal list-to-detail flow and identify the object key."),
    "authenticated-workflow": ("workflow-baseline", "Capture one normal identity -> object -> state transition and its before/after evidence before testing a single boundary."),
    "approval-workflow": ("workflow-baseline", "Capture one owned approval transition and record actor, object, state, and cleanup path before any differential validation."),
    "async-job": ("job-lifecycle-baseline", "Create or observe one benign owned job, then map creation, status, result, retry, cancel, and ownership as one lifecycle."),
    "integration-flow": ("integration-boundary-baseline", "Trace one normal request through callback, worker, notification, or import/export result; preserve the trust and ownership boundary."),
    "runtime-protocol": ("runtime-protocol-trace", "Map one real user action to its REST, GraphQL, WebSocket, or SSE messages before treating static endpoints as reachable."),
    "navigation": ("browser-observe", "Observe the destination and classify the feature before deeper testing."),
}


def now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def main() -> int:
    parser = argparse.ArgumentParser(description="Create a bounded module-by-module test queue; it never sends a request.")
    parser.add_argument("--modules", required=True, help="state/module_inventory.json")
    parser.add_argument("--output", required=True, help="state/test_plan.json")
    parser.add_argument("--limit", type=int, default=12, help="Maximum pending actions")
    args = parser.parse_args()
    inventory = json.loads(Path(args.modules).expanduser().resolve().read_text(encoding="utf-8"))
    actions = []
    for module in inventory.get("modules") or []:
        if module.get("status") != "discovered" or module.get("kind") == "asset":
            continue
        probe_kind, hypothesis = PLAYBOOK.get(module.get("shape"), PLAYBOOK["navigation"])
        actions.append({
            "id": f"plan-{len(actions) + 1:04d}",
            "module_id": module["id"],
            "module_name": module["name"],
            "target": module.get("url", ""),
            "method": module.get("method", "GET"),
            "probe_kind": probe_kind,
            "action_tool": "http_request",
            "phase": "discover",
            "status": "pending-observation",
            "hypothesis": hypothesis,
            "required_before_execution": ["record hypothesis and decision signal", "capture one normal baseline for this module", "define the single variable and negative control"],
            "evidence": module.get("evidence") or [],
        })
        if len(actions) >= max(1, args.limit):
            break
    payload = {"schema_version": "clown21-test-plan-v1", "generated_at": now(), "actions": actions}
    output = Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(output), "pending_actions": len(actions)}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
