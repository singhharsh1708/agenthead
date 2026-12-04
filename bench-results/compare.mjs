// Prints the baseline vs cortex comparison for each saved run, computed from the raw JSON.
// Usage: node bench-results/compare.mjs [report.json ...]
import { readFileSync } from "node:fs";
import process from "node:process";

const log = (line) => process.stdout.write(`${line}\n`);

const files =
  process.argv.length > 2
    ? process.argv.slice(2)
    : [
        "bench-results/2026-12-05/pilot.json",
        "bench-results/2026-12-05/adaptive.json",
      ];
const pct = (cortex, baseline) => {
  const value = ((cortex - baseline) / baseline) * 100;
  return `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}%`;
};

for (const file of files) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  const { baseline: b, cortex: c } = report.summary;
  log(
    `\n${file}  model=${report.config.model}  repeats=${report.config.repeats}  contextBudget=${report.config.contextBudget}`,
  );
  log(
    `attempts ${b.attempts}/${c.attempts}  successes ${b.successes}/${c.successes}  recoveries ${c.recoveries}  noop ${c.noopAttempts ?? "n/a"}`,
  );
  log(
    `total cost  baseline ${b.totalCost}  cortex ${c.totalCost}  run ${(b.totalCost + c.totalCost).toFixed(7)}`,
  );
  log(
    `cost/success baseline ${b.costPerSuccess}  cortex ${c.costPerSuccess}  ${pct(c.costPerSuccess, b.costPerSuccess)}`,
  );
  log(
    `wall time    ${pct(c.wallTimeMs, b.wallTimeMs)}  (${(b.wallTimeMs / 1000).toFixed(1)}s vs ${(c.wallTimeMs / 1000).toFixed(1)}s)`,
  );
  log(
    `input tokens ${pct(c.inputTokens, b.inputTokens)}  (${b.inputTokens} vs ${c.inputTokens})`,
  );
  log(
    `output tokens ${pct(c.outputTokens, b.outputTokens)}  (${b.outputTokens} vs ${c.outputTokens})`,
  );
  log("task | baseline $/success | cortex $/success | change | recoveries");
  for (const t of report.tasks) {
    log(
      `${t.taskId} | ${t.baseline.costPerSuccess.toFixed(4)} | ${t.cortex.costPerSuccess.toFixed(4)} | ${pct(t.cortex.costPerSuccess, t.baseline.costPerSuccess)} | ${t.cortex.recoveries}`,
    );
  }
}
