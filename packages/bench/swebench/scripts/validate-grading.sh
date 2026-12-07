#!/bin/sh
# Integration check for the SWE-bench grading path. Free: it calls no model.
#
# Builds the instance images (the slow part: minutes each, cached afterwards),
# then grades three predictions files with the official harness: the gold
# patches (must resolve), empty patches (must not) and a patch that only adds
# an unrelated file (must not). Exits 1 if any instance comes back otherwise.
# Needs Docker and uv; not run by vitest and skipped in CI.
#
#   sh packages/bench/swebench/scripts/validate-grading.sh [instance-id ...]
#
# Default instances: three from django/django and two from sympy/sympy.
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
if [ "$#" -eq 0 ]; then
  set -- django__django-11099 django__django-11133 django__django-11179 \
    sympy__sympy-20590 sympy__sympy-20801
fi
helper() { uv run --quiet --project "$here" python "$here/swebench_cli.py" "$@"; }

start=$(date +%s)
helper build "$@" --workers "${BUILD_WORKERS:-2}"
built=$(date +%s)
helper validate "$@" --workers "${GRADE_WORKERS:-4}" --tag "${TAG:-validate}"
end=$(date +%s)
echo "image build seconds: $((built - start)); validation seconds: $((end - built))" >&2
