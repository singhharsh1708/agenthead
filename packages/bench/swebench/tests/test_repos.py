import os
import subprocess
import tempfile
import unittest
from pathlib import Path

from agenthead_swebench import repos


def run(*args, cwd):
    subprocess.run(
        ["git", "-c", "user.name=t", "-c", "user.email=t@t", "-c", "commit.gpgsign=false", *args],
        cwd=cwd, check=True, capture_output=True,
    )


class CollectPatchTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        root = Path(self.tmp.name)
        self.pristine = root / "pristine"
        (self.pristine / "pkg").mkdir(parents=True)
        (self.pristine / "pkg" / "a.py").write_text("x = 1\n")
        (self.pristine / "pkg" / "gone.py").write_text("old\n")
        (self.pristine / "pkg" / "run.sh").write_text("#!/bin/sh\n")
        (self.pristine / "pkg" / "run.sh").chmod(0o755)
        if os.name != "nt":
            (self.pristine / "link.py").symlink_to("pkg/a.py")
        self.workspace = root / "workspace"
        subprocess.run(["cp", "-a", str(self.pristine), str(self.workspace)], check=True)

    def tearDown(self):
        self.tmp.cleanup()

    def collect(self):
        return repos.collect_patch(self.pristine, self.workspace)

    def test_unchanged_workspace_gives_an_empty_patch(self):
        self.assertEqual(self.collect(), "")

    def test_edit_add_and_delete_appear_as_a_diff(self):
        (self.workspace / "pkg" / "a.py").write_text("x = 2\n")
        (self.workspace / "pkg" / "new.py").write_text("y = 1\n")
        (self.workspace / "pkg" / "gone.py").unlink()
        patch = self.collect()
        self.assertIn("diff --git a/pkg/a.py b/pkg/a.py", patch)
        self.assertIn("-x = 1\n+x = 2\n", patch)
        self.assertIn("new file mode", patch)
        self.assertIn("deleted file mode", patch)
        self.assertTrue(patch.endswith("\n"))

    def test_junk_is_left_out(self):
        (self.workspace / "pkg" / "__pycache__").mkdir()
        (self.workspace / "pkg" / "__pycache__" / "a.cpython-312.pyc").write_bytes(b"\0\1")
        (self.workspace / ".pytest_cache").mkdir()
        (self.workspace / ".pytest_cache" / "x").write_text("1")
        (self.workspace / ".agenthead").mkdir()
        (self.workspace / ".agenthead" / "graph.db").write_text("db")
        (self.workspace / "pkg" / "real.py").write_text("z = 1\n")
        patch = self.collect()
        self.assertIn("pkg/real.py", patch)
        for junk in ("__pycache__", ".pytest_cache", ".agenthead"):
            self.assertNotIn(junk, patch)

    @unittest.skipIf(os.name == "nt", "symbolic links need privileges on Windows")
    def test_a_followed_symlink_is_not_a_change(self):
        # The runner copies fixtures with links followed, so a link becomes a file.
        (self.workspace / "link.py").unlink()
        (self.workspace / "link.py").write_text("x = 1\n")
        self.assertEqual(self.collect(), "")
        self.assertEqual(repos.symlink_paths(self.pristine), ["link.py"])

    def test_the_workspaces_own_git_directory_is_ignored(self):
        run("init", "-q", cwd=self.workspace)
        (self.workspace / "pkg" / "a.py").write_text("x = 3\n")
        patch = self.collect()
        self.assertIn("+x = 3", patch)
        self.assertNotIn(".git/", patch)

    def test_the_pristine_export_and_workspace_are_left_alone(self):
        (self.workspace / "pkg" / "a.py").write_text("x = 9\n")
        before = sorted(str(p) for p in self.pristine.rglob("*"))
        self.collect()
        self.assertEqual(sorted(str(p) for p in self.pristine.rglob("*")), before)
        self.assertFalse((self.pristine / ".git").exists())
        self.assertFalse((self.workspace / ".git").exists())


if __name__ == "__main__":
    unittest.main()
