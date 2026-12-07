"""Command line for the AgentHead SWE-bench helper. Every command prints JSON to stdout.

  select   pick instances (by id, or a seeded sample stratified by repo)
  prepare  mirror the repo once, make a worktree and a plain fixture per instance
  collect  turn a finished workspace into one line of a predictions file
  build    build instance images locally (missing ones only)
  grade    grade a predictions file with the official harness
  exec     run a command in an instance image with a patch applied
  validate grade gold, empty and unrelated patches (free check of the grading path)
  clean    remove worktrees (and optionally images) for instances
"""

from __future__ import annotations

import argparse
import json
import subprocess
import sys
from pathlib import Path
from typing import Any

from . import dataset, harness, predictions, repos, results, selection, validate

DEFAULT_HOME = Path.home() / ".cache" / "agenthead-bench" / "swebench"


def _emit(value: Any) -> None:
    json.dump(value, sys.stdout, ensure_ascii=False)
    sys.stdout.write("\n")


def _rows_by_id(home: Path) -> dict[str, dict[str, Any]]:
    return {row["instance_id"]: row for row in dataset.load(home)}


def cmd_select(args: argparse.Namespace) -> None:
    rows = dataset.load(args.home)
    ids = selection.select_ids(rows, args.ids, args.sample, args.seed, args.repo)
    by_id = {row["instance_id"]: row for row in rows}
    view = dataset.private_view if args.with_gold else dataset.public_view
    _emit(
        {
            "dataset": dataset.DATASET,
            "datasetSha256": dataset.digest(args.home),
            "seed": args.seed if args.sample is not None else None,
            "instances": [view(by_id[i]) for i in ids],
        }
    )


def cmd_prepare(args: argparse.Namespace) -> None:
    by_id = _rows_by_id(args.home)
    out = {}
    for instance_id in args.ids:
        out[instance_id] = repos.prepare(args.home, args.home / "work", by_id[instance_id])
    _emit(out)


def cmd_collect(args: argparse.Namespace) -> None:
    row = _rows_by_id(args.home)[args.instance]
    mirror = repos.mirror_path(args.home, row["repo"])
    patch = repos.collect_patch(mirror, row["base_commit"], Path(args.workspace))
    record = predictions.make_prediction(args.instance, args.model, patch)
    if args.out:
        out = Path(args.out)
        existing = predictions.read(out) if out.is_file() else []
        existing = [r for r in existing if r["instance_id"] != args.instance]
        predictions.write(out, [*existing, record])
    _emit({"instance_id": args.instance, "patchBytes": len(patch.encode()), "empty": not patch.strip()})


def cmd_build(args: argparse.Namespace) -> None:
    ids = args.ids
    _rows = _rows_by_id(args.home)
    unknown = [i for i in ids if i not in _rows]
    if unknown:
        raise SystemExit(f"unknown instance ids: {', '.join(unknown)}")
    for i in ids:
        if harness.image_name(i) != _rows[i]["image"].lower():
            raise SystemExit(f"{i}: dataset names image {_rows[i]['image']}, build tags {harness.image_name(i)}")
    _emit(harness.build_images(args.home, ids, args.workers, args.task_repo_commit))


def cmd_grade(args: argparse.Namespace) -> None:
    graded = harness.grade(
        args.home, Path(args.predictions), args.run_id, args.workers, args.timeout
    )
    _emit({"runId": args.run_id, "results": graded, "counts": results.summarize(graded)})


def cmd_exec(args: argparse.Namespace) -> None:
    row = _rows_by_id(args.home)[args.instance]
    mirror = repos.mirror_path(args.home, row["repo"])
    patch = repos.collect_patch(mirror, row["base_commit"], Path(args.workspace))
    sys.exit(
        harness.exec_in_image(
            args.instance, patch, args.command, args.timeout, args.home / "exec"
        )
    )


def cmd_validate(args: argparse.Namespace) -> None:
    by_id = _rows_by_id(args.home)
    missing = [i for i in args.ids if i not in by_id]
    if missing:
        raise SystemExit(f"unknown instance ids: {', '.join(missing)}")
    report = validate.run(
        args.home, [by_id[i] for i in args.ids], args.workers, args.timeout, args.tag
    )
    _emit(report)
    if not report["ok"]:
        sys.exit(1)


def cmd_clean(args: argparse.Namespace) -> None:
    by_id = _rows_by_id(args.home)
    for instance_id in args.ids:
        repos.remove(args.home, args.home / "work", by_id[instance_id])
        if args.images and harness.image_exists(instance_id):
            subprocess.run(["docker", "rmi", harness.image_name(instance_id)], check=False)
    _emit({"cleaned": args.ids})


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="agenthead-swebench", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--home", type=Path, default=DEFAULT_HOME, help="cache directory (default %(default)s)")
    sub = p.add_subparsers(dest="command", required=True)

    s = sub.add_parser("select")
    s.add_argument("--ids", nargs="+")
    s.add_argument("--sample", type=int, help="draw N instances, stratified by repo")
    s.add_argument("--seed", type=int, default=0)
    s.add_argument("--repo", nargs="+", help="only these repos, e.g. django/django")
    s.add_argument("--with-gold", action="store_true", help="include the gold patch and tests (validation only)")
    s.set_defaults(func=cmd_select)

    s = sub.add_parser("prepare")
    s.add_argument("ids", nargs="+")
    s.set_defaults(func=cmd_prepare)

    s = sub.add_parser("collect")
    s.add_argument("--instance", required=True)
    s.add_argument("--workspace", required=True)
    s.add_argument("--model", required=True, help="arm label recorded as model_name_or_path")
    s.add_argument("--out", help="predictions JSONL to add to (replacing this instance's line)")
    s.set_defaults(func=cmd_collect)

    s = sub.add_parser("build")
    s.add_argument("ids", nargs="+")
    s.add_argument("--workers", type=int, default=2)
    s.add_argument("--task-repo-commit", default=harness.TASK_REPO_COMMIT, help="task repo commit (default %(default)s)")
    s.set_defaults(func=cmd_build)

    s = sub.add_parser("grade")
    s.add_argument("--predictions", required=True)
    s.add_argument("--run-id", required=True)
    s.add_argument("--workers", type=int, default=harness.default_workers())
    s.add_argument("--timeout", type=int, default=1800, help="seconds per instance test run")
    s.set_defaults(func=cmd_grade)

    s = sub.add_parser("exec")
    s.add_argument("--instance", required=True)
    s.add_argument("--workspace", default=".")
    s.add_argument("--timeout", type=int, default=600)
    s.add_argument("command", nargs=argparse.REMAINDER)
    s.set_defaults(func=cmd_exec)

    s = sub.add_parser("validate", help="grade gold, empty and unrelated patches; free")
    s.add_argument("ids", nargs="+")
    s.add_argument("--workers", type=int, default=harness.default_workers())
    s.add_argument("--timeout", type=int, default=1800)
    s.add_argument("--tag", default="validate", help="prefix of the harness run ids (change it to re-run)")
    s.set_defaults(func=cmd_validate)

    s = sub.add_parser("clean")
    s.add_argument("ids", nargs="+")
    s.add_argument("--images", action="store_true", help="also remove the instance images")
    s.set_defaults(func=cmd_clean)
    return p


def main(argv: list[str] | None = None) -> None:
    args = parser().parse_args(argv)
    if args.command == "exec":
        if args.command[:1] == ["--"]:
            args.command = args.command[1:]
        if not args.command:
            raise SystemExit("exec needs a command after --")
    args.func(args)


if __name__ == "__main__":
    main()
