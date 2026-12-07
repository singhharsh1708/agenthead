import unittest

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
        view = dataset.public_view(ROW)
        self.assertEqual(
            set(view),
            {"instance_id", "repo", "base_commit", "version", "difficulty", "problem_statement"},
        )
        for secret in ("patch", "test_patch", "FAIL_TO_PASS", "PASS_TO_PASS", "hints_text"):
            self.assertNotIn(secret, view)

    def test_the_private_view_adds_the_gold_patch_and_tests_only(self):
        view = dataset.private_view(ROW)
        self.assertEqual(view["patch"], "gold patch")
        self.assertNotIn("hints_text", view)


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


if __name__ == "__main__":
    unittest.main()
