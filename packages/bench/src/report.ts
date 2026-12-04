import type { Attempt, RunConfig } from "./runner.js";

export interface Metrics {
  attempts: number;
  successes: number;
  successRate: number;
  /** Cost of all attempts, failures included, in USD. */
  totalCost: number;
  /** Cost per success = totalCost / successes; "n/a" with no successes. */
  costPerSuccess: number | "n/a";
}

export interface TaskMetrics extends Metrics {
  group: string;
  taskId: string;
  /** At least one attempt passed. */
  passedAny: boolean;
  /** Every attempt passed. */
  passedAll: boolean;
}

export interface Report {
  config: RunConfig;
  summary: Metrics & {
    /** Number of tasks run. */
    tasks: number;
    /** Tasks where at least one attempt passed. */
    tasksSolved: number;
  };
  groups: (Metrics & { group: string })[];
  tasks: TaskMetrics[];
  attempts: Attempt[];
}

function summarize(attempts: Attempt[]): Metrics {
  let successes = 0;
  let totalCost = 0;
  for (const attempt of attempts) {
    if (attempt.passed) successes++;
    totalCost += attempt.cost;
  }
  return {
    attempts: attempts.length,
    successes,
    successRate: attempts.length ? successes / attempts.length : 0,
    totalCost,
    costPerSuccess: successes ? totalCost / successes : "n/a",
  };
}

function groupBy(attempts: Attempt[], key: "group" | "taskId") {
  const buckets = new Map<string, Attempt[]>();
  for (const attempt of attempts) {
    const bucket = buckets.get(attempt[key]);
    if (bucket) bucket.push(attempt);
    else buckets.set(attempt[key], [attempt]);
  }
  return buckets;
}

export function buildReport(config: RunConfig, attempts: Attempt[]): Report {
  const groups: Report["groups"] = [];
  const tasks: Report["tasks"] = [];
  for (const [group, groupAttempts] of groupBy(attempts, "group")) {
    groups.push({ group, ...summarize(groupAttempts) });
    for (const [taskId, taskAttempts] of groupBy(groupAttempts, "taskId")) {
      const metrics = summarize(taskAttempts);
      tasks.push({
        group,
        taskId,
        ...metrics,
        passedAny: metrics.successes > 0,
        passedAll: metrics.successes === metrics.attempts,
      });
    }
  }
  return {
    config,
    summary: {
      ...summarize(attempts),
      tasks: tasks.length,
      tasksSolved: tasks.filter((task) => task.passedAny).length,
    },
    groups,
    tasks,
    attempts,
  };
}

const COST_FIELDS = new Set(["cost", "totalCost", "costPerSuccess"]);

/** Round to 12 significant digits, dropping float noise such as 0.30000000000000004. */
export function roundCost(value: number): number {
  return Number(value.toPrecision(12));
}

/**
 * The JSON written to disk. Cost fields are rounded to 12 significant digits;
 * everything else is as recorded.
 */
export function serializeReport(report: Report): string {
  return (
    JSON.stringify(
      report,
      (key, value: unknown) =>
        COST_FIELDS.has(key) && typeof value === "number"
          ? roundCost(value)
          : value,
      2,
    ) + "\n"
  );
}

const percent = new Intl.NumberFormat("en-US", {
  style: "percent",
  maximumFractionDigits: 2,
});
const dollars = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  maximumSignificantDigits: 8,
});

function row(
  scope: string,
  group: string,
  task: string,
  metrics: Metrics,
  passed: [string, string] = ["", ""],
): string {
  const { attempts, successes, successRate, totalCost, costPerSuccess } =
    metrics;
  const cells = [
    scope,
    group,
    task,
    attempts,
    successes,
    percent.format(successRate),
    dollars.format(totalCost),
    costPerSuccess === "n/a" ? "n/a" : dollars.format(costPerSuccess),
    ...passed,
  ].map((cell) =>
    String(cell)
      .replaceAll("\\", "\\\\")
      .replaceAll("|", "\\|")
      .replace(/[\r\n]+/g, " "),
  );
  return `| ${cells.join(" | ")} |`;
}

export function renderMarkdown(report: Report): string {
  return [
    "| Scope | Group | Task | Attempts | Successes | Success rate | Total cost (USD) | Cost per success (USD) | Passed any | Passed all |",
    "| --- | --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- |",
    row("Overall", "", "", report.summary),
    ...report.groups.map((g) => row("Group", g.group, "", g)),
    ...report.tasks.map((t) =>
      row("Task", t.group, t.taskId, t, [
        t.passedAny ? "yes" : "no",
        t.passedAll ? "yes" : "no",
      ]),
    ),
    "",
    "Cost per success = total cost of all attempts / successful attempts.",
    "",
    `Tasks solved at least once: ${report.summary.tasksSolved} of ${report.summary.tasks}.`,
    "",
  ].join("\n");
}
