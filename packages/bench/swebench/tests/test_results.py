import json
import tempfile
import unittest
from pathlib import Path

from agenthead_swebench import results

FIXTURES = Path(__file__).parent / "fixtures"
FIVE = [
    "django__django-11099",
    "django__django-11133",
    "django__django-11179",
    "sympy__sympy-20590",
    "sympy__sympy-20801",
]


def load(name):
    return json.loads((FIXTURES / name).read_text())


class ClassifyTest(unittest.TestCase):
    # run_report_gold/empty/touch are the harness's own reports from grading the
    # gold, empty and unrelated patches of these five instances (swebench 5.0.2).
    def test_gold_report_is_all_resolved(self):
        out = results.classify(load("run_report_gold.json"), FIVE)
        self.assertEqual({e["status"] for e in out.values()}, {"resolved"})
        self.assertTrue(all(e["resolved"] for e in out.values()))
        self.assertEqual(results.summarize(out)["resolved"], 5)

    def test_empty_patches_are_not_resolved(self):
        out = results.classify(load("run_report_empty.json"), FIVE)
        self.assertEqual({e["status"] for e in out.values()}, {"empty_patch"})
        self.assertFalse(any(e["resolved"] for e in out.values()))

    def test_an_unrelated_patch_is_unresolved(self):
        out = results.classify(load("run_report_touch.json"), FIVE)
        self.assertEqual({e["status"] for e in out.values()}, {"unresolved"})

    def test_every_outcome_and_the_infra_flag(self):
        ids = ["a__a-1", "a__a-2", "a__a-3", "a__a-4", "a__a-5"]
        out = results.classify(load("run_report_mixed.json"), ids)
        self.assertEqual(
            [out[i]["status"] for i in ids],
            ["resolved", "unresolved", "unresolved", "empty_patch", "error"],
        )
        self.assertTrue(out["a__a-3"]["infra_failure"])
        self.assertEqual(out["a__a-3"]["reason"], "container could not start")
        self.assertNotIn("infra_failure", out["a__a-2"])
        self.assertEqual(
            results.summarize(out),
            {"resolved": 1, "unresolved": 2, "empty_patch": 1, "error": 1, "total": 5},
        )

    def test_an_instance_the_report_never_names_is_an_error_not_a_pass(self):
        out = results.classify(load("run_report_mixed.json"), ["a__a-1", "a__a-99"])
        self.assertEqual(out["a__a-99"]["status"], "error")
        self.assertFalse(out["a__a-99"]["resolved"])

    def test_an_instance_in_two_lists_is_rejected(self):
        report = load("run_report_mixed.json")
        report["resolved_ids"].append("a__a-2")
        with self.assertRaisesRegex(ValueError, "more than one outcome"):
            results.classify(report, ["a__a-2"])

    def test_unknown_schema_is_rejected(self):
        report = load("run_report_gold.json")
        report["schema_version"] = 3
        with self.assertRaisesRegex(ValueError, "unsupported harness report schema"):
            results.classify(report, FIVE)


class InstanceDetailTest(unittest.TestCase):
    def test_counts_tests_from_a_resolved_instance(self):
        detail = results.instance_detail(
            FIXTURES / "instance_report_gold_sympy-20590.json", "sympy__sympy-20590"
        )
        self.assertTrue(detail["patch_applied"])
        self.assertEqual(detail["FAIL_TO_PASS"], {"passed": 1, "failed": 0})
        self.assertEqual(detail["PASS_TO_PASS"]["failed"], 0)
        self.assertGreater(detail["PASS_TO_PASS"]["passed"], 10)

    def test_counts_failures_from_an_unresolved_instance(self):
        detail = results.instance_detail(
            FIXTURES / "instance_report_touch_django-11099.json", "django__django-11099"
        )
        self.assertEqual(detail["FAIL_TO_PASS"], {"passed": 1, "failed": 2})

    def test_missing_or_garbled_files_give_nothing(self):
        self.assertEqual(results.instance_detail(FIXTURES / "nope.json", "x"), {})
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "report.json"
            path.write_text("{not json")
            self.assertEqual(results.instance_detail(path, "x"), {})
            path.write_text('{"y": {}}')
            self.assertEqual(results.instance_detail(path, "x"), {})


class LoadRunTest(unittest.TestCase):
    def test_joins_the_run_report_and_per_instance_reports(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / "report.json").write_text((FIXTURES / "run_report_touch.json").read_text())
            logs = root / "logs"
            (logs / "django__django-11099").mkdir(parents=True)
            (logs / "django__django-11099" / "report.json").write_text(
                (FIXTURES / "instance_report_touch_django-11099.json").read_text()
            )
            out = results.load_run(root / "report.json", FIVE, logs)
        self.assertEqual(out["django__django-11099"]["FAIL_TO_PASS"]["failed"], 2)
        self.assertNotIn("FAIL_TO_PASS", out["sympy__sympy-20590"])
        self.assertEqual(out["sympy__sympy-20590"]["status"], "unresolved")


if __name__ == "__main__":
    unittest.main()
