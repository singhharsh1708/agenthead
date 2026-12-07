import unittest

from agenthead_swebench import selection

ROWS = (
    [{"instance_id": f"django__django-{n}", "repo": "django/django"} for n in range(1, 21)]
    + [{"instance_id": f"sympy__sympy-{n}", "repo": "sympy/sympy"} for n in range(1, 11)]
    + [{"instance_id": f"psf__requests-{n}", "repo": "psf/requests"} for n in range(1, 6)]
    + [{"instance_id": "pallets__flask-1", "repo": "pallets/flask"}]
)


def repo_of(instance_id):
    return next(r["repo"] for r in ROWS if r["instance_id"] == instance_id)


class AllocateTest(unittest.TestCase):
    def test_total_is_n_and_proportional(self):
        counts = {"a": 20, "b": 10, "c": 5, "d": 1}
        quota = selection.allocate(counts, 9)
        self.assertEqual(sum(quota.values()), 9)
        self.assertGreaterEqual(quota["a"], quota["b"])
        self.assertGreaterEqual(quota["b"], quota["c"])

    def test_never_exceeds_a_repo(self):
        quota = selection.allocate({"a": 1, "b": 1}, 2)
        self.assertEqual(quota, {"a": 1, "b": 1})

    def test_ties_do_not_depend_on_dict_order(self):
        one = selection.allocate({"x": 1, "y": 1, "z": 1}, 1)
        two = selection.allocate({"z": 1, "y": 1, "x": 1}, 1)
        self.assertEqual(one, two)
        self.assertEqual(one["x"], 1)

    def test_rejects_out_of_range(self):
        with self.assertRaises(ValueError):
            selection.allocate({"a": 2}, 3)


class SampleTest(unittest.TestCase):
    def test_same_seed_same_sample(self):
        a = selection.select_ids(ROWS, sample=12, seed=7)
        b = selection.select_ids(list(reversed(ROWS)), sample=12, seed=7)
        self.assertEqual(a, b)
        self.assertEqual(a, sorted(a))
        self.assertEqual(len(set(a)), 12)

    def test_known_value_pins_the_algorithm(self):
        # A change here means every recorded sample would change: do it on purpose.
        self.assertEqual(
            selection.select_ids(ROWS, sample=4, seed=1),
            ["django__django-20", "django__django-7", "psf__requests-3", "sympy__sympy-2"],
        )

    def test_different_seed_differs(self):
        self.assertNotEqual(
            selection.select_ids(ROWS, sample=12, seed=1),
            selection.select_ids(ROWS, sample=12, seed=2),
        )

    def test_stratified_by_repo(self):
        chosen = selection.select_ids(ROWS, sample=18, seed=3)
        per_repo = {}
        for instance_id in chosen:
            per_repo[repo_of(instance_id)] = per_repo.get(repo_of(instance_id), 0) + 1
        # 18 of 36: half of every repo, up to rounding.
        self.assertEqual(per_repo["django/django"], 10)
        self.assertEqual(per_repo["sympy/sympy"], 5)
        self.assertIn(per_repo["psf/requests"], (2, 3))

    def test_sample_of_everything_is_everything(self):
        self.assertEqual(
            selection.select_ids(ROWS, sample=len(ROWS), seed=0),
            sorted(r["instance_id"] for r in ROWS),
        )

    def test_repo_filter_narrows_the_pool_first(self):
        chosen = selection.select_ids(ROWS, sample=3, seed=0, repos=["sympy/sympy"])
        self.assertEqual(len(chosen), 3)
        self.assertTrue(all(repo_of(i) == "sympy/sympy" for i in chosen))
        with self.assertRaises(ValueError):
            selection.select_ids(ROWS, repos=["nope/nope"])


class IdsTest(unittest.TestCase):
    def test_order_kept_and_duplicates_dropped(self):
        ids = ["sympy__sympy-2", "django__django-1", "sympy__sympy-2"]
        self.assertEqual(selection.select_ids(ROWS, ids=ids), ["sympy__sympy-2", "django__django-1"])

    def test_unknown_id_is_an_error(self):
        with self.assertRaisesRegex(ValueError, "unknown instance ids: nope-1"):
            selection.select_ids(ROWS, ids=["nope-1"])

    def test_ids_and_sample_conflict(self):
        with self.assertRaises(ValueError):
            selection.select_ids(ROWS, ids=["pallets__flask-1"], sample=1)

    def test_default_is_everything_sorted(self):
        self.assertEqual(len(selection.select_ids(ROWS)), len(ROWS))


if __name__ == "__main__":
    unittest.main()
