import json
import tempfile
import unittest
from pathlib import Path

from agenthead_swebench import predictions

PATCH = "diff --git a/f.py b/f.py\n--- a/f.py\n+++ b/f.py\n@@ -1 +1 @@\n-a\n+b é\n"


class FormatTest(unittest.TestCase):
    def test_one_json_object_per_line_with_exactly_the_harness_fields(self):
        text = predictions.render(
            [
                predictions.make_prediction("a__b-1", "team-agenthead-r1", PATCH),
                predictions.make_prediction("a__b-2", "team-agenthead-r1", ""),
            ]
        )
        lines = text.split("\n")
        self.assertEqual(lines[-1], "")
        first = json.loads(lines[0])
        self.assertEqual(list(first), ["instance_id", "model_name_or_path", "model_patch"])
        self.assertEqual(first["model_patch"], PATCH)
        self.assertEqual(json.loads(lines[1])["model_patch"], "")
        self.assertEqual(len(lines), 3)

    def test_roundtrip_keeps_unicode_and_newlines(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "nested" / "p.jsonl"
            records = [predictions.make_prediction("a__b-1", "m", PATCH)]
            predictions.write(path, records)
            self.assertEqual(predictions.read(path), records)
            self.assertIn("é", path.read_text(encoding="utf-8"))

    def test_duplicate_instance_is_rejected(self):
        one = predictions.make_prediction("a__b-1", "m", "x")
        with self.assertRaisesRegex(ValueError, "duplicate"):
            predictions.render([one, one])

    def test_model_name_must_be_safe_for_paths(self):
        for name in ("", "a/b", "../x", "has space", "-lead"):
            with self.assertRaises(ValueError, msg=name):
                predictions.make_prediction("a__b-1", name, "x")

    def test_missing_fields_are_rejected_on_read(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "p.jsonl"
            path.write_text('{"instance_id": "a"}\n', encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "missing string fields"):
                predictions.read(path)
            path.write_text("not json\n", encoding="utf-8")
            with self.assertRaisesRegex(ValueError, "not JSON"):
                predictions.read(path)


if __name__ == "__main__":
    unittest.main()
