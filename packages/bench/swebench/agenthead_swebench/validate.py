"""Free end-to-end check of the grading path: no model, no cost.

For each instance it grades three predictions files with the official harness:
the reference (gold) patch, which must resolve; an empty patch, which must not
(the harness skips empty patches); and a patch that only adds an unrelated
file, which makes the harness run the tests and must not resolve either.
"""

from __future__ import annotations

import time
from pathlib import Path
from typing import Any, Sequence

from . import harness, predictions

NOOP_PATCH = (
    "diff --git a/AGENTHEAD_NOOP.txt b/AGENTHEAD_NOOP.txt\n"
    "new file mode 100644\n"
    "--- /dev/null\n"
    "+++ b/AGENTHEAD_NOOP.txt\n"
    "@@ -0,0 +1 @@\n"
    "+A file no test reads.\n"
)

# kind -> (what the patch is, status the harness must report)
EXPECTED = {"gold": "resolved", "empty": "empty_patch", "touch": "unresolved"}


def patch_for(kind: str, row: dict[str, Any]) -> str:
    return {"gold": row["patch"], "empty": "", "touch": NOOP_PATCH}[kind]


def run(
    home: Path, rows: Sequence[dict[str, Any]], workers: int, timeout: int, tag: str
) -> dict[str, Any]:
    out: dict[str, Any] = {"kinds": {}, "ok": True}
    for kind, expected in EXPECTED.items():
        path = home / "validate" / f"{tag}-{kind}.jsonl"
        predictions.write(
            path,
            [
                predictions.make_prediction(row["instance_id"], f"validate-{kind}", patch_for(kind, row))
                for row in rows
            ],
        )
        start = time.monotonic()
        graded = harness.grade(home, path, f"{tag}-{kind}", workers, timeout)
        seconds = round(time.monotonic() - start, 1)
        statuses = {i: entry["status"] for i, entry in graded.items()}
        wrong = {i: s for i, s in statuses.items() if s != expected}
        out["kinds"][kind] = {
            "expected": expected,
            "statuses": statuses,
            "gradeSeconds": seconds,
            "ok": not wrong,
        }
        out["ok"] = out["ok"] and not wrong
    return out
