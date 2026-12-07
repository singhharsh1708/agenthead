"""SWE-bench Verified, split so that no answer is on disk while agents run.

Two kinds of data, kept apart:

* The *public* file, `home/public/instances.jsonl`: instance id, repo, base commit,
  version, difficulty, issue text, environment commit and image name. The whole
  run phase reads only this. No patch, no tests, no hints.
* The *full* dataset, with gold patches and FAIL_TO_PASS / PASS_TO_PASS, which is
  needed only to grade (and for the no-model validation agents). It is fetched
  into a temporary directory, used, and deleted (see `full_dataset`). It is 6 MB,
  so fetching it again costs little. Nothing in `home` keeps a copy.
"""

from __future__ import annotations

import contextlib
import hashlib
import json
import os
import shutil
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any, Iterator

# The current dataset: the one the swebench 5.x harness grades. The older
# princeton-nlp/SWE-bench_Verified copy (same 500 instances, frozen in
# February 2025) lacks the image, eval_script and log_parser columns.
DATASET = "SWE-bench/SWE-bench_Verified"
DATASET_REVISION = "78f471bf655a3137b2e8a75af1501690ec009ec3"

# What an agent may see.
PUBLIC_FIELDS = (
    "instance_id",
    "repo",
    "base_commit",
    "version",
    "difficulty",
    "problem_statement",
    "environment_setup_commit",
    "image",
)
# Answers. Never written under `home`.
PRIVATE_FIELDS = ("patch", "test_patch", "FAIL_TO_PASS", "PASS_TO_PASS", "hints_text", "eval_script")

_FETCH = """
import json, sys
from datasets import load_dataset
rows = [dict(r) for r in load_dataset(sys.argv[1], split="test", revision=sys.argv[2])]
with open(sys.argv[3], "w", encoding="utf-8") as out:
    for row in sorted(rows, key=lambda r: r["instance_id"]):
        out.write(json.dumps(row, ensure_ascii=False) + "\\n")
"""


def public_path(home: Path) -> Path:
    return home / "public" / "instances.jsonl"


def meta_path(home: Path) -> Path:
    return home / "public" / "meta.json"


def fetch_full(dest: Path, scratch: Path, dataset: str = DATASET, revision: str = DATASET_REVISION) -> None:
    """Download the full dataset to `dest`. The Hugging Face cache lives in `scratch`."""
    env = {**os.environ, "HF_HOME": str(scratch / "hf")}
    env.pop("HF_HUB_OFFLINE", None)
    env.pop("HF_DATASETS_OFFLINE", None)
    subprocess.run(
        [sys.executable, "-c", _FETCH, dataset, revision, str(dest)],
        check=True,
        env=env,
        stdout=sys.stderr,
    )


@contextlib.contextmanager
def full_dataset(canary: str | None = None) -> Iterator[Path]:
    """The full dataset as a JSONL file that exists only inside the `with` block.

    Outside the bench cache, owner-only, removed on exit even on error. Each row
    carries the canary, so a copy that escapes can be recognised.
    """
    scratch = Path(tempfile.mkdtemp(prefix="agenthead-swebench-grading-"))
    scratch.chmod(0o700)
    try:
        raw = scratch / "raw.jsonl"
        fetch_full(raw, scratch)
        out = scratch / "verified.jsonl"
        with raw.open(encoding="utf-8") as src, out.open("w", encoding="utf-8") as dst:
            for line in src:
                row = json.loads(line)
                if canary:
                    row["agenthead_canary"] = canary
                dst.write(json.dumps(row, ensure_ascii=False) + "\n")
        raw.unlink()
        shutil.rmtree(scratch / "hf", ignore_errors=True)
        yield out
    finally:
        shutil.rmtree(scratch, ignore_errors=True)


def strip(row: dict[str, Any]) -> dict[str, Any]:
    return {key: row[key] for key in PUBLIC_FIELDS}


def ensure_public(home: Path) -> None:
    """Write the public file once, from a temporary full download."""
    if public_path(home).is_file():
        return
    with full_dataset() as path:
        raw = path.read_bytes()
        rows = [json.loads(line) for line in raw.decode("utf-8").splitlines()]
    public_path(home).parent.mkdir(parents=True, exist_ok=True)
    tmp = public_path(home).with_suffix(".tmp")
    with tmp.open("w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(strip(row), ensure_ascii=False) + "\n")
    tmp.replace(public_path(home))
    meta_path(home).write_text(
        json.dumps(
            {
                "dataset": DATASET,
                "revision": DATASET_REVISION,
                "instances": len(rows),
                "fullSha256": hashlib.sha256(raw).hexdigest(),
            },
            indent=2,
        )
        + "\n"
    )


def load(home: Path) -> list[dict[str, Any]]:
    """The public rows. This is all the run phase reads."""
    ensure_public(home)
    return [json.loads(line) for line in public_path(home).read_text(encoding="utf-8").splitlines()]


def meta(home: Path) -> dict[str, Any]:
    ensure_public(home)
    return json.loads(meta_path(home).read_text())


def gold_patches(ids: list[str]) -> dict[str, str]:
    """Reference patches for the no-model validation agents, from a temporary download."""
    with full_dataset() as path:
        rows = {r["instance_id"]: r for r in map(json.loads, path.read_text(encoding="utf-8").splitlines())}
    missing = [i for i in ids if i not in rows]
    if missing:
        raise ValueError(f"unknown instance ids: {', '.join(missing)}")
    return {i: rows[i]["patch"] for i in ids}
