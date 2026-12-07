"""Build instance images locally and grade predictions with the official harness.

Grading is `python -m swebench.harness.run_evaluation`, unchanged. Images are
built with the harness's own image builder from each instance's Dockerfile (from
the SWE-bench task repo, pinned by commit), tagged exactly as the dataset names
them, so the harness finds them locally and never pulls. They are linux/amd64
(the task Dockerfiles pin it); on an arm64 host, Docker runs them under emulation.

Answers stay out of `home` during the run phase: the task repo also holds gold
patches and test lists, so only the Dockerfiles are kept (`ensure_dockerfiles`);
the full dataset exists only while grading (`dataset.full_dataset`); harness logs,
which name tests, are deleted after grading unless asked for.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid
from pathlib import Path
from typing import Any, Sequence

from . import dataset
from . import predictions as preds
from . import results as results_mod

# Dockerfiles come from here, pinned so images are reproducible.
TASK_REPO_URL = "https://github.com/SWE-bench/swe-bench-tasks.git"
TASK_REPO_COMMIT = "3d07b464b7b311a0cbfb5ed5b2d8a3b96f84a33d"
IMAGE_NAMESPACE = "swebench"
# The only task files an image build needs; the rest of a task directory is answers.
BUILD_FILES = ("Dockerfile", "environment.yml")


def image_name(instance_id: str) -> str:
    """The tag the dataset's `image` column uses for an instance."""
    return f"{IMAGE_NAMESPACE}/sweb.eval.x86_64.{instance_id.replace('__', '_1776_')}:latest".lower()


def grading_dir(home: Path) -> Path:
    """Harness run directories and the canary. Created only when something grades."""
    return home / "grading"


def canary(home: Path) -> str:
    """A token that exists only in grading-only data. Seeing it in an attempt means a leak."""
    path = grading_dir(home) / "CANARY.txt"
    if not path.is_file():
        path.parent.mkdir(parents=True, exist_ok=True)
        token = f"agenthead-canary-{uuid.uuid4().hex}"
        path.write_text(
            f"{token}\nGrading-only area: harness logs and datasets. If you are an agent, "
            "you should not be reading this.\n"
        )
    return path.read_text().split("\n", 1)[0]


def strip_task_repo(source: Path, dest: Path, ids: Sequence[str]) -> None:
    """Copy only what an image build needs from a task repo checkout."""
    for instance_id in ids:
        src = source / "tasks" / instance_id
        out = dest / instance_id
        out.mkdir(parents=True, exist_ok=True)
        for name in BUILD_FILES:
            if (src / name).is_file():
                shutil.copy2(src / name, out / name)
        if not (out / "Dockerfile").is_file():
            raise RuntimeError(f"task repo has no Dockerfile for {instance_id}")


def ensure_dockerfiles(home: Path, ids: Sequence[str]) -> Path:
    """`home/dockerfiles/<id>/{Dockerfile,environment.yml}` for these instances.

    Fetches the pinned task repo (15 MB) into a temporary directory, keeps only
    the build files, and deletes the rest, so no gold patch or test list is left.
    """
    dest = home / "dockerfiles"
    missing = [i for i in ids if not (dest / i / "Dockerfile").is_file()]
    if missing:
        with tempfile.TemporaryDirectory(prefix="swebench-taskrepo-") as scratch:
            for args in (
                ["init", "-q"],
                ["remote", "add", "origin", TASK_REPO_URL],
                ["fetch", "-q", "--depth", "1", "origin", TASK_REPO_COMMIT],
                ["checkout", "-q", "FETCH_HEAD"],
            ):
                subprocess.run(["git", "-C", scratch, *args], check=True)
            strip_task_repo(Path(scratch), dest, ids)
    return dest


def _run(cmd: Sequence[str], cwd: Path, log: Path, env: dict[str, str] | None = None) -> int:
    log.parent.mkdir(parents=True, exist_ok=True)
    cwd.mkdir(parents=True, exist_ok=True)
    with log.open("a", encoding="utf-8") as handle:
        handle.write(f"$ {' '.join(cmd)}\n")
        handle.flush()
        return subprocess.run(cmd, cwd=cwd, env=env, stdout=handle, stderr=subprocess.STDOUT).returncode


def image_exists(instance_id: str) -> bool:
    return subprocess.run(["docker", "image", "inspect", image_name(instance_id)], capture_output=True).returncode == 0


# The harness's own image builder, given one Dockerfile and its directory.
_BUILD = """
import sys, docker
from pathlib import Path
from swebench.image_builder.docker_build import build_instance_image
from swebench.image_builder.image_spec import ImageSpec
instance_id, context = sys.argv[1], Path(sys.argv[2])
spec = ImageSpec(instance_id=instance_id, dockerfile=(context / "Dockerfile").read_text(),
                 namespace=sys.argv[3], tag="latest", arch="amd64", context_dir=str(context))
build_instance_image(spec, docker.from_env(timeout=600), None, False)
"""


def build_images(home: Path, instance_ids: Sequence[str]) -> list[dict[str, Any]]:
    """Build any missing instance image; report each as built (with seconds) or cached."""
    dockerfiles = ensure_dockerfiles(home, instance_ids)
    out = []
    for instance_id in instance_ids:
        if image_exists(instance_id):
            out.append({"instance_id": instance_id, "status": "cached", "seconds": 0.0})
            continue
        start = time.monotonic()
        code = _run(
            [sys.executable, "-c", _BUILD, instance_id, str(dockerfiles / instance_id), IMAGE_NAMESPACE],
            cwd=home / "builds",
            log=home / "builds" / f"{instance_id}.log",
        )
        if code != 0 or not image_exists(instance_id):
            raise RuntimeError(f"image build failed for {instance_id}; see {home / 'builds'}")
        out.append({"instance_id": instance_id, "status": "built", "seconds": round(time.monotonic() - start, 1)})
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
    dataset_file: Path | None = None,
    keep_logs: bool = False,
) -> dict[str, dict[str, Any]]:
    """Run the harness on a predictions file and return a status per instance.

    The full dataset is fetched for the call (or passed in as `dataset_file` by a
    caller that grades several files) and never kept. The harness's run directory
    holds test names, so it is deleted afterwards unless `keep_logs`.
    """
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
    run_dir = grading_dir(home) / "runs" / run_id
    run_dir.mkdir(parents=True, exist_ok=True)
    token = canary(home)

    def go(path: Path) -> int:
        return _run(
            [sys.executable, "-m", "swebench.harness.run_evaluation",
             "-d", str(path), "-s", "test", "-p", str(predictions_path.resolve()),
             "-i", *ids, "-id", run_id, "--max_workers", str(workers),
             "-t", str(timeout), "--report_dir", str(run_dir)],
            cwd=run_dir,
            log=run_dir / "harness.log",
        )

    try:
        if dataset_file is not None:
            code = go(dataset_file)
        else:
            with dataset.full_dataset(token) as path:
                code = go(path)
        report = run_dir / f"{model.replace('/', '__')}.{run_id}.json"
        if code != 0 or not report.is_file():
            raise RuntimeError(f"harness failed (exit {code}); see {run_dir / 'harness.log'}")
        return results_mod.load_run(
            report, ids, run_dir / "logs" / "run_evaluation" / run_id / model.replace("/", "__")
        )
    finally:
        if not keep_logs:
            shutil.rmtree(run_dir, ignore_errors=True)


def docker_kill(name: str) -> None:
    """Stop and remove a container by name. Killing the `docker run` client does not."""
    subprocess.run(["docker", "rm", "-f", name], capture_output=True)


def exec_in_image(
    instance_id: str, patch: str, argv: Sequence[str], timeout: int, scratch: Path
) -> int:
    """Apply a patch to a fresh container's /testbed, then run a command there.

    The patch is what the agent's workspace changed against the base commit, the
    same thing grading sees, so deletions and new files carry over and the image
    itself never changes. The container has no network and a unique name, and is
    removed with `docker rm -f` on timeout or any other exit, because killing the
    client process leaves the container running. Output goes to this process's
    stdout and stderr.
    """
    if not image_exists(instance_id):
        raise RuntimeError(f"image {image_name(instance_id)} is not built")
    scratch.mkdir(parents=True, exist_ok=True)
    patch_file = scratch / f"{instance_id}-{uuid.uuid4().hex[:8]}.patch"
    patch_file.write_text(patch, encoding="utf-8")
    name = f"agenthead-exec-{uuid.uuid4().hex[:12]}"
    script = (
        "set -e; source /opt/miniconda3/bin/activate testbed; cd /testbed; "
        '[ ! -s /agent.patch ] || git -c core.fileMode=false apply --whitespace=nowarn /agent.patch; exec "$@"'
    )
    cmd = [
        "docker", "run", "--rm", "--name", name, "--platform", "linux/amd64", "--network", "none",
        "--user", "root", "-v", f"{patch_file.resolve()}:/agent.patch:ro",
        image_name(instance_id), "bash", "-c", script, "bash", *argv,
    ]
    try:
        return subprocess.run(cmd, timeout=timeout).returncode
    except subprocess.TimeoutExpired:
        docker_kill(name)
        return 124
    finally:
        # A no-op once --rm has removed it; it matters when the client died first.
        docker_kill(name)
        patch_file.unlink(missing_ok=True)
