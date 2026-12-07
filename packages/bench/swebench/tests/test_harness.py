import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from agenthead_swebench import dataset, harness, validate

ROW = {
    "instance_id": "django__django-11099",
    "repo": "django/django",
    "base_commit": "b" * 40,
    "version": "3.0",
    "difficulty": "<15 min fix",
    "problem_statement": "The issue.",
    "hints_text": "a hint nobody should see",
    "patch": "gold patch",
    "test_patch": "test patch",
    "FAIL_TO_PASS": "['t']",
    "PASS_TO_PASS": "['u']",
}


class ImageNameTest(unittest.TestCase):
    def test_matches_the_tag_the_dataset_uses(self):
        # The task repo's image: field for these two instances.
        self.assertEqual(
            harness.image_name("django__django-11099"),
            "swebench/sweb.eval.x86_64.django_1776_django-11099:latest",
        )
        self.assertEqual(
            harness.image_name("sympy__sympy-20590"),
            "swebench/sweb.eval.x86_64.sympy_1776_sympy-20590:latest",
        )

    def test_workers_stay_within_the_harness_advice(self):
        self.assertTrue(1 <= harness.default_workers() <= 6)


class PublicViewTest(unittest.TestCase):
    def test_agents_see_the_issue_and_nothing_from_the_evaluation(self):
        view = dataset.strip(ROW | {"environment_setup_commit": "e" * 40, "image": "i"})
        self.assertEqual(set(view), set(dataset.PUBLIC_FIELDS))
        for secret in dataset.PRIVATE_FIELDS:
            self.assertNotIn(secret, view)


class ValidateTest(unittest.TestCase):
    def test_three_kinds_with_the_statuses_the_harness_must_report(self):
        self.assertEqual(
            validate.EXPECTED,
            {"gold": "resolved", "empty": "empty_patch", "touch": "unresolved"},
        )
        self.assertEqual(validate.patch_for("gold", ROW), "gold patch")
        self.assertEqual(validate.patch_for("empty", ROW), "")
        self.assertIn("+++ b/AGENTHEAD_NOOP.txt", validate.patch_for("touch", ROW))
        self.assertTrue(validate.NOOP_PATCH.endswith("\n"))


class ExecContainerTest(unittest.TestCase):
    """Killing the `docker run` client leaves the container running; it must be removed by name."""

    def run_exec(self, side_effect):
        calls = []

        def fake_run(cmd, **kwargs):
            calls.append(cmd)
            if cmd[:2] == ["docker", "run"]:
                return side_effect(cmd, kwargs)
            return subprocess.CompletedProcess(cmd, 0)

        with tempfile.TemporaryDirectory() as directory, \
                mock.patch.object(harness, "image_exists", return_value=True), \
                mock.patch.object(harness.subprocess, "run", fake_run):
            code = harness.exec_in_image("a__a-1", "", ["true"], 5, Path(directory))
        return code, calls

    def timeout(self, cmd, kwargs):
        raise subprocess.TimeoutExpired(cmd, kwargs["timeout"])

    def test_a_timeout_removes_the_named_container(self):
        code, calls = self.run_exec(self.timeout)
        self.assertEqual(code, 124)
        run = next(c for c in calls if c[:2] == ["docker", "run"])
        name = run[run.index("--name") + 1]
        self.assertTrue(name.startswith("agenthead-exec-"))
        self.assertIn(["docker", "rm", "-f", name], calls)

    def test_a_normal_exit_still_cleans_up_by_name(self):
        code, calls = self.run_exec(lambda cmd, kwargs: subprocess.CompletedProcess(cmd, 3))
        self.assertEqual(code, 3)
        run = next(c for c in calls if c[:2] == ["docker", "run"])
        name = run[run.index("--name") + 1]
        self.assertIn(["docker", "rm", "-f", name], calls)
        self.assertIn("--network", run)

    def test_every_container_gets_its_own_name(self):
        names = set()
        for _ in range(3):
            _, calls = self.run_exec(lambda cmd, kwargs: subprocess.CompletedProcess(cmd, 0))
            run = next(c for c in calls if c[:2] == ["docker", "run"])
            names.add(run[run.index("--name") + 1])
        self.assertEqual(len(names), 3)


if __name__ == "__main__":
    unittest.main()
