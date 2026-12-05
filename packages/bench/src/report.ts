import type { Attempt, Configuration, RunConfig } from "./runner.js";
import { withRunDefaults } from "./runner.js";

export interface Metrics {
  attempts: number;
  successes: number;
  successRate: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  /** Codex reasoning output; included in outputTokens. */
  reasoningTokens?: number;
  /** Completed/logged Codex turns. */
  turns?: number;
  /** USD charged at worst case for calls that reported no usage; part of totalCost. */
  unreportedCost: number;
  recoveries: number;
  /** Attempts in which Cortex sent no pack; always 0 for baseline. */
  noopAttempts: number;
  /** Elapsed time of all attempts, each covering its agent and check. */
  wallTimeMs: number;
  /** Cost of all attempts, failures included, in USD. */
  totalCost: number;
  /** Cost per success = totalCost / successes; "n/a" with no successes. */
  costPerSuccess: number | "n/a";
}

export interface TaskMetrics extends Metrics {
  /** At least one attempt passed. */
  passedAny: boolean;
  /** Every attempt passed. */
  passedAll: boolean;
}

type Comparison<T> = Record<Configuration, T>;
type Summary = Metrics & {
  tasks: number;
  /** Tasks where at least one attempt passed in this configuration. */
  tasksSolved: number;
};

/** Why a run ended before all of its attempts ran. */
export interface Stopped {
  plannedAttempts: number;
  reason: string;
}

export interface Report {
  config: RunConfig;
  /** Codex cost fields are API-equivalent estimates, never subscription invoices. */
  costBasis?: "estimated";
  /** Present when the run stopped before every planned attempt ran. */
  stopped?: Stopped;
  summary: Comparison<Summary>;
  groups: (Comparison<Metrics> & { group: string })[];
  tasks: (Comparison<TaskMetrics> & { group: string; taskId: string })[];
  attempts: Attempt[];
}

function summarize(attempts: readonly Attempt[]): Metrics {
  let successes = 0;
  let totalCost = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let cachedTokens = 0;
  let cacheWriteTokens = 0;
  let unreportedCost = 0;
  let recoveries = 0;
  let noopAttempts = 0;
  let wallTimeMs = 0;
  for (const attempt of attempts) {
    if (attempt.passed) successes++;
    totalCost += attempt.cost;
    inputTokens += attempt.inputTokens;
    outputTokens += attempt.outputTokens;
    cachedTokens += attempt.cachedTokens;
    cacheWriteTokens += attempt.cacheWriteTokens;
    unreportedCost += attempt.unreportedCost;
    recoveries += attempt.recoveries;
    if (attempt.noop) noopAttempts++;
    wallTimeMs += attempt.wallTimeMs;
  }
  const codexTelemetry = attempts.some(
    (attempt) => attempt.reasoningTokens !== undefined,
  )
    ? {
        reasoningTokens: attempts.reduce(
          (sum, attempt) => sum + (attempt.reasoningTokens ?? 0),
          0,
        ),
        turns: attempts.reduce((sum, attempt) => sum + attempt.turns, 0),
      }
    : {};
  return {
    ...codexTelemetry,
    attempts: attempts.length,
    successes,
    successRate: attempts.length ? successes / attempts.length : 0,
    inputTokens,
    outputTokens,
    cachedTokens,
    cacheWriteTokens,
    unreportedCost,
    recoveries,
    noopAttempts,
    wallTimeMs,
    totalCost,
    costPerSuccess: successes ? totalCost / successes : "n/a",
  };
}

function compare<T>(build: (configuration: Configuration) => T): Comparison<T> {
  return { baseline: build("baseline"), cortex: build("cortex") };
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

export function buildReport(
  config: RunConfig,
  attempts: Attempt[],
  stopped?: Stopped,
): Report {
  const groups: Report["groups"] = [];
  const tasks: Report["tasks"] = [];
  const selected = (entries: Attempt[], configuration: Configuration) =>
    entries.filter((attempt) => attempt.configuration === configuration);
  for (const [group, groupAttempts] of groupBy(attempts, "group")) {
    groups.push({
      group,
      ...compare((configuration) =>
        summarize(selected(groupAttempts, configuration)),
      ),
    });
    for (const [taskId, taskAttempts] of groupBy(groupAttempts, "taskId")) {
      tasks.push({
        group,
        taskId,
        ...compare((configuration): TaskMetrics => {
          const metrics = summarize(selected(taskAttempts, configuration));
          return {
            ...metrics,
            passedAny: metrics.successes > 0,
            passedAll:
              metrics.attempts > 0 && metrics.successes === metrics.attempts,
          };
        }),
      });
    }
  }
  return {
    config: withRunDefaults(config),
    ...(config.agent === "codex" ? { costBasis: "estimated" as const } : {}),
    ...(stopped ? { stopped } : {}),
    summary: compare((configuration) => ({
      ...summarize(selected(attempts, configuration)),
      tasks: tasks.filter((task) => task[configuration].attempts > 0).length,
      tasksSolved: tasks.filter((task) => task[configuration].passedAny).length,
    })),
    groups,
    tasks,
    attempts,
  };
}

const COST_FIELDS = new Set([
  "cost",
  "totalCost",
  "costPerSuccess",
  "unreportedCost",
]);

/** Round to 12 significant digits, dropping float noise such as 0.30000000000000004. */
export function roundCost(value: number): number {
  return Number(value.toPrecision(12));
}

/** Cost fields are rounded to 12 significant digits; counts remain exact. */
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
const seconds = new Intl.NumberFormat("en-US", {
  useGrouping: false,
  maximumFractionDigits: 1,
});

function cells(
  metrics: Metrics | TaskMetrics,
  codex = false,
): (string | number)[] {
  return [
    metrics.attempts,
    metrics.successes,
    percent.format(metrics.successRate),
    dollars.format(metrics.totalCost),
    metrics.costPerSuccess === "n/a"
      ? "n/a"
      : dollars.format(metrics.costPerSuccess),
    metrics.inputTokens,
    metrics.outputTokens,
    ...(codex
      ? [
          metrics.cachedTokens,
          metrics.cacheWriteTokens,
          metrics.reasoningTokens ?? 0,
          metrics.turns ?? 0,
        ]
      : []),
    metrics.recoveries,
    metrics.noopAttempts,
    seconds.format(metrics.wallTimeMs / 1000),
    ...("passedAny" in metrics
      ? [metrics.passedAny ? "yes" : "no", metrics.passedAll ? "yes" : "no"]
      : ["", ""]),
  ];
}

function row(values: (string | number)[]): string {
  const escaped = values.map((cell) =>
    String(cell)
      .replaceAll("\\", "\\\\")
      .replaceAll("|", "\\|")
      .replace(/[\r\n]+/g, " "),
  );
  return `| ${escaped.join(" | ")} |`;
}

export function renderMarkdown(report: Report): string {
  const codex = report.config.agent === "codex";
  const headings = [
    "Attempts",
    "Successes",
    "Success rate",
    codex ? "Estimated total cost (USD)" : "Total cost (USD)",
    codex ? "Estimated cost per success (USD)" : "Cost per success (USD)",
    "Input tokens",
    "Output tokens",
    ...(codex
      ? [
          "Cached input tokens",
          "Cache-write input tokens",
          "Reasoning output tokens",
          "Turns",
        ]
      : []),
    "Recoveries",
    "Noop attempts",
    "Wall time (s)",
    "Passed any",
    "Passed all",
  ];
  const errors = report.attempts.flatMap((attempt) =>
    attempt.error === undefined
      ? []
      : [
          row([
            attempt.group,
            attempt.taskId,
            attempt.configuration,
            attempt.repeat,
            attempt.error,
          ]),
        ],
  );
  return [
    row([
      "Scope",
      "Group",
      "Task",
      ...headings.map((heading) => `baseline ${heading}`),
      ...headings.map((heading) => `cortex ${heading}`),
    ]),
    row([
      "---",
      "---",
      "---",
      ...Array<string>(headings.length * 2).fill("---:"),
    ]),
    row([
      "Overall",
      "",
      "",
      ...cells(report.summary.baseline, codex),
      ...cells(report.summary.cortex, codex),
    ]),
    ...report.groups.map((group) =>
      row([
        "Group",
        group.group,
        "",
        ...cells(group.baseline, codex),
        ...cells(group.cortex, codex),
      ]),
    ),
    ...report.tasks.map((task) =>
      row([
        "Task",
        task.group,
        task.taskId,
        ...cells(task.baseline, codex),
        ...cells(task.cortex, codex),
      ]),
    ),
    "",
    ...(codex
      ? [
          "Codex costs are estimated API-equivalent USD from the configured pricing table. Subscription runs have no per-call bill. Unreported usage is unknown and excluded from the estimate; reasoning tokens are included in output tokens.",
          "",
        ]
      : []),
    "Cost per success = total cost of all attempts / successful attempts, separately for each configuration.",
    "",
    `Cortex sent no pack (noop) in ${report.summary.cortex.noopAttempts} of ${report.summary.cortex.attempts} attempts; those attempts got baseline's input.`,
    "",
    `Tasks solved at least once: baseline ${report.summary.baseline.tasksSolved} of ${report.summary.baseline.tasks}; cortex ${report.summary.cortex.tasksSolved} of ${report.summary.cortex.tasks}.`,
    "",
    ...(report.config.runBudget === undefined
      ? []
      : [
          `Run budget: spent ${dollars.format(report.summary.baseline.totalCost + report.summary.cortex.totalCost)} of ${dollars.format(report.config.runBudget)} USD.`,
          "",
        ]),
    ...(report.stopped
      ? [
          `Stopped early: ${report.attempts.length} of ${report.stopped.plannedAttempts} planned attempts ran. ${report.stopped.reason}`,
          "",
        ]
      : []),
    ...(errors.length === 0
      ? []
      : [
          "Adapter errors:",
          "",
          row(["Group", "Task", "Configuration", "Repeat", "Error"]),
          row(["---", "---", "---", "---:", "---"]),
          ...errors,
          "",
        ]),
  ].join("\n");
}
