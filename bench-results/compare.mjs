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
    ...(attempts.some((attempt) => attempt.conductor)
      ? {
          checksPassedWhileBlocked: attempts.filter(
            (attempt) =>
              attempt.passed && attempt.conductor?.status === "block",
          ).length,
        }
      : {}),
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
    ["baseline", "agenthead"].map((side) => [
      side,
      summarize(attempts.filter((attempt) => attempt.configuration === side)),
    ]),
  );
}

function checkMetrics(actual, saved, source) {
  for (const [field, value] of Object.entries(actual)) {
    // Older routed reports did not save this aggregate; derive it from attempts.
    if (field === "checksPassedWhileBlocked" && saved[field] === undefined)
      continue;
    const expected = saved[field] ?? 0;
    assert.ok(
      typeof value === "number" && typeof expected === "number"
        ? Math.abs(value - expected) <= 1e-9 * Math.max(1, Math.abs(value))
        : value === expected,
      `${source}.${field}: recomputed ${value}, saved ${expected}`,
    );
  }
}

// Reports saved before the rename to AgentHead (everything under
// bench-results/2026-12-05*) name the treatment arm "cortex". The saved files
// stay untouched; this maps the old arm name onto the current one on read.
export function readReport(file) {
  const report = JSON.parse(readFileSync(file, "utf8"));
  const rename = (object) => {
    if (object && "cortex" in object) {
      object.agenthead = object.cortex;
      delete object.cortex;
    }
  };
  rename(report.summary);
  report.tasks?.forEach(rename);
  for (const attempt of report.attempts ?? []) {
    if (attempt.configuration === "cortex") attempt.configuration = "agenthead";
  }
  return report;
}

export function recomputeReport(report) {
  const summary = compare(report.attempts);
  for (const side of ["baseline", "agenthead"])
    checkMetrics(summary[side], report.summary[side], `summary.${side}`);
  // Preserve report.tasks order, including all repeats and failures in a task.
  const tasks = report.tasks.map((task) => {
    const result = {
      taskId: task.taskId,
      ...compare(report.attempts.filter((a) => a.taskId === task.taskId)),
    };
    for (const side of ["baseline", "agenthead"])
      checkMetrics(result[side], task[side], `tasks[${task.taskId}].${side}`);
    return result;
  });
  assert.equal(new Set(tasks.map((task) => task.taskId)).size, tasks.length);
  assert.equal(
    tasks.reduce(
      (sum, task) => sum + task.baseline.attempts + task.agenthead.attempts,
      0,
    ),
    report.attempts.length,
    "Every attempt must belong to exactly one reported task",
  );
  return { summary, tasks };
}

const percentChange = (agenthead, baseline) =>
  Number.isFinite(agenthead) && Number.isFinite(baseline) && baseline > 0
    ? (agenthead / baseline - 1) * 100
    : null;
const percent = (value) =>
  value === null
    ? "n/a"
    : `${value >= 0 ? "+" : "-"}${Math.abs(value).toFixed(1)}%`;
const pct = (agenthead, baseline) =>
  percent(percentChange(agenthead, baseline));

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
      (task) => task.baseline.attempts > 0 && task.agenthead.attempts > 0,
    ),
    "Each task must have attempts in both configurations",
  );
  const random = randomGenerator(seed);
  const changes = [];
  for (let sample = 0; sample < resamples; sample++) {
    let baselineCost = 0;
    let agentheadCost = 0;
    let baselineSuccesses = 0;
    let agentheadSuccesses = 0;
    for (let draw = 0; draw < tasks.length; draw++) {
      const task = tasks[Math.floor(random() * tasks.length)];
      baselineCost += task.baseline.totalCost;
      agentheadCost += task.agenthead.totalCost;
      baselineSuccesses += task.baseline.successes;
      agentheadSuccesses += task.agenthead.successes;
    }
    // Undefined cost/success is visible; never drop inconvenient resamples.
    if (!baselineSuccesses || !agentheadSuccesses || !baselineCost) return null;
    changes.push(
      percentChange(
        agentheadCost / agentheadSuccesses,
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
  const report = readReport(file);
  const { summary, tasks } = recomputeReport(report);
  const { baseline: b, agenthead: c } = summary;
  const ci = taskPairedBootstrap(tasks);
  log(`\n${file}`);
  log(`config ${JSON.stringify(report.config)}`);
  log("source: attempts[]; checked against summary and tasks[]");
  log(
    `attempts ${b.attempts}/${c.attempts}  successes ${b.successes}/${c.successes}  recoveries ${c.recoveries}  noop ${c.noopAttempts}`,
  );
  if (
    b.checksPassedWhileBlocked !== undefined ||
    c.checksPassedWhileBlocked !== undefined
  )
    log(
      `checks passed while BLOCK  baseline ${b.checksPassedWhileBlocked ?? 0}/${b.attempts}  agenthead ${c.checksPassedWhileBlocked ?? 0}/${c.attempts} (final conductor status block; once per attempt)`,
    );
  log(
    `total cost  baseline ${b.totalCost.toFixed(7)}  agenthead ${c.totalCost.toFixed(7)}  run ${(b.totalCost + c.totalCost).toFixed(7)}`,
  );
  log(
    `cost/success baseline ${b.costPerSuccess}  agenthead ${c.costPerSuccess}  ${pct(c.costPerSuccess, b.costPerSuccess)}`,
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
    `agenthead cheaper on ${tasks.filter((t) => t.agenthead.costPerSuccess < t.baseline.costPerSuccess).length}/${tasks.length} tasks`,
  );
  if (report.stopped) log(`stopped ${JSON.stringify(report.stopped)}`);
  log(
    `unreported cost baseline ${b.unreportedCost}  agenthead ${c.unreportedCost}`,
  );
  log("task | baseline $/success | agenthead $/success | change | recoveries");
  for (const t of tasks) {
    const cost = (value) => (Number.isFinite(value) ? value.toFixed(4) : "n/a");
    log(
      `${t.taskId} | ${cost(t.baseline.costPerSuccess)} | ${cost(t.agenthead.costPerSuccess)} | ${pct(t.agenthead.costPerSuccess, t.baseline.costPerSuccess)} | ${t.agenthead.recoveries}`,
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
