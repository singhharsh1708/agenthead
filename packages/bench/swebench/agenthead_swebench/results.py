"""Read what the official harness wrote and reduce it to one status per instance.

The harness writes a run report (`<model>.<run_id>.json`, schema_version 2) with
lists of resolved, unresolved, empty-patch and error ids, and one
`report.json` per instance under logs/run_evaluation/<run_id>/<model>/<id>/.
Only the harness decides resolved; nothing here re-derives it from test output.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, Mapping, Sequence

# resolved is the only passing status; the rest all count as unresolved.
STATUSES = ("resolved", "unresolved", "empty_patch", "error")


def classify(report: Mapping[str, Any], submitted: Sequence[str]) -> dict[str, dict[str, Any]]:
    """Status of every submitted instance from a harness run report."""
    if report.get("schema_version") != 2:
        raise ValueError(f"unsupported harness report schema {report.get('schema_version')!r}")
    sets = {
        "resolved": set(report.get("resolved_ids", [])),
        "unresolved": set(report.get("unresolved_ids", [])),
        "empty_patch": set(report.get("empty_patch_ids", [])),
        "error": set(report.get("error_ids", [])),
    }
    infra = set(report.get("infra_failure_ids", []))
    reasons = report.get("failure_reasons", {})
    out: dict[str, dict[str, Any]] = {}
    for instance_id in submitted:
        hits = [status for status in STATUSES if instance_id in sets[status]]
        if len(hits) > 1:
            raise ValueError(f"{instance_id} is in more than one outcome list: {hits}")
        # An instance the harness never mentions did not run; it must not pass.
        status = hits[0] if hits else "error"
        entry: dict[str, Any] = {
            "status": status,
            "resolved": status == "resolved",
        }
        if not hits:
            entry["reason"] = "not in the harness report"
        if instance_id in infra:
            entry["infra_failure"] = True
        if instance_id in reasons:
            entry["reason"] = reasons[instance_id]
        out[instance_id] = entry
    return out


def instance_detail(path: Path, instance_id: str) -> dict[str, Any]:
    """Counts from one per-instance report.json; empty when it is missing."""
    if not path.is_file():
        return {}
    try:
        record = json.loads(path.read_text(encoding="utf-8"))[instance_id]
    except (ValueError, KeyError, TypeError):
        return {}
    status = record.get("tests_status") or {}
    detail: dict[str, Any] = {
        "patch_applied": bool(record.get("patch_successfully_applied")),
    }
    for key in ("FAIL_TO_PASS", "PASS_TO_PASS"):
        group = status.get(key) or {}
        detail[key] = {
            "passed": len(group.get("success", [])),
            "failed": len(group.get("failure", [])),
        }
    return detail


def load_run(
    report_path: Path,
    submitted: Sequence[str],
    instance_log_dir: Path | None = None,
) -> dict[str, dict[str, Any]]:
    """Statuses plus per-instance counts. instance_log_dir is logs/run_evaluation/<run>/<model>."""
    results = classify(json.loads(report_path.read_text(encoding="utf-8")), submitted)
    if instance_log_dir is not None:
        for instance_id, entry in results.items():
            entry.update(
                instance_detail(instance_log_dir / instance_id / "report.json", instance_id)
            )
    return results


def summarize(results: Mapping[str, Mapping[str, Any]]) -> dict[str, int]:
    counts = {status: 0 for status in STATUSES}
    for entry in results.values():
        counts[entry["status"]] += 1
    counts["total"] = len(results)
    return counts
