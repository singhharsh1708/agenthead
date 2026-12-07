"""Build instance images locally and grade predictions with the official harness.

Grading is `python -m swebench.harness.run_evaluation`, unchanged. Images are
built from the SWE-bench task repo (pinned by commit) with `swebench images
build`, tagged exactly as the dataset names them, so the harness finds them
locally and never pulls. They are linux/amd64 (the task Dockerfiles pin it); on
an arm64 host, Docker runs them under emulation.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Sequence

from . import predictions as preds
from . import results as results_mod

DATASET = "SWE-bench/SWE-bench_Verified"
TASK_REPO_URL = "https://github.com/SWE-bench/swe-bench-tasks.git"
# Dockerfiles and eval scripts come from here, pinned so images are reproducible.
TASK_REPO_COMMIT = "3d07b464b7b311a0cbfb5ed5b2d8a3b96f84a33d"
IMAGE_NAMESPACE = "swebench"


def image_name(instance_id: str) -> str:
    """The tag the dataset's `image` column uses for an instance."""
    return f"{IMAGE_NAMESPACE}/sweb.eval.x86_64.{instance_id.replace('__', '_1776_')}:latest".lower()


def ensure_task_repo(home: Path, commit: str = TASK_REPO_COMMIT) -> Path:
    """The task repo at a pinned commit, fetched once (about 15 MB) and then reused."""
    path = home / "task-repo"
    if not (path / ".git").exists():
        path.mkdir(parents=True, exist_ok=True)
        for args in (
            ["init", "-q"],
            ["remote", "add", "origin", TASK_REPO_URL],
            ["fetch", "-q", "--depth", "1", "origin", commit],
            ["checkout", "-q", "FETCH_HEAD"],
        ):
            subprocess.run(["git", "-C", str(path), *args], check=True)
    head = subprocess.run(
        ["git", "-C", str(path), "rev-parse", "HEAD"], capture_output=True, text=True, check=True
    ).stdout.strip()
    if head != commit:
        raise RuntimeError(f"task repo at {path} is at {head}, expected {commit}")
    return path


def hf_env(home: Path) -> dict[str, str]:
    """Keep the dataset cache under `home`, and stay offline once it exists."""
    env = {**os.environ, "HF_HOME": str(home / "hf")}
    if (home / "hf").exists():
        env["HF_HUB_OFFLINE"] = "1"
        env["HF_DATASETS_OFFLINE"] = "1"
    return env


def _run(cmd: Sequence[str], cwd: Path, log: Path, env: dict[str, str] | None = None) -> int:
    log.parent.mkdir(parents=True, exist_ok=True)
    cwd.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8") as handle:
        handle.write(f"$ {' '.join(cmd)}\n")
        handle.flush()
        return subprocess.run(
            cmd, cwd=cwd, env=env, stdout=handle, stderr=subprocess.STDOUT
        ).returncode


def image_exists(instance_id: str) -> bool:
    return (
        subprocess.run(
            ["docker", "image", "inspect", image_name(instance_id)],
            capture_output=True,
        ).returncode
        == 0
    )


def build_images(
    home: Path, instance_ids: Sequence[str], workers: int, task_repo_commit: str = TASK_REPO_COMMIT
) -> list[dict[str, Any]]:
    """Build any missing instance image; report each as built (with seconds) or cached."""
    repo = ensure_task_repo(home, task_repo_commit)
    out = []
    for instance_id in instance_ids:
        if image_exists(instance_id):
            out.append({"instance_id": instance_id, "status": "cached", "seconds": 0.0})
            continue
        start = time.monotonic()
        code = _run(
            [sys.executable, "-c", "import sys; from swebench.cli.cli import main; sys.exit(main())",
             "images", "build", str(repo),
             "-i", instance_id, "-n", IMAGE_NAMESPACE, "-j", str(workers)],
            cwd=home / "builds",
            log=home / "builds" / f"{instance_id}.log",
        )
        ok = code == 0 and image_exists(instance_id)
        out.append(
            {"instance_id": instance_id, "status": "built", "seconds": round(time.monotonic() - start, 1)}
        )
        if not ok:
            raise RuntimeError(f"image build failed for {instance_id}; see {home / 'builds'}")
    return out


def default_workers() -> int:
    """Instances graded in parallel: 75% of cores, as the harness advises, at most 6.

    Each test run in an emulated container is heavy, and memory (about 2 GB per
    worker) bounds this on a laptop before cores do.
    """
    return max(1, min(6, int((os.cpu_count() or 4) * 0.75)))


def grade(
    home: Path,
    predictions_path: Path,
    run_id: str,
    workers: int,
    timeout: int,
    dataset: str = DATASET,
) -> dict[str, dict[str, Any]]:
    """Run the harness on a predictions file and return a status per instance."""
    submitted = preds.read(predictions_path)
    ids = [record["instance_id"] for record in submitted]
    models = {record["model_name_or_path"] for record in submitted}
    if len(models) != 1:
        raise ValueError("a predictions file must use one model_name_or_path")
    model = models.pop()
    # The harness pulls a missing image from Docker Hub: a large download of someone
    # else's x86 build. Refuse instead; `build` makes the image here.
    missing = [i for i, p in zip(ids, submitted) if p["model_patch"] and not image_exists(i)]
    if missing:
        raise RuntimeError(f"no local image for {', '.join(missing)}; run `build` first")
    run_dir = home / "runs" / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    code = _run(
        [sys.executable, "-m", "swebench.harness.run_evaluation",
         "-d", dataset, "-s", "test", "-p", str(predictions_path.resolve()),
         "-i", *ids, "-id", run_id, "--max_workers", str(workers),
         "-t", str(timeout), "--report_dir", str(run_dir)],
        cwd=run_dir,
        log=run_dir / "harness.log",
        env=hf_env(home),
    )
    report = run_dir / f"{model.replace('/', '__')}.{run_id}.json"
    if code != 0 or not report.is_file():
        raise RuntimeError(f"harness failed (exit {code}); see {run_dir / 'harness.log'}")
    return results_mod.load_run(
        report, ids, run_dir / "logs" / "run_evaluation" / run_id / model.replace("/", "__")
    )


def exec_in_image(
    instance_id: str, patch: str, argv: Sequence[str], timeout: int, scratch: Path
) -> int:
    """Apply a patch to a fresh container's /testbed, then run a command there.

    The patch is what the agent's workspace changed against the base commit, the
    same thing grading sees, so deletions and new files carry over and the image
    itself never changes. The container has no network. Output goes to this
    process's stdout and stderr.
    """
    if not image_exists(instance_id):
        raise RuntimeError(f"image {image_name(instance_id)} is not built")
    scratch.mkdir(parents=True, exist_ok=True)
    patch_file = scratch / f"{instance_id}.patch"
    patch_file.write_text(patch, encoding="utf-8")
    script = (
        "set -e; source /opt/miniconda3/bin/activate testbed; cd /testbed; "
        '[ ! -s /agent.patch ] || git -c core.fileMode=false apply --whitespace=nowarn /agent.patch; exec "$@"'
    )
    cmd = [
        "docker", "run", "--rm", "--platform", "linux/amd64", "--network", "none",
        "--user", "root", "-v", f"{patch_file.resolve()}:/agent.patch:ro",
        image_name(instance_id), "bash", "-c", script, "bash", *argv,
    ]
    try:
        return subprocess.run(cmd, timeout=timeout).returncode
    except subprocess.TimeoutExpired:
        return 124
    finally:
        patch_file.unlink(missing_ok=True)


def clean_run(home: Path, run_id: str) -> None:
    shutil.rmtree(home / "runs" / run_id, ignore_errors=True)
