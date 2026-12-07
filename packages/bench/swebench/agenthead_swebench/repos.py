"""Checkouts for agents, and patch collection afterwards.

Nothing here keeps repository history. An instance's base commit is fetched on
its own (`git fetch --depth 1 <commit>`) into a temporary git directory, its
files are exported to `home/pristine/<id>`, and the git directory is deleted.
The fix commit is never fetched, and no `.git` is left anywhere an agent could
look. The pristine export is also the reference for the patch an agent made.
"""

from __future__ import annotations

import os
import shutil
import subprocess
import tempfile
from pathlib import Path

# Never part of a submitted patch, whatever an agent or its tools left behind.
JUNK = (
    "**/__pycache__/**",
    "**/*.pyc",
    "**/.pytest_cache/**",
    "**/.mypy_cache/**",
    "**/.hypothesis/**",
    "**/*.egg-info/**",
    "**/.eggs/**",
    ".agenthead/**",
)

_GIT = ["git", "-c", "core.hooksPath=/dev/null", "-c", "gc.auto=0", "-c", "maintenance.auto=false"]


def git(*args: str, cwd: Path | None = None, env: dict[str, str] | None = None) -> str:
    result = subprocess.run(
        [*_GIT, *args],
        cwd=cwd,
        env={**os.environ, "GIT_TERMINAL_PROMPT": "0", **(env or {})},
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if result.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} failed: {result.stderr.strip()}")
    return result.stdout


def remote_url(repo: str) -> str:
    """Where to fetch from. AGENTHEAD_SWEBENCH_REMOTE is a template with {repo}, for tests."""
    return os.environ.get("AGENTHEAD_SWEBENCH_REMOTE", "https://github.com/{repo}.git").format(repo=repo)


def export_base(repo: str, commit: str, dest: Path) -> None:
    """Files of `commit` in `dest`, fetched alone. No history, no git directory remains."""
    with tempfile.TemporaryDirectory(prefix="swebench-fetch-") as scratch:
        gitdir = Path(scratch) / "g"
        git("init", "-q", "--bare", str(gitdir))
        git("--git-dir", str(gitdir), "fetch", "-q", "--depth", "1", remote_url(repo), commit)
        dest.mkdir(parents=True)
        git("--git-dir", str(gitdir), "--work-tree", str(dest), "checkout", "-q", "-f", "FETCH_HEAD", cwd=dest)
    if (dest / ".git").exists():
        raise RuntimeError(f"{dest} has a .git after export")


def symlink_paths(root: Path) -> list[str]:
    """Relative paths of symbolic links under root.

    The benchmark runner copies fixtures with links followed, so an agent's
    workspace holds regular files there. Those must not show up as changes.
    """
    found = []
    for directory, dirs, files in os.walk(root):
        for name in [*dirs, *files]:
            path = Path(directory) / name
            if path.is_symlink():
                found.append(str(path.relative_to(root)).replace(os.sep, "/"))
    return sorted(found)


def run_root() -> Path:
    """Where the instance in progress lives: an owner-only directory outside the cache.

    AGENTHEAD_SWEBENCH_RUN_ROOT overrides it, for tests.
    """
    override = os.environ.get("AGENTHEAD_SWEBENCH_RUN_ROOT")
    if override:
        return Path(override)
    uid = os.getuid() if hasattr(os, "getuid") else 0
    return Path(tempfile.gettempdir()) / f"agenthead-swebench-run-{uid}"


def ensure_run_root() -> Path:
    root = run_root()
    root.mkdir(parents=True, exist_ok=True)
    if hasattr(os, "getuid") and root.stat().st_uid != os.getuid():
        raise RuntimeError(f"{root} belongs to another user")
    root.chmod(0o700)
    return root


def instance_dir(instance_id: str) -> Path:
    return run_root() / instance_id


def pristine_path(instance_id: str) -> Path:
    return instance_dir(instance_id) / "pristine"


def assert_isolated(home: Path, instance_id: str) -> None:
    """Fail closed unless this instance's files are the only ones on disk.

    A later instance's base commit contains the fixes of earlier ones, so a copy
    of any other instance (its base files, fixture or an attempt's workspace)
    would hand an agent answers. Arms of the same instance share a directory.
    """
    others = []
    root = run_root()
    if root.is_dir():
        others = sorted(p.name for p in root.iterdir() if p.name != instance_id)
    if others:
        raise RuntimeError(
            f"files of other instances exist under {root}: {', '.join(others)}; "
            "remove them with `clean --all` before running another instance"
        )
    # Exports older versions of this helper kept forever.
    if (home / "pristine").exists():
        raise RuntimeError(f"{home / 'pristine'} holds base-commit copies of every instance; delete it")


def prepare(home: Path, instance: dict) -> dict[str, str]:
    """Export one instance's base commit and make its fixture, in the run root.

    Both go when the instance is done (`remove`): nothing about an instance is
    kept between runs, and no other instance's files may exist while it runs.
    """
    instance_id = instance["instance_id"]
    ensure_run_root()
    assert_isolated(home, instance_id)
    shutil.rmtree(instance_dir(instance_id), ignore_errors=True)
    pristine = pristine_path(instance_id)
    pristine.parent.mkdir(parents=True)
    try:
        export_base(instance["repo"], instance["base_commit"], pristine)
        fixture = instance_dir(instance_id) / "fixture"
        shutil.copytree(pristine, fixture, symlinks=True)
        # A link to nothing cannot be followed when the runner copies the fixture.
        for link in symlink_paths(fixture):
            path = fixture / link
            if not path.exists():
                path.unlink()
    except BaseException:
        shutil.rmtree(instance_dir(instance_id), ignore_errors=True)
        raise
    return {
        "fixture": str(fixture),
        "pristine": str(pristine),
        "instanceDir": str(instance_dir(instance_id)),
    }


def remove(instance_id: str) -> None:
    shutil.rmtree(instance_dir(instance_id), ignore_errors=True)


def remove_all() -> None:
    shutil.rmtree(run_root(), ignore_errors=True)


def collect_patch(pristine: Path, workspace: Path) -> str:
    """What the workspace changed against the pristine export, as a unified diff.

    Builds the base tree from the pristine files in a throwaway git directory,
    then stages the workspace over it, so nothing in the workspace (including a
    `.git` of its own) or the cache is touched. Files that match JUNK, and
    paths that are symbolic links in the pristine export, are ignored.
    """
    with tempfile.TemporaryDirectory(prefix="swebench-index-") as scratch:
        gitdir = Path(scratch) / "g"
        git("init", "-q", "--bare", str(gitdir))
        env = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        quiet = ["-c", "core.autocrlf=false", "-c", "core.safecrlf=false"]
        git("--git-dir", str(gitdir), "--work-tree", str(pristine), *quiet, "add", "--all", "--", ".", cwd=pristine, env=env)
        tree = git("--git-dir", str(gitdir), "write-tree", env=env).strip()
        excludes = [f":(exclude,glob){pattern}" for pattern in JUNK]
        excludes += [f":(exclude,literal){path}" for path in symlink_paths(pristine)]
        git("--git-dir", str(gitdir), "--work-tree", str(workspace), *quiet, "add", "--all", "--", ".", *excludes, cwd=workspace, env=env)
        return git(
            "--git-dir", str(gitdir), "-c", "core.quotepath=false",
            "diff", "--cached", "--no-color", "--no-ext-diff", "--no-renames", tree,
            env=env,
        )
