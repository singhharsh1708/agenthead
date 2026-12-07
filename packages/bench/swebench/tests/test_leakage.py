"""The run phase must have no answers to find: nothing on disk, nothing in history."""

import json
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from agenthead_swebench import dataset, harness, repos

GOLD_LINE = "return normalized_value_after_the_fix(secret_gold_marker)"
TEST_NAME = "test_secret_hidden_regression_case"
HINT = "a hint that gives the answer away"


def git(*args, cwd):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
        cwd=cwd, check=True, capture_output=True,
    )


def tree_text(root: Path) -> str:
    """Everything readable under root: file names and file contents."""
    parts = []
    for directory, dirs, files in os.walk(root):
        parts.extend(dirs)
        for name in files:
            parts.append(name)
            path = Path(directory) / name
            if not path.is_symlink():
                parts.append(path.read_bytes().decode("utf-8", "replace"))
    return "\n".join(parts)


class RunPhaseTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        # An origin whose history holds the fix and its tests after the base commit.
        self.origin = root / "origin"
        (self.origin / "pkg").mkdir(parents=True)
        git("init", "-q", cwd=self.origin)
        (self.origin / "pkg" / "mod.py").write_text("def f(x):\n    return x\n")
        (self.origin / "link").symlink_to("pkg/mod.py")
        git("add", "-A", cwd=self.origin)
        git("commit", "-qm", "base", cwd=self.origin)
        self.base = subprocess.run(
            ["git", "rev-parse", "HEAD"], cwd=self.origin, capture_output=True, text=True
        ).stdout.strip()
        (self.origin / "pkg" / "mod.py").write_text(f"def f(x):\n    {GOLD_LINE}\n")
        (self.origin / "pkg" / f"{TEST_NAME}.py").write_text(f"def {TEST_NAME}():\n    assert True\n")
        git("add", "-A", cwd=self.origin)
        git("commit", "-qm", "fix: the answer", cwd=self.origin)
        git("config", "uploadpack.allowAnySHA1InWant", "true", cwd=self.origin)

        self.home = root / "home"
        self.full_row = {
            "instance_id": "pkg__pkg-1", "repo": "pkg/pkg", "base_commit": self.base,
            "version": "1.0", "difficulty": "<15 min fix", "problem_statement": "f is wrong.",
            "environment_setup_commit": "e" * 40, "image": "swebench/sweb.eval.x86_64.pkg_1776_pkg-1:latest",
            "patch": f"+    {GOLD_LINE}", "test_patch": f"+def {TEST_NAME}():",
            "FAIL_TO_PASS": json.dumps([TEST_NAME]), "PASS_TO_PASS": "[]",
            "hints_text": HINT, "eval_script": "run-hidden-tests",
        }
        public = dataset.public_path(self.home)
        public.parent.mkdir(parents=True)
        public.write_text(json.dumps(dataset.strip(self.full_row)) + "\n")

    def tearDown(self):
        self.tmp.cleanup()

    def prepare(self):
        with mock.patch.dict(os.environ, {"AGENTHEAD_SWEBENCH_REMOTE": f"file://{self.origin}"}):
            return repos.prepare(self.home, dataset.load(self.home)[0])

    def test_nothing_reachable_from_the_cache_or_a_workspace_holds_an_answer(self):
        made = self.prepare()
        workspace = Path(self.tmp.name) / "workspace"
        shutil.copytree(made["fixture"], workspace)  # what the runner does per attempt
        for root in (self.home, workspace):
            text = tree_text(root)
            for secret in (GOLD_LINE, TEST_NAME, HINT, "run-hidden-tests", "fix: the answer"):
                self.assertNotIn(secret, text, f"{secret!r} found under {root}")
        # The base files are there, so the checks above are not vacuous.
        self.assertIn("def f(x):", tree_text(workspace))
        self.assertIn("f is wrong.", tree_text(self.home))

    def test_no_git_directory_and_no_history_anywhere(self):
        made = self.prepare()
        for root in (self.home, Path(made["fixture"])):
            gits = [p for p in root.rglob(".git*")]
            self.assertEqual(gits, [], f"git metadata under {root}")
        # The fix commit was never fetched: it is not in any object the cache holds.
        self.assertNotIn(
            "fix: the answer",
            "".join(p.read_bytes().decode("latin-1") for p in self.home.rglob("*") if p.is_file()),
        )

    def test_the_public_file_has_no_private_fields(self):
        text = dataset.public_path(self.home).read_text()
        for field in dataset.PRIVATE_FIELDS:
            self.assertNotIn(f'"{field}"', text)
        row = dataset.load(self.home)[0]
        self.assertEqual(set(row), set(dataset.PUBLIC_FIELDS))

    def test_the_pristine_export_survives_for_reuse_but_a_failed_export_leaves_nothing(self):
        self.prepare()
        self.assertTrue(repos.pristine_path(self.home, "pkg__pkg-1").is_dir())
        broken = {**dataset.load(self.home)[0], "instance_id": "pkg__pkg-2", "base_commit": "f" * 40}
        with mock.patch.dict(os.environ, {"AGENTHEAD_SWEBENCH_REMOTE": f"file://{self.origin}"}):
            with self.assertRaises(RuntimeError):
                repos.prepare(self.home, broken)
        self.assertFalse(repos.pristine_path(self.home, "pkg__pkg-2").exists())

    def test_clean_removes_the_fixture_only(self):
        self.prepare()
        repos.remove(self.home, "pkg__pkg-1")
        self.assertFalse((self.home / "work" / "pkg__pkg-1").exists())
        self.assertTrue(repos.pristine_path(self.home, "pkg__pkg-1").is_dir())


class TaskRepoStripTest(unittest.TestCase):
    def test_only_the_build_files_survive(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            task = root / "src" / "tasks" / "a__a-1"
            task.mkdir(parents=True)
            for name in ("Dockerfile", "environment.yml", "gold.patch", "test.patch", "tests.json",
                         "eval.sh", "problem_statement.md", "hints.md", "task.yaml"):
                build = name in ("Dockerfile", "environment.yml")
                (task / name).write_text("FROM x\n" if build else f"{name}: {GOLD_LINE}")
            harness.strip_task_repo(root / "src", root / "out", ["a__a-1"])
            self.assertEqual(sorted(p.name for p in (root / "out" / "a__a-1").iterdir()), ["Dockerfile", "environment.yml"])
            self.assertNotIn("secret_gold_marker", tree_text(root / "out"))

    def test_a_task_without_a_dockerfile_is_an_error(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "src" / "tasks" / "a__a-1").mkdir(parents=True)
            with self.assertRaisesRegex(RuntimeError, "no Dockerfile"):
                harness.strip_task_repo(root / "src", root / "out", ["a__a-1"])


class GradingDataLifetimeTest(unittest.TestCase):
    def test_the_full_dataset_exists_only_inside_the_block_and_carries_the_canary(self):
        def fake_fetch(dest, scratch, *a, **k):
            (scratch / "hf").mkdir()
            dest.write_text(json.dumps({"instance_id": "a__a-1", "patch": "gold"}) + "\n")

        with mock.patch.object(dataset, "fetch_full", fake_fetch):
            with dataset.full_dataset("CANARY-123") as path:
                scratch = path.parent
                self.assertTrue(path.is_file())
                self.assertIn("CANARY-123", path.read_text())
                self.assertEqual(sorted(p.name for p in scratch.iterdir()), ["verified.jsonl"])
            self.assertFalse(scratch.exists())
            with self.assertRaises(RuntimeError):
                with dataset.full_dataset() as path:
                    scratch = path.parent
                    raise RuntimeError("boom")
            self.assertFalse(scratch.exists())

    def test_public_setup_keeps_no_full_copy(self):
        rows = [
            {"instance_id": "a__a-1", "repo": "a/a", "base_commit": "b" * 40, "version": "1", "difficulty": "d",
             "problem_statement": "p", "environment_setup_commit": "e" * 40, "image": "i",
             "patch": GOLD_LINE, "test_patch": "t", "FAIL_TO_PASS": "[]", "PASS_TO_PASS": "[]",
             "hints_text": HINT, "eval_script": "x"}
        ]

        def fake_fetch(dest, scratch, *a, **k):
            dest.write_text("".join(json.dumps(r) + "\n" for r in rows))

        with tempfile.TemporaryDirectory() as directory, mock.patch.object(dataset, "fetch_full", fake_fetch):
            home = Path(directory)
            self.assertEqual(len(dataset.load(home)), 1)
            text = tree_text(home)
            self.assertNotIn("secret_gold_marker", text)
            self.assertNotIn(HINT, text)
            self.assertEqual(
                sorted(p.name for p in (home / "public").iterdir()), ["instances.jsonl", "meta.json"]
            )

    def test_the_canary_is_stable_and_lives_in_the_grading_area(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            token = harness.canary(home)
            self.assertTrue(token.startswith("agenthead-canary-"))
            self.assertEqual(harness.canary(home), token)
            self.assertIn(token, (harness.grading_dir(home) / "CANARY.txt").read_text())


if __name__ == "__main__":
    unittest.main()
