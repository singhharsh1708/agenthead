"""Command line for the AgentHead SWE-bench helper. Every command prints JSON to stdout.

  setup    fetch the public instance list and the Dockerfiles once (temporary downloads)
  select   pick instances (by id, or a seeded sample stratified by repo)
  prepare  export an instance's base commit (alone, no history) and make a fixture, in a
           temporary owner-only directory that holds one instance at a time
  collect  turn a finished workspace into one line of a predictions file
  build    build instance images locally (missing ones only)
  grade    grade a predictions file with the official harness
  exec     run a command in an instance image with a patch applied (experimental)
  validate grade gold, empty and unrelated patches (free check of the grading path)
  canary   print the leak canary (grading-only data carries it)
  isolated fail unless only one instance's files are on disk
  clean    remove an instance's files (and optionally its image)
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


def cmd_setup(args: argparse.Namespace) -> None:
    rows = dataset.load(args.home)
    harness.ensure_dockerfiles(args.home, [r["instance_id"] for r in rows])
    _emit({"instances": len(rows), **dataset.meta(args.home)})


def cmd_select(args: argparse.Namespace) -> None:
    rows = dataset.load(args.home)
    ids = selection.select_ids(rows, args.ids, args.sample, args.seed, args.repo)
    by_id = {row["instance_id"]: row for row in rows}
    instances = [dataset.strip(by_id[i]) for i in ids]
    if args.with_gold:
        gold = dataset.gold_patches(ids)
        for instance in instances:
            instance["patch"] = gold[instance["instance_id"]]
    _emit(
        {
            "dataset": dataset.DATASET,
            "datasetSha256": dataset.meta(args.home)["fullSha256"],
            "seed": args.seed if args.sample is not None else None,
            "instances": instances,
        }
    )


def cmd_prepare(args: argparse.Namespace) -> None:
    by_id = _rows_by_id(args.home)
    _emit({args.id: repos.prepare(args.home, by_id[args.id])})


def cmd_collect(args: argparse.Namespace) -> None:
    patch = repos.collect_patch(repos.pristine_path(args.instance), Path(args.workspace))
    # Anything of grading's in the patch means the agent got at it.
    leaks = [s for s in [args.canary, *(args.deny_path or [])] if s and s in patch]
    record = predictions.make_prediction(args.instance, args.model, patch)
    if args.out:
        out = Path(args.out)
        existing = predictions.read(out) if out.is_file() else []
        existing = [r for r in existing if r["instance_id"] != args.instance]
        predictions.write(out, [*existing, record])
    _emit(
        {
            "instance_id": args.instance,
            "patchBytes": len(patch.encode()),
            "empty": not patch.strip(),
            "leaks": leaks,
        }
    )


def cmd_build(args: argparse.Namespace) -> None:
    by_id = _rows_by_id(args.home)
    unknown = [i for i in args.ids if i not in by_id]
    if unknown:
        raise SystemExit(f"unknown instance ids: {', '.join(unknown)}")
    for i in args.ids:
        if harness.image_name(i) != by_id[i]["image"].lower():
            raise SystemExit(f"{i}: dataset names image {by_id[i]['image']}, build tags {harness.image_name(i)}")
    _emit(harness.build_images(args.home, args.ids))


def cmd_grade(args: argparse.Namespace) -> None:
    graded = harness.grade(
        args.home, Path(args.predictions), args.run_id, args.workers, args.timeout, keep_logs=args.keep_logs
    )
    _emit({"runId": args.run_id, "results": graded, "counts": results.summarize(graded)})


def cmd_exec(args: argparse.Namespace) -> None:
    patch = repos.collect_patch(repos.pristine_path(args.instance), Path(args.workspace))
    argv = args.argv[1:] if args.argv[:1] == ["--"] else args.argv
    if not argv:
        raise SystemExit("exec needs a command after --")
    sys.exit(harness.exec_in_image(args.instance, patch, argv, args.timeout, args.home / "exec"))


def cmd_validate(args: argparse.Namespace) -> None:
    by_id = _rows_by_id(args.home)
    missing = [i for i in args.ids if i not in by_id]
    if missing:
        raise SystemExit(f"unknown instance ids: {', '.join(missing)}")
    report = validate.run(args.home, args.ids, args.workers, args.timeout, args.tag)
    _emit(report)
    if not report["ok"]:
        sys.exit(1)


def cmd_canary(args: argparse.Namespace) -> None:
    _emit({"canary": harness.canary(args.home), "home": str(args.home.resolve()), "grading": str(harness.grading_dir(args.home).resolve())})


def cmd_isolated(args: argparse.Namespace) -> None:
    repos.assert_isolated(args.home, args.instance)
    _emit({"isolated": args.instance})


def cmd_clean(args: argparse.Namespace) -> None:
    if args.all:
        repos.remove_all()
    for instance_id in args.ids:
        repos.remove(instance_id)
        if args.images and harness.image_exists(instance_id):
            subprocess.run(["docker", "rmi", harness.image_name(instance_id)], check=False)
    _emit({"cleaned": args.ids})


def parser() -> argparse.ArgumentParser:
    p = argparse.ArgumentParser(prog="agenthead-swebench", description=__doc__,
                                formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--home", type=Path, default=DEFAULT_HOME, help="cache directory (default %(default)s)")
    sub = p.add_subparsers(dest="command", required=True)

    s = sub.add_parser("setup")
    s.set_defaults(func=cmd_setup)

    s = sub.add_parser("select")
    s.add_argument("--ids", nargs="+")
    s.add_argument("--sample", type=int, help="draw N instances, stratified by repo")
    s.add_argument("--seed", type=int, default=0)
    s.add_argument("--repo", nargs="+", help="only these repos, e.g. django/django")
    s.add_argument("--with-gold", action="store_true", help="include the gold patch (the no-model validation agent only)")
    s.set_defaults(func=cmd_select)

    s = sub.add_parser("prepare")
    s.add_argument("id", help="one instance: only one instance's files may exist at a time")
    s.set_defaults(func=cmd_prepare)

    s = sub.add_parser("collect")
    s.add_argument("--instance", required=True)
    s.add_argument("--workspace", required=True)
    s.add_argument("--model", required=True, help="arm label recorded as model_name_or_path")
    s.add_argument("--out", help="predictions JSONL to add to (replacing this instance's line)")
    s.add_argument("--canary", help="report a leak when the patch contains this token")
    s.add_argument("--deny-path", nargs="*", help="report a leak when the patch contains one of these paths")
    s.set_defaults(func=cmd_collect)

    s = sub.add_parser("build")
    s.add_argument("ids", nargs="+")
    s.set_defaults(func=cmd_build)

    s = sub.add_parser("grade")
    s.add_argument("--predictions", required=True)
    s.add_argument("--run-id", required=True)
    s.add_argument("--workers", type=int, default=harness.default_workers())
    s.add_argument("--timeout", type=int, default=1800, help="seconds per instance test run")
    s.add_argument("--keep-logs", action="store_true", help="keep the harness's run directory (it names tests)")
    s.set_defaults(func=cmd_grade)

    s = sub.add_parser("exec")
    s.add_argument("--instance", required=True)
    s.add_argument("--workspace", default=".")
    s.add_argument("--timeout", type=int, default=600)
    s.add_argument("argv", nargs=argparse.REMAINDER, help="the command, after --")
    s.set_defaults(func=cmd_exec)

    s = sub.add_parser("validate", help="grade gold, empty and unrelated patches; free")
    s.add_argument("ids", nargs="+")
    s.add_argument("--workers", type=int, default=harness.default_workers())
    s.add_argument("--timeout", type=int, default=1800)
    s.add_argument("--tag", default="validate", help="prefix of the harness run ids")
    s.set_defaults(func=cmd_validate)

    s = sub.add_parser("canary")
    s.set_defaults(func=cmd_canary)

    s = sub.add_parser("isolated", help="fail unless only this instance's files exist")
    s.add_argument("--instance", required=True)
    s.set_defaults(func=cmd_isolated)

    s = sub.add_parser("clean")
    s.add_argument("ids", nargs="*")
    s.add_argument("--all", action="store_true", help="remove every instance's files")
    s.add_argument("--images", action="store_true", help="also remove the instance images")
    s.set_defaults(func=cmd_clean)
    return p


def main(argv: list[str] | None = None) -> None:
    args = parser().parse_args(argv)
    args.func(args)


if __name__ == "__main__":
    main()
