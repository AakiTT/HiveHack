#!/usr/bin/env python3
from __future__ import annotations

import argparse
import hashlib
import json
from pathlib import Path

from portable_path import resolve_portable_path


VALIDATED_CATEGORIES = {"idor", "user-enumeration"}
REQUIRES_VALIDATOR_STATUSES = {"lead", "primitive-confirmed", "conditional-impact", "impact-confirmed"}
PROOF_ROLES = {"baseline", "variant", "negative"}


def load_jsonl(path: Path) -> list[dict]:
    if not path.is_file():
        return []
    return [json.loads(line) for line in path.read_text(encoding="utf-8-sig").splitlines() if line.strip()]


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def artifact_for(entry: dict, run_dir: Path) -> tuple[Path | None, str]:
    text = str(entry.get("artifact_path", "")).strip()
    if not text:
        return None, "artifact_path is missing"
    path = resolve_portable_path(text, base=run_dir)
    evidence_root = (run_dir / "evidence").resolve()
    if not path or not path.is_file():
        return None, f"artifact does not exist: {text}"
    try:
        path.relative_to(evidence_root)
    except ValueError:
        return None, "artifact is outside the run evidence directory"
    expected = str(entry.get("artifact_sha256", "")).lower().strip()
    actual = sha256_file(path)
    if not expected:
        return None, "artifact_sha256 is missing"
    if expected != actual:
        return None, "artifact_sha256 does not match the referenced traffic artifact"
    return path, ""


def validate_common_triplet(finding: dict, run_dir: Path) -> tuple[list[str], dict[str, dict], list[str]]:
    blockers: list[str] = []
    proof = finding.get("proof") or {}
    entries: dict[str, dict] = {}
    hashes: list[str] = []
    for role in sorted(PROOF_ROLES):
        entry = proof.get(role)
        if not isinstance(entry, dict):
            blockers.append(f"proof.{role} is missing")
            continue
        entries[role] = entry
        _, error = artifact_for(entry, run_dir)
        if error:
            blockers.append(f"proof.{role}: {error}")
        hashes.append(str(entry.get("artifact_sha256", "")).lower().strip())
        for field in (
            "evidence_id",
            "actor_id",
            "method",
            "endpoint_template",
            "object_id",
            "request_fingerprint_without_object",
            "response_status",
            "object_exists",
        ):
            if entry.get(field) in (None, ""):
                blockers.append(f"proof.{role}.{field} is missing")

    if len(entries) != 3:
        return blockers, entries, hashes
    actors = {str(entry.get("actor_id")) for entry in entries.values()}
    if len(actors) != 1:
        blockers.append("baseline, variant, and negative must use the same actor")
    methods = {str(entry.get("method", "")).upper() for entry in entries.values()}
    endpoints = {str(entry.get("endpoint_template", "")) for entry in entries.values()}
    fingerprints = {str(entry.get("request_fingerprint_without_object", "")) for entry in entries.values()}
    if len(methods) != 1 or len(endpoints) != 1 or len(fingerprints) != 1:
        blockers.append("the triplet must change only the object identifier")
    object_ids = {str(entry.get("object_id", "")) for entry in entries.values()}
    if len(object_ids) != 3:
        blockers.append("baseline, variant, and negative require three distinct object identifiers")
    if any(not value for value in hashes) or len(set(hashes)) != 3:
        blockers.append("baseline, variant, and negative require three distinct evidence hashes")
    return blockers, entries, hashes


def validate_idor(finding: dict, run_dir: Path) -> tuple[str, list[str], list[str]]:
    blockers, entries, hashes = validate_common_triplet(finding, run_dir)
    if len(entries) != 3:
        return "idor", blockers, hashes
    baseline, variant, negative = entries["baseline"], entries["variant"], entries["negative"]
    actor = str(baseline.get("actor_id", ""))
    if str(baseline.get("owner_actor_id", "")) != actor:
        blockers.append("baseline object must be owned by actor A")
    if not str(variant.get("owner_actor_id", "")) or str(variant.get("owner_actor_id")) == actor:
        blockers.append("variant object must be proven to belong to a different actor")
    if baseline.get("object_exists") is not True or variant.get("object_exists") is not True:
        blockers.append("baseline and variant objects must both exist")
    if negative.get("object_exists") is not False:
        blockers.append("negative object must be proven not to exist")
    variant_status = int(variant.get("response_status", 0) or 0)
    if not 200 <= variant_status < 300:
        blockers.append("variant did not return a successful response")
    if not bool(variant.get("unauthorized_data")) and not bool(variant.get("state_changed")):
        blockers.append("variant proves no unauthorized data access or unauthorized state change")
    if bool(negative.get("unauthorized_data")) or bool(negative.get("state_changed")):
        blockers.append("negative control unexpectedly reports security impact")

    classification = "idor"
    if blockers and variant_status in range(200, 300) and not variant.get("unauthorized_data") and not variant.get("state_changed"):
        classification = "user-enumeration"
    return classification, blockers, hashes


def validate_user_enumeration(finding: dict, run_dir: Path) -> tuple[str, list[str], list[str]]:
    blockers, entries, hashes = validate_common_triplet(finding, run_dir)
    if len(entries) != 3:
        return "user-enumeration", blockers, hashes
    baseline, variant, negative = entries["baseline"], entries["variant"], entries["negative"]
    if baseline.get("object_exists") is not True or variant.get("object_exists") is not True:
        blockers.append("baseline and variant must reference known existing users")
    if negative.get("object_exists") is not False:
        blockers.append("negative must reference a non-existent user")
    existing_statuses = {int(baseline.get("response_status", 0)), int(variant.get("response_status", 0))}
    negative_status = int(negative.get("response_status", 0))
    if negative_status in existing_statuses:
        blockers.append("responses do not expose a stable user-existence difference")
    if any(bool(entry.get("unauthorized_data")) or bool(entry.get("state_changed")) for entry in entries.values()):
        blockers.append("proof contains unauthorized impact and should be reviewed under an authorization validator")
    return "user-enumeration", blockers, hashes


def validate_findings(rows: list[dict], run_dir: Path) -> dict:
    results: list[dict] = []
    hash_owners: dict[str, set[str]] = {}
    for row in rows:
        finding_id = str(row.get("id", "")).strip() or "unknown"
        category = str(row.get("category") or row.get("signal") or "").strip().lower()
        status = str(row.get("finding_status", "")).strip().lower()
        blockers: list[str] = []
        classification = category
        hashes: list[str] = []
        if status in REQUIRES_VALIDATOR_STATUSES and category not in VALIDATED_CATEGORIES:
            blockers.append(f"no deterministic validator is registered for category={category or '(empty)'}")
        elif category == "idor":
            classification, blockers, hashes = validate_idor(row, run_dir)
        elif category == "user-enumeration":
            classification, blockers, hashes = validate_user_enumeration(row, run_dir)
        for digest in {item for item in hashes if item}:
            hash_owners.setdefault(digest, set()).add(finding_id)
        results.append(
            {
                "finding_id": finding_id,
                "claimed_category": category,
                "validated_category": classification,
                "verdict": "pass" if not blockers and classification == category else "reject",
                "blockers": blockers + ([f"claim must be downgraded/reclassified as {classification}"] if classification != category else []),
                "evidence_hashes": sorted({item for item in hashes if item}),
            }
        )

    reused = {digest: owners for digest, owners in hash_owners.items() if len(owners) > 1}
    if reused:
        for result in results:
            collisions = [digest for digest in result["evidence_hashes"] if digest in reused]
            if collisions:
                result["verdict"] = "reject"
                result["blockers"].append("evidence hash is reused by unrelated findings: " + ", ".join(collisions))
    return {
        "schema_version": "clown21-finding-validator-v1",
        "verdict": "pass" if all(item["verdict"] == "pass" for item in results) else "reject",
        "results": results,
        "reused_evidence_hashes": {key: sorted(value) for key, value in reused.items()},
    }


def main() -> int:
    parser = argparse.ArgumentParser(description="Deterministically validate clown21 finding proof contracts.")
    parser.add_argument("--findings", required=True)
    parser.add_argument("--run-dir", required=True)
    parser.add_argument("--output", required=True)
    args = parser.parse_args()
    findings_path = Path(args.findings).expanduser().resolve()
    result = validate_findings(load_jsonl(findings_path), Path(args.run_dir).expanduser().resolve())
    output = Path(args.output).expanduser().resolve()
    output.parent.mkdir(parents=True, exist_ok=True)
    output.write_text(json.dumps(result, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result["verdict"] == "pass" else 1


if __name__ == "__main__":
    raise SystemExit(main())
