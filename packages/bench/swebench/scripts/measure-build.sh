#!/bin/sh
# Measures, per instance and in order, image build time, network received and
# growth of the Docker disk, to size a larger run. Builds one instance at a
# time so each number is that instance's own: an instance whose environment
# an earlier one already built is much cheaper. Needs Docker via colima and
# macOS (netstat -ib); the VM's disk is read from inside it. Not part of CI.
#
#   sh packages/bench/swebench/scripts/measure-build.sh instance-id ...
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
rx() { netstat -ib | awk '$1 == "en0" && /Link/ { print $7; exit }'; }
disk() { colima ssh -- df -k /var/lib/docker | awk 'NR == 2 { print $3 }'; }
printf 'instance seconds rx_mb disk_growth_mb image\n'
for id in "$@"; do
  t0=$(date +%s); r0=$(rx); d0=$(disk)
  uv run --quiet --project "$here" python "$here/swebench_cli.py" build "$id" --workers 1 >/dev/null
  t1=$(date +%s); r1=$(rx); d1=$(disk)
  image=$(docker images --format '{{.Size}}' "swebench/sweb.eval.x86_64.$(printf %s "$id" | sed 's/__/_1776_/'):latest")
  printf '%s %s %s %s %s\n' "$id" $((t1 - t0)) $(((r1 - r0) / 1000000)) $(((d1 - d0) / 1024)) "$image"
done
