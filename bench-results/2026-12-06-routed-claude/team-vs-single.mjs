// Team vs single cost per success from the saved routed reports, no model calls.
// Usage: node bench-results/2026-12-06-routed-claude/team-vs-single.mjs
import { readFileSync } from "node:fs";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { recomputeReport, taskPairedBootstrap } from "../compare.mjs";

const load = (name) =>
  recomputeReport(
    JSON.parse(
      readFileSync(fileURLToPath(new URL(name, import.meta.url)), "utf8"),
    ),
  );
const team = load("team.json");
const single = load("single.json");
const signed = (value) =>
  `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}%`;

for (const side of ["baseline", "agenthead"]) {
  const [t, s] = [team.summary[side], single.summary[side]];
  // Pair each task's team run (as "agenthead") with its single run (as "baseline").
  const [low, high] = taskPairedBootstrap(
    team.tasks.map((task) => ({
      agenthead: task[side],
      baseline: single.tasks.find((other) => other.taskId === task.taskId)[
        side
      ],
    })),
  );
  process.stdout.write(
    `${side}: team vs single cost/success ${signed((t.costPerSuccess / s.costPerSuccess - 1) * 100)}` +
      ` (95% CI ${signed(low)} to ${signed(high)}), wall time ${signed((t.wallTimeMs / s.wallTimeMs - 1) * 100)}` +
      `, successes ${t.successes}/${t.attempts} vs ${s.successes}/${s.attempts}\n`,
  );
}
