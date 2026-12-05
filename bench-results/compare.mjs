// Recompute saved comparisons from attempts, checking the report's aggregates.
// Usage: node bench-results/compare.mjs [report.json ...]
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const log = (line) => process.stdout.write(`${line}\n`);
const fields = [
  "inputTokens",
  "outputTokens",
  "cachedTokens",
  "cacheWriteTokens",
  "unreportedCost",
  "recoveries",
  "wallTimeMs",
];

function summarize(attempts) {
  const successes = attempts.filter((attempt) => attempt.passed).length;
  const totalCost = attempts.reduce((sum, attempt) => sum + attempt.cost, 0);
  return {
    attempts: attempts.length,
    successes,
    totalCost,
    costPerSuccess: successes ? totalCost / successes : "n/a",
    noopAttempts: attempts.filter((attempt) => attempt.noop).length,
    ...Object.fromEntries(
      fields.map((field) => [
        field,
        attempts.reduce((sum, attempt) => sum + (attempt[field] ?? 0), 0),
      ]),
    ),
  };
}

function compare(attempts) {
  return Object.fromEntries(
    ["baseline", "cortex"].map((side) => [
      side,
      summarize(attempts.filter((attempt) => attempt.configuration === side)),
    ]),
  );
}

function checkMetrics(actual, saved, source) {
  for (const [field, value] of Object.entries(actual)) {
    const expected = saved[field] ?? 0;
    assert.ok(
      typeof value === "number" && typeof expected === "number"
        ? Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(value))
        : value === expected,
      `${source}.${field}: recomputed ${value}, saved ${expected}`,
    );
  }
}

export function recomputeReport(report) {
  const summary = compare(report.attempts);
  for (const side of ["baseline", "cortex"])
    checkMetrics(summary[side], report.summary[side], `summary.${side}`);
  // Preserve report.tasks order, including all repeats and failures in a task.
  const tasks = report.tasks.map((task) => {
    const result = {
      taskId: task.taskId,
      ...compare(report.attempts.filter((a) => a.taskId === task.taskId)),
    };
    for (const side of ["baseline", "cortex"])
      checkMetrics(result[side], task[side], `tasks[${task.taskId}].${side}`);
    return result;
  });
  assert.equal(new Set(tasks.map((task) => task.taskId)).size, tasks.length);
  assert.equal(
    tasks.reduce(
      (sum, task) => sum + task.baseline.attempts + task.cortex.attempts,
      0,
    ),
    report.attempts.length,
    "Every attempt must belong to exactly one reported task",
  );
  return { summary, tasks };
}

const percentChange = (cortex, baseline) =>
  Number.isFinite(cortex) && Number.isFinite(baseline) && baseline > 0
    ? (cortex / baseline - 1) * 100
    : null;
const percent = (value) =>
  value === null
    ? "n/a"
    : `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}%`;
const pct = (cortex, baseline) => percent(percentChange(cortex, baseline));

// Mulberry32: explicit unsigned 32-bit arithmetic, fresh seed per report.
function randomGenerator(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

export function taskPairedBootstrap(
  tasks,
  { resamples = 20_000, seed = 1 } = {},
) {
  assert.ok(tasks.length > 0, "Need at least one paired task");
  assert.ok(Number.isInteger(resamples) && resamples >= 2);
  assert.ok(Number.isInteger(seed) && seed >= 0 && seed < 2 ** 32);
  assert.ok(
    tasks.every(
      (task) => task.baseline.attempts > 0 && task.cortex.attempts > 0,
    ),
    "Each task must have attempts in both configurations",
  );
  const random = randomGenerator(seed);
  const changes = [];
  for (let sample = 0; sample < resamples; sample++) {
    let baselineCost = 0;
    let cortexCost = 0;
    let baselineSuccesses = 0;
    let cortexSuccesses = 0;
    for (let draw = 0; draw < tasks.length; draw++) {
      const task = tasks[Math.floor(random() * tasks.length)];
      baselineCost += task.baseline.totalCost;
      cortexCost += task.cortex.totalCost;
      baselineSuccesses += task.baseline.successes;
      cortexSuccesses += task.cortex.successes;
    }
    // Undefined cost/success is visible; never drop inconvenient resamples.
    if (!baselineSuccesses || !cortexSuccesses || !baselineCost) return null;
    changes.push(
      percentChange(
        cortexCost / cortexSuccesses,
        baselineCost / baselineSuccesses,
      ),
    );
  }
  changes.sort((a, b) => a - b);
  // Linear interpolation at (n - 1) * p (the type-7 sample quantile).
  const quantile = (p) => {
    const index = (changes.length - 1) * p;
    const lower = Math.floor(index);
    return (
      changes[lower] + (changes[lower + 1] - changes[lower]) * (index - lower)
    );
  };
  return [quantile(0.025), quantile(0.975)];
}

export function printReport(file) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  const { summary, tasks } = recomputeReport(report);
  const { baseline: b, cortex: c } = summary;
  const ci = taskPairedBootstrap(tasks);
  log(`\n${file}`);
  log(`config ${JSON.stringify(report.config)}`);
  log("source: attempts[]; checked against summary and tasks[]");
  log(
    `attempts ${b.attempts}/${c.attempts}  successes ${b.successes}/${c.successes}  recoveries ${c.recoveries}  noop ${c.noopAttempts}`,
  );
  log(
    `total cost  baseline ${b.totalCost.toFixed(7)}  cortex ${c.totalCost.toFixed(7)}  run ${(b.totalCost + c.totalCost).toFixed(7)}`,
  );
  log(
    `cost/success baseline ${b.costPerSuccess}  cortex ${c.costPerSuccess}  ${pct(c.costPerSuccess, b.costPerSuccess)}`,
  );
  log(
    `95% task-paired bootstrap CI ${ci ? ci.map(percent).join(" to ") : "n/a (undefined cost/success)"}  (20000 resamples, seed 1, Mulberry32, report task order, type-7 percentiles)`,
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
  log(
    `cortex cheaper on ${tasks.filter((t) => t.cortex.costPerSuccess < t.baseline.costPerSuccess).length}/${tasks.length} tasks`,
  );
  if (report.stopped) log(`stopped ${JSON.stringify(report.stopped)}`);
  log(
    `unreported cost baseline ${b.unreportedCost}  cortex ${c.unreportedCost}`,
  );
  log("task | baseline $/success | cortex $/success | change | recoveries");
  for (const t of tasks) {
    const cost = (value) => (Number.isFinite(value) ? value.toFixed(4) : "n/a");
    log(
      `${t.taskId} | ${cost(t.baseline.costPerSuccess)} | ${cost(t.cortex.costPerSuccess)} | ${pct(t.cortex.costPerSuccess, t.baseline.costPerSuccess)} | ${t.cortex.recoveries}`,
    );
  }
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  const files =
    process.argv.length > 2
      ? process.argv.slice(2)
      : [
          "bench-results/2026-12-05/pilot.json",
          "bench-results/2026-12-05/adaptive.json",
          "bench-results/2026-12-05-cold/cold-default.json",
          "bench-results/2026-12-05-cold/cold-loop-3x.json",
          "bench-results/2026-12-05-cold/cold-loop-5x.json",
          "bench-results/2026-12-05-codex/codex-pilot.json",
          "bench-results/2026-12-05-codex/codex-3x.json",
        ];
  for (const file of files) printReport(file);
}
