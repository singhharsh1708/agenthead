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

FIX1_LINE = "return normalized_value_after_the_fix(secret_gold_marker_one)"
FIX2_LINE = "return second_fix_that_a_later_commit_makes(secret_gold_marker_two)"
GOLD_LINE = FIX1_LINE  # used by the task-repo strip test below
TEST1 = "test_secret_hidden_regression_case_one"
TEST2 = "test_secret_hidden_regression_case_two"
HINT = "a hint that gives the answer away"
BASE1_ONLY = "BASE1_ONLY_MARKER_FILE_CONTENT"


def git(*args, cwd):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
        cwd=cwd, check=True, capture_output=True,
    )


def head(cwd) -> str:
    return subprocess.run(["git", "rev-parse", "HEAD"], cwd=cwd, capture_output=True, text=True).stdout.strip()


def tree_text(root: Path) -> str:
    """Everything readable under root: file names and file contents."""
    parts = []
    if not root.exists():
        return ""
    for directory, dirs, files in os.walk(root):
        parts.extend(dirs)
        for name in files:
            parts.append(name)
            path = Path(directory) / name
            if not path.is_symlink():
                parts.append(path.read_bytes().decode("utf-8", "replace"))
    return "\n".join(parts)


class RunPhaseTest(unittest.TestCase):
    """Two instances of one repo, the later one's base containing the earlier one's fix."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.origin = root / "origin"
        (self.origin / "pkg").mkdir(parents=True)
        git("init", "-q", cwd=self.origin)
        (self.origin / "pkg" / "mod.py").write_text("def f(x):\n    return x\n")
        (self.origin / "only_in_base1.txt").write_text(BASE1_ONLY)
        (self.origin / "link").symlink_to("pkg/mod.py")
        git("add", "-A", cwd=self.origin)
        git("commit", "-qm", "base one", cwd=self.origin)
        self.base1 = head(self.origin)
        # Fix one: lands in history, and so in every later base commit.
        (self.origin / "pkg" / "mod.py").write_text(f"def f(x):\n    {FIX1_LINE}\n")
        (self.origin / "pkg" / f"{TEST1}.py").write_text(f"def {TEST1}():\n    assert True\n")
        (self.origin / "only_in_base1.txt").unlink()
        git("add", "-A", cwd=self.origin)
        git("commit", "-qm", "fix one: the first answer", cwd=self.origin)
        (self.origin / "base2_extra.txt").write_text("BASE2_EXTRA_FILE")
        git("add", "-A", cwd=self.origin)
        git("commit", "-qm", "base two", cwd=self.origin)
        self.base2 = head(self.origin)
        (self.origin / "pkg" / "mod.py").write_text(f"def f(x):\n    {FIX2_LINE}\n")
        (self.origin / "pkg" / f"{TEST2}.py").write_text(f"def {TEST2}():\n    assert True\n")
        git("add", "-A", cwd=self.origin)
        git("commit", "-qm", "fix two: the second answer", cwd=self.origin)
        git("config", "uploadpack.allowAnySHA1InWant", "true", cwd=self.origin)

        self.home = root / "home"
        self.run_root = root / "run"
        self.patchers = [
            mock.patch.dict(
                os.environ,
                {
                    "AGENTHEAD_SWEBENCH_REMOTE": f"file://{self.origin}",
                    "AGENTHEAD_SWEBENCH_RUN_ROOT": str(self.run_root),
                },
            )
        ]
        for patcher in self.patchers:
            patcher.start()

        def row(number, base, patch, test):
            return {
                "instance_id": f"pkg__pkg-{number}", "repo": "pkg/pkg", "base_commit": base,
                "version": "1.0", "difficulty": "<15 min fix", "problem_statement": f"f is wrong ({number}).",
                "environment_setup_commit": "e" * 40,
                "image": f"swebench/sweb.eval.x86_64.pkg_1776_pkg-{number}:latest",
                "patch": f"+    {patch}", "test_patch": f"+def {test}():",
                "FAIL_TO_PASS": json.dumps([test]), "PASS_TO_PASS": "[]",
                "hints_text": HINT, "eval_script": "run-hidden-tests",
            }

        self.rows = [row(1, self.base1, FIX1_LINE, TEST1), row(2, self.base2, FIX2_LINE, TEST2)]
        public = dataset.public_path(self.home)
        public.parent.mkdir(parents=True)
        public.write_text("".join(json.dumps(dataset.strip(r)) + "\n" for r in self.rows))

    def tearDown(self):
        for patcher in self.patchers:
            patcher.stop()
        self.tmp.cleanup()

    def prepare(self, number):
        return repos.prepare(self.home, dataset.load(self.home)[number - 1])

    def reachable(self, *extra):
        """What an agent could read: the cache, the run root and its own workspace."""
        return "\n".join(tree_text(r) for r in (self.home, self.run_root, *extra))

    ANSWERS = (FIX1_LINE, FIX2_LINE, TEST1, TEST2, HINT, "run-hidden-tests", "fix one: the first", "fix two: the second")

    def test_while_the_earlier_instance_runs_nothing_reachable_holds_any_answer(self):
        made = self.prepare(1)
        workspace = Path(self.tmp.name) / "workspace"
        shutil.copytree(made["fixture"], workspace)  # what the runner does per attempt
        text = self.reachable(workspace)
        for secret in self.ANSWERS:
            self.assertNotIn(secret, text, f"{secret!r} is reachable")
        # The base files are there, so the checks above are not vacuous.
        self.assertIn(BASE1_ONLY, text)
        self.assertIn("f is wrong (1).", text)

    def test_a_later_base_with_the_earlier_fix_is_not_on_disk_while_the_earlier_runs(self):
        self.prepare(1)
        self.assertEqual([p.name for p in self.run_root.iterdir()], ["pkg__pkg-1"])
        text = self.reachable()
        # base2 carries fix one; it must not exist anywhere while instance 1 runs.
        self.assertNotIn(FIX1_LINE, text)
        self.assertNotIn("BASE2_EXTRA_FILE", text)
        with self.assertRaisesRegex(RuntimeError, "files of other instances"):
            self.prepare(2)
        self.assertEqual([p.name for p in self.run_root.iterdir()], ["pkg__pkg-1"])

    def test_a_later_fix_is_not_visible_while_the_earlier_runs(self):
        self.prepare(1)
        text = self.reachable()
        self.assertNotIn(FIX2_LINE, text)
        self.assertNotIn(TEST2, text)

    def test_after_the_earlier_instance_nothing_of_it_remains_for_the_later_one(self):
        self.prepare(1)
        repos.remove("pkg__pkg-1")
        made = self.prepare(2)
        text = self.reachable(Path(made["fixture"]))
        # Instance 1's own files (its base, its fixture) are gone ...
        self.assertNotIn(BASE1_ONLY, text)
        self.assertEqual([p.name for p in self.run_root.iterdir()], ["pkg__pkg-2"])
        # ... and instance 2's answer was never fetched. Its base does hold fix one:
        # that is the repository's own past, and part of what the instance is.
        self.assertNotIn(FIX2_LINE, text)
        self.assertNotIn(TEST2, text)
        self.assertNotIn("fix two: the second", text)
        self.assertIn(FIX1_LINE, text)

    def test_nothing_is_kept_between_instances(self):
        self.prepare(1)
        repos.remove("pkg__pkg-1")
        self.assertEqual(list(self.run_root.iterdir()), [])
        self.assertFalse((self.home / "pristine").exists())
        self.prepare(1)
        repos.remove_all()
        self.assertFalse(self.run_root.exists())

    def test_old_cache_exports_fail_closed(self):
        (self.home / "pristine" / "pkg__pkg-9").mkdir(parents=True)
        with self.assertRaisesRegex(RuntimeError, "base-commit copies"):
            self.prepare(1)
        with self.assertRaises(RuntimeError):
            repos.assert_isolated(self.home, "pkg__pkg-1")

    def test_a_stale_workspace_of_another_instance_fails_closed(self):
        (self.run_root / "pkg__pkg-7" / "workspaces").mkdir(parents=True)
        with self.assertRaisesRegex(RuntimeError, "pkg__pkg-7"):
            repos.assert_isolated(self.home, "pkg__pkg-1")
        repos.remove_all()
        repos.assert_isolated(self.home, "pkg__pkg-1")

    @unittest.skipIf(os.name == "nt", "POSIX permissions")
    def test_the_run_root_is_owner_only(self):
        self.prepare(1)
        self.assertEqual(self.run_root.stat().st_mode & 0o777, 0o700)

    def test_no_git_directory_and_no_history_anywhere(self):
        made = self.prepare(1)
        for root in (self.home, self.run_root, Path(made["fixture"])):
            self.assertEqual([p for p in root.rglob(".git*")], [], f"git metadata under {root}")
        self.assertNotIn("fix one: the first", self.reachable())

    def test_the_public_file_has_no_private_fields(self):
        text = dataset.public_path(self.home).read_text()
        for field in dataset.PRIVATE_FIELDS:
            self.assertNotIn(f'"{field}"', text)
        self.assertEqual(set(dataset.load(self.home)[0]), set(dataset.PUBLIC_FIELDS))

    def test_a_failed_export_leaves_nothing(self):
        broken = {**dataset.load(self.home)[0], "instance_id": "pkg__pkg-3", "base_commit": "f" * 40}
        with self.assertRaises(RuntimeError):
            repos.prepare(self.home, broken)
        self.assertFalse(repos.instance_dir("pkg__pkg-3").exists())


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
