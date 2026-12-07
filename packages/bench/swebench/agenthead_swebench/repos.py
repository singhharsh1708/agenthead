"""Repository checkouts for agents, and patch collection afterwards.

One bare, blobless mirror per repo is cloned once and reused. Each instance gets
a worktree at its base commit (blobs are fetched on demand, only for that tree)
and a plain `fixture` copy without any .git, which is what an agent works in.
An agent must never see the mirror: it holds the fix commits.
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


def mirror_path(home: Path, repo: str) -> Path:
    return home / "mirrors" / (repo.replace("/", "__") + ".git")


def ensure_mirror(home: Path, repo: str) -> Path:
    """Clone the repo once as a bare, blobless mirror; later calls reuse it."""
    path = mirror_path(home, repo)
    if not path.exists():
        path.parent.mkdir(parents=True, exist_ok=True)
        git("clone", "--bare", "--filter=blob:none", f"https://github.com/{repo}.git", str(path))
    return path


def ensure_commit(mirror: Path, commit: str) -> None:
    try:
        git("cat-file", "-e", f"{commit}^{{commit}}", cwd=mirror)
    except RuntimeError:
        git("fetch", "origin", commit, cwd=mirror)


def symlink_paths(mirror: Path, commit: str) -> list[str]:
    """Paths that are symbolic links in a commit.

    The benchmark runner copies fixtures with links followed, so an agent's
    workspace holds regular files there. Those must not show up as changes.
    """
    listing = git("ls-tree", "-r", "-z", commit, cwd=mirror)
    return [
        entry.split("\t", 1)[1]
        for entry in listing.split("\0")
        if entry.startswith("120000 ")
    ]


def prepare(home: Path, work: Path, instance: dict) -> dict[str, str]:
    """Worktree plus plain fixture for one instance; both at the base commit."""
    instance_id, repo, commit = instance["instance_id"], instance["repo"], instance["base_commit"]
    mirror = ensure_mirror(home, repo)
    ensure_commit(mirror, commit)
    root = work / instance_id
    checkout, fixture = root / "checkout", root / "fixture"
    if checkout.exists():
        git("reset", "--hard", commit, cwd=checkout)
        git("clean", "-fdxq", cwd=checkout)
    else:
        root.mkdir(parents=True, exist_ok=True)
        git("worktree", "add", "--detach", str(checkout), commit, cwd=mirror)
    if fixture.exists():
        shutil.rmtree(fixture)
    shutil.copytree(checkout, fixture, symlinks=True, ignore=shutil.ignore_patterns(".git"))
    # A link to nothing cannot be followed when the runner copies the fixture.
    for link in symlink_paths(mirror, commit):
        path = fixture / link
        if path.is_symlink() and not path.exists():
            path.unlink()
    return {"checkout": str(checkout), "fixture": str(fixture), "mirror": str(mirror)}


def remove(home: Path, work: Path, instance: dict) -> None:
    root = work / instance["instance_id"]
    mirror = mirror_path(home, instance["repo"])
    if (root / "checkout").exists() and mirror.exists():
        git("worktree", "remove", "--force", str(root / "checkout"), cwd=mirror)
    shutil.rmtree(root, ignore_errors=True)
    if mirror.exists():
        git("worktree", "prune", cwd=mirror)


def collect_patch(mirror: Path, base_commit: str, workspace: Path) -> str:
    """What the workspace changed against the base commit, as a unified diff.

    Uses a throwaway index, so neither the workspace's own .git (if any) nor the
    mirror's refs and index are touched. Files that match JUNK, and paths that
    were symbolic links at the base commit, are ignored.
    """
    with tempfile.TemporaryDirectory(prefix="swebench-index-") as scratch:
        env = {"GIT_INDEX_FILE": str(Path(scratch) / "index")}
        base = ["--git-dir", str(mirror), "--work-tree", str(workspace)]
        git(*base, "read-tree", base_commit, env=env)
        excludes = [f":(exclude,glob){pattern}" for pattern in JUNK]
        excludes += [f":(exclude,literal){path}" for path in symlink_paths(mirror, base_commit)]
        git(
            *base,
            "-c", "core.autocrlf=false",
            "-c", "core.safecrlf=false",
            "add", "--all", "--", ".", *excludes,
            env=env,
        )
        return git(
            *base,
            "-c", "core.quotepath=false",
            "diff", "--cached", "--no-color", "--no-ext-diff", "--no-renames", base_commit,
            env=env,
        )
