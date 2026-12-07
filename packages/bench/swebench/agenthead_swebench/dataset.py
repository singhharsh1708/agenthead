"""Load SWE-bench Verified once and keep a local JSONL snapshot.

The first call downloads the dataset through `datasets` into `home/hf`; every
later call reads `home/verified.jsonl` and needs neither network nor `datasets`.
"""

from __future__ import annotations

import hashlib
import json
import os
from pathlib import Path
from typing import Any

# The current dataset: the one the swebench 5.x harness grades. The older
# princeton-nlp/SWE-bench_Verified copy (same 500 instances, frozen in
# February 2025) lacks the image, eval_script and log_parser columns.
DATASET = "SWE-bench/SWE-bench_Verified"

# What an agent may see. Never the gold patch, the tests or the hints.
PUBLIC_FIELDS = ("instance_id", "repo", "base_commit", "version", "difficulty", "problem_statement")
PRIVATE_FIELDS = ("patch", "test_patch", "FAIL_TO_PASS", "PASS_TO_PASS")


def snapshot_path(home: Path) -> Path:
    return home / "verified.jsonl"


def load(home: Path, dataset: str = DATASET) -> list[dict[str, Any]]:
    snapshot = snapshot_path(home)
    if not snapshot.is_file():
        home.mkdir(parents=True, exist_ok=True)
        os.environ.setdefault("HF_HOME", str(home / "hf"))
        from datasets import load_dataset  # imported here so offline use needs no deps

        rows = [dict(row) for row in load_dataset(dataset, split="test")]
        tmp = snapshot.with_suffix(".tmp")
        with tmp.open("w", encoding="utf-8") as handle:
            for row in sorted(rows, key=lambda r: r["instance_id"]):
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        tmp.replace(snapshot)
    return [json.loads(line) for line in snapshot.read_text(encoding="utf-8").splitlines()]


def digest(home: Path) -> str:
    """SHA-256 of the snapshot, to record which data a run used."""
    return hashlib.sha256(snapshot_path(home).read_bytes()).hexdigest()


def public_view(row: dict[str, Any]) -> dict[str, Any]:
    return {key: row[key] for key in PUBLIC_FIELDS}


def private_view(row: dict[str, Any]) -> dict[str, Any]:
    return {**public_view(row), **{key: row[key] for key in PRIVATE_FIELDS}}
