import type { PackRecord } from "./context.js";
import type { Configuration } from "./runner.js";
import {
  clusteredBootstrap,
  BOOTSTRAP_RESAMPLES,
  BOOTSTRAP_SEED,
} from "./stats.js";

export type GradeStatus = "resolved" | "unresolved" | "empty_patch" | "error";

/** One graded attempt: an arm run once on one instance. */
export interface SwebenchRecord {
  instanceId: string;
  repo: string;
  /** Names the run (agent, model, switches); series are `${label}/${arm}`. */
  label: string;
  arm: Configuration;
  repeat: number;
  status: GradeStatus;
  /** The official harness's verdict. Only this decides success. */
  resolved: boolean;
  /** Resolved, and any conductor verification also ended well (SHIP, repro verified). */
  verifiedSuccess: boolean;
  /** USD priced from reported usage; zero for the oracle validation agents. */
  cost: number;
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  wallTimeMs: number;
  /** The harness could not run the instance (build or infrastructure failure). */
  infraFailure?: boolean;
  /** Why the attempt touched grading-only data. It counts as unresolved, whatever the harness said. */
  contaminated?: string[];
  /** Why the attempt did not finish cleanly (timeout, adapter error, budget). */
  attemptError?: string;
  /** The conductor ran out of token budget. With a resolved patch it measures the budget, not the agent. */
  stoppedOnBudget?: true;
  /** An implement call timed out leaving a patch that no review passed; not a failure. */
  unverifiedPatch?: true;
  /** Some usage was estimated, so the cost is a lower bound. */
  costEstimated?: true;
  /** A call timed out: spend after its last reported usage is missing from the cost. */
  costLowerBound?: true;
  /** The conductor's final status, for routed runs. */
  conductorStatus?: string;
  tokensByRole?: Record<"plan" | "implement" | "verify", number>;
  /** Characters of the plan text. */
  planChars?: number;
  planOverdraft?: { planTokens: number; effectiveBudgetTokens: number };
  /** Per conductor call: where the tokens went. */
  calls?: {
    role: string;
    round: number;
    tokens: number;
    turns?: number;
    outputChars?: number;
    timedOut?: true;
    usageSource?: string;
  }[];
  /** What the AgentHead arm was shown; paths and sizes, never file text. */
  pack?: PackRecord;
}

export type Interval = [number, number] | null;

/**
 * An attempt is in the resolve rate unless the harness reported an infrastructure
 * failure (the instance could not run, so it says nothing about the agent). A harness
 * `error` (a patch that does not apply, tests that hang past the timeout) is
 * unresolved, as on the official leaderboard. Spend is kept for every attempt.
 */
export const isCounted = (r: SwebenchRecord): boolean => !r.infraFailure;

/** Resolved by the harness and never touched grading-only data. A contaminated success is not one. */
export const isCredited = (r: SwebenchRecord): boolean =>
  r.resolved && !(r.contaminated?.length ?? 0);

export interface TaskTotals {
  instanceId: string;
  /** Counted attempts (see isCounted). */
  attempts: number;
  /** Every attempt run, counted or not. */
  ran: number;
  resolved: number;
  verified: number;
  cost: number;
}

export interface SeriesSummary {
  series: string;
  tasks: number;
  /** Attempts that count: graded and clean. The resolve rate's denominator. */
  attempts: number;
  /** Every attempt run, counted or not; the cost's denominator. */
  attemptsRun: number;
  resolved: number;
  verifiedSuccesses: number;
  /** Counted as unresolved: the agent touched grading-only data. The series is suspect if any. */
  contaminated: number;
  /** Counted as unresolved: the harness gave no verdict (patch did not apply, tests timed out). */
  errors: number;
  /** Not counted at all: the harness reported an infrastructure failure. */
  infraFailures: number;
  /** Attempts (counted or not) that ended on the token budget. */
  budgetStops: number;
  /** Of those, the ones whose patch the harness resolved: the budget, not the agent, ended them. */
  budgetStopsResolved: number;
  /** Attempts whose implement call timed out leaving a patch that no review passed. */
  unverifiedPatches: number;
  /** Attempts whose cost is a lower bound: usage was estimated, or a call timed out. */
  costLowerBoundAttempts: number;
  resolveRate: number;
  resolveRateCi: Interval;
  totalCost: number;
  meanCostPerAttempt: number;
  /** Total cost, failures included, over resolved attempts; null with none. */
  costPerResolved: number | null;
  costPerResolvedCi: Interval;
  costPerVerifiedSuccess: number | null;
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  outputTokens: number;
  wallTimeMs: number;
  pareto: boolean;
}

export interface PairedDifference {
  treatment: string;
  control: string;
  /** Instances present in both series. */
  tasks: number;
  /** Instances where the two sides have different numbers of counted attempts. */
  unequalAttemptTasks: number;
  /** Treatment minus control, in percentage points. */
  resolveRateDiffPp: number;
  resolveRateDiffCi: Interval;
  /** Treatment over control cost per resolved, minus one, in percent; null if undefined. */
  costPerResolvedChangePct: number | null;
  costPerResolvedChangeCi: Interval;
}

export interface SwebenchReport {
  kind: "swebench-verified";
  /** Opaque run description: dataset digest, seed, agent, flags. */
  runs: unknown[];
  bootstrap: { resamples: number; seed: number; method: string };
  /** Series in which an agent touched grading-only data; their results are suspect. */
  suspect: string[];
  /** Things to read before the numbers: a budget that decided results, early stops. */
  warnings: string[];
  series: SeriesSummary[];
  paired: PairedDifference[];
  tasks: {
    instanceId: string;
    repo: string;
    results: Record<string, TaskTotals>;
  }[];
  records: SwebenchRecord[];
}

const seriesKey = (r: SwebenchRecord) => `${r.label}/${r.arm}`;

function groupTasks(records: readonly SwebenchRecord[]): TaskTotals[] {
  const by = new Map<string, TaskTotals>();
  for (const r of records) {
    const task = by.get(r.instanceId) ?? {
      instanceId: r.instanceId,
      attempts: 0,
      ran: 0,
      resolved: 0,
      verified: 0,
      cost: 0,
    };
    task.ran++;
    task.cost += r.cost;
    if (isCounted(r)) {
      task.attempts++;
      task.resolved += isCredited(r) ? 1 : 0;
      task.verified += isCredited(r) && r.verifiedSuccess ? 1 : 0;
    }
    by.set(r.instanceId, task);
  }
  return [...by.values()].sort((a, b) =>
    a.instanceId < b.instanceId ? -1 : 1,
  );
}

const sum = (
  tasks: readonly TaskTotals[],
  field: "attempts" | "ran" | "resolved" | "verified" | "cost",
) => tasks.reduce((total, task) => total + task[field], 0);

const ratio = (top: number, bottom: number) =>
  bottom > 0 ? top / bottom : undefined;

export function summarizeSeries(
  series: string,
  records: readonly SwebenchRecord[],
): Omit<SeriesSummary, "pareto"> {
  const tasks = groupTasks(records);
  const attempts = sum(tasks, "attempts");
  const resolved = sum(tasks, "resolved");
  const verified = sum(tasks, "verified");
  const totalCost = sum(tasks, "cost");
  const add = (
    field:
      | "inputTokens"
      | "cachedTokens"
      | "cacheWriteTokens"
      | "outputTokens"
      | "wallTimeMs",
  ) => records.reduce((total, r) => total + r[field], 0);
  return {
    series,
    tasks: tasks.length,
    attempts,
    attemptsRun: sum(tasks, "ran"),
    resolved,
    verifiedSuccesses: verified,
    contaminated: records.filter((r) => r.contaminated?.length).length,
    errors: records.filter((r) => r.status === "error" && !r.infraFailure)
      .length,
    infraFailures: records.filter((r) => r.infraFailure).length,
    budgetStops: records.filter((r) => r.stoppedOnBudget).length,
    budgetStopsResolved: records.filter(
      (r) => r.stoppedOnBudget && isCredited(r),
    ).length,
    unverifiedPatches: records.filter((r) => r.unverifiedPatch).length,
    costLowerBoundAttempts: records.filter(
      (r) => r.costEstimated || r.costLowerBound,
    ).length,
    resolveRate: attempts ? resolved / attempts : 0,
    resolveRateCi: clusteredBootstrap(tasks, (s) =>
      ratio(sum(s, "resolved"), sum(s, "attempts")),
    ),
    totalCost,
    meanCostPerAttempt: sum(tasks, "ran") ? totalCost / sum(tasks, "ran") : 0,
    costPerResolved: resolved ? totalCost / resolved : null,
    costPerResolvedCi: clusteredBootstrap(tasks, (s) =>
      ratio(sum(s, "cost"), sum(s, "resolved")),
    ),
    costPerVerifiedSuccess: verified ? totalCost / verified : null,
    inputTokens: add("inputTokens"),
    cachedTokens: add("cachedTokens"),
    cacheWriteTokens: add("cacheWriteTokens"),
    outputTokens: add("outputTokens"),
    wallTimeMs: add("wallTimeMs"),
  };
}

/**
 * Cost against resolve rate, per series: a point is on the Pareto frontier
 * unless another costs no more per attempt, resolves no less, and is strictly
 * better on at least one. Equal points are all kept.
 */
export function paretoFrontier(
  points: readonly { cost: number; rate: number }[],
): boolean[] {
  return points.map((p, i) =>
    points.every(
      (q, j) =>
        i === j ||
        !(
          q.cost <= p.cost &&
          q.rate >= p.rate &&
          (q.cost < p.cost || q.rate > p.rate)
        ),
    ),
  );
}

export function pairedDifference(
  treatment: string,
  control: string,
  records: readonly SwebenchRecord[],
): PairedDifference {
  const a = groupTasks(records.filter((r) => seriesKey(r) === treatment));
  const b = new Map(
    groupTasks(records.filter((r) => seriesKey(r) === control)).map((t) => [
      t.instanceId,
      t,
    ]),
  );
  const pairs = a
    .filter((t) => b.has(t.instanceId))
    .map((t) => ({ t, c: b.get(t.instanceId)! }));
  if (pairs.length === 0)
    throw new RangeError(`No instances in both ${treatment} and ${control}`);
  const tasksOf =
    (side: "t" | "c") => (s: readonly { t: TaskTotals; c: TaskTotals }[]) =>
      s.map((pair) => pair[side]);
  const rateDiff = (s: readonly { t: TaskTotals; c: TaskTotals }[]) => {
    const t = ratio(
      sum(tasksOf("t")(s), "resolved"),
      sum(tasksOf("t")(s), "attempts"),
    );
    const c = ratio(
      sum(tasksOf("c")(s), "resolved"),
      sum(tasksOf("c")(s), "attempts"),
    );
    return t === undefined || c === undefined ? undefined : (t - c) * 100;
  };
  const costChange = (s: readonly { t: TaskTotals; c: TaskTotals }[]) => {
    const t = ratio(
      sum(tasksOf("t")(s), "cost"),
      sum(tasksOf("t")(s), "resolved"),
    );
    const c = ratio(
      sum(tasksOf("c")(s), "cost"),
      sum(tasksOf("c")(s), "resolved"),
    );
    return t === undefined || c === undefined || c === 0
      ? undefined
      : (t / c - 1) * 100;
  };
  return {
    treatment,
    control,
    tasks: pairs.length,
    unequalAttemptTasks: pairs.filter(({ t, c }) => t.attempts !== c.attempts)
      .length,
    resolveRateDiffPp: rateDiff(pairs) ?? 0,
    resolveRateDiffCi: clusteredBootstrap(pairs, rateDiff),
    costPerResolvedChangePct: costChange(pairs) ?? null,
    costPerResolvedChangeCi: clusteredBootstrap(pairs, costChange),
  };
}

/** More attempts than this share ending on the token budget makes the series a test of the budget. */
export const BUDGET_STOP_WARN_SHARE = 0.2;

export function buildSwebenchReport(
  records: readonly SwebenchRecord[],
  runs: unknown[] = [],
  notices: readonly string[] = [],
): SwebenchReport {
  const keys = [...new Set(records.map(seriesKey))].sort();
  const summaries = keys.map((key) =>
    summarizeSeries(
      key,
      records.filter((r) => seriesKey(r) === key),
    ),
  );
  const frontier = paretoFrontier(
    summaries.map((s) => ({ cost: s.meanCostPerAttempt, rate: s.resolveRate })),
  );
  // Within each run label, the pack arm is the treatment and the no-pack arm the control.
  const paired: PairedDifference[] = [];
  for (const label of [...new Set(records.map((r) => r.label))].sort()) {
    const treatment = `${label}/agenthead`;
    const control = `${label}/baseline`;
    if (keys.includes(treatment) && keys.includes(control))
      paired.push(pairedDifference(treatment, control, records));
  }
  const warnings = [...notices];
  for (const s of summaries) {
    if (s.attemptsRun && s.budgetStops / s.attemptsRun > BUDGET_STOP_WARN_SHARE)
      warnings.push(
        `${s.series}: ${s.budgetStops} of ${s.attemptsRun} attempts (${pct(s.budgetStops / s.attemptsRun)}) stopped on the token budget, ${s.budgetStopsResolved} of them with a resolved patch. A verified success then means the budget allowed a review, not that the change was correct: raise --budget-tokens before reading this series.`,
      );
    if (s.costLowerBoundAttempts)
      warnings.push(
        `${s.series}: the cost of ${s.costLowerBoundAttempts} attempt${s.costLowerBoundAttempts === 1 ? "" : "s"} is a lower bound (usage was estimated or a call timed out before it reported), so cost per resolved is understated.`,
      );
  }
  const instances = new Map<string, string>();
  for (const r of records) instances.set(r.instanceId, r.repo);
  return {
    kind: "swebench-verified",
    runs,
    bootstrap: {
      resamples: BOOTSTRAP_RESAMPLES,
      seed: BOOTSTRAP_SEED,
      method:
        "95% task-clustered bootstrap: instances are drawn with replacement and keep all their repeats; Mulberry32, report task order, type-7 percentiles; an undefined statistic in any resample gives n/a",
    },
    suspect: summaries.filter((s) => s.contaminated).map((s) => s.series),
    warnings,
    series: summaries.map((s, i) => ({ ...s, pareto: frontier[i]! })),
    paired,
    tasks: [...instances]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([instanceId, repo]) => ({
        instanceId,
        repo,
        results: Object.fromEntries(
          keys.map((key) => [
            key,
            groupTasks(
              records.filter(
                (r) => seriesKey(r) === key && r.instanceId === instanceId,
              ),
            )[0] ?? {
              instanceId,
              attempts: 0,
              ran: 0,
              resolved: 0,
              verified: 0,
              cost: 0,
            },
          ]),
        ),
      })),
    records: [...records],
  };
}

const usd = (v: number | null) => (v === null ? "n/a" : `$${v.toFixed(4)}`);
const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
const interval = (ci: Interval, format: (v: number) => string) =>
  ci ? `${format(ci[0])} to ${format(ci[1])}` : "n/a";
const signed = (v: number, digits = 1) =>
  `${v >= 0 ? "+" : "-"}${Math.abs(v).toFixed(digits)}`;

export function renderSwebenchMarkdown(report: SwebenchReport): string {
  const lines = ["# SWE-bench Verified", ""];
  // What the agents' Bash could do shapes what a result means; say it first.
  const policies = new Set<string>();
  for (const run of report.runs) {
    const { label, toolPolicy } = (run ?? {}) as {
      label?: string;
      toolPolicy?: string;
    };
    if (toolPolicy) policies.add(`${label ?? "run"}: ${toolPolicy}`);
  }
  if (policies.size)
    lines.push(...[...policies].map((p) => `**Tool policy** (${p})`), "");
  for (const series of report.suspect) {
    const s = report.series.find((x) => x.series === series)!;
    lines.push(
      `> **SUSPECT: ${series} has ${s.contaminated} contaminated attempt${s.contaminated === 1 ? "" : "s"}.** An agent's output or patch named grading-only data. Those attempts count as unresolved, but the agent may have seen answers in others the scan could not see. Do not read this series as a result.`,
      "",
    );
  }
  for (const warning of report.warnings ?? [])
    lines.push(`> **Warning:** ${warning}`, "");
  lines.push(
    "Resolved comes only from the official SWE-bench harness, run locally in Docker. Cost is priced from reported usage and counts every attempt run. Attempts is every attempt except those the harness could not run (infrastructure failures); a harness error and a contaminated attempt count as unresolved.",
    "",
    "## Results by series",
    "",
    "| Series | Tasks | Attempts | Resolved | Rate | 95% CI | Cost | Cost per resolved | 95% CI | Cost per verified | Pareto |",
    "| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | ---: | :-: |",
  );
  for (const s of report.series)
    lines.push(
      `| ${s.series} | ${s.tasks} | ${s.attempts} | ${s.resolved} | ${pct(s.resolveRate)} | ${interval(s.resolveRateCi, pct)} | ${usd(s.totalCost)} | ${usd(s.costPerResolved)} | ${interval(s.costPerResolvedCi, usd)} | ${usd(s.costPerVerifiedSuccess)} | ${s.pareto ? "yes" : ""} |`,
    );
  const flagged = report.series.filter(
    (s) => s.contaminated || s.errors || s.infraFailures,
  );
  if (flagged.length)
    lines.push(
      "",
      "Attempts the rate treats specially (their cost counts either way):",
      "",
      "| Series | Contaminated (unresolved) | Harness error (unresolved) | Infrastructure failure (left out) |",
      "| --- | ---: | ---: | ---: |",
      ...flagged.map(
        (s) =>
          `| ${s.series} | ${s.contaminated} | ${s.errors} | ${s.infraFailures} |`,
      ),
      "",
      "Contaminated means the agent's output or patch named grading-only data (the canary or the grading directories). Empty patches are unresolved too.",
    );
  const stopped = report.series.filter(
    (s) => s.budgetStops || s.unverifiedPatches || s.costLowerBoundAttempts,
  );
  if (stopped.length)
    lines.push(
      "",
      "Attempts that did not end cleanly (their patches were still graded):",
      "",
      "| Series | Stopped on budget | Stopped on budget with a resolved patch | Timed out with an unverified patch | Cost is a lower bound |",
      "| --- | ---: | ---: | ---: | ---: |",
      ...stopped.map(
        (s) =>
          `| ${s.series} | ${s.budgetStops} | ${s.budgetStopsResolved} | ${s.unverifiedPatches} | ${s.costLowerBoundAttempts} |`,
      ),
      "",
      "A resolved patch from an attempt that stopped on the budget is not a verified success: the verifier never returned SHIP.",
    );
  if (report.paired.length) {
    lines.push(
      "",
      "## Pack against no pack (paired by task)",
      "",
      "| Run | Tasks | Unequal attempts | Resolve rate difference (pp) | 95% CI | Cost per resolved change | 95% CI |",
      "| --- | ---: | ---: | ---: | --- | ---: | --- |",
    );
    for (const p of report.paired)
      lines.push(
        `| ${p.treatment.replace(/\/agenthead$/, "")} | ${p.tasks} | ${p.unequalAttemptTasks} | ${signed(p.resolveRateDiffPp)} | ${interval(p.resolveRateDiffCi, (v) => signed(v))} | ${p.costPerResolvedChangePct === null ? "n/a" : `${signed(p.costPerResolvedChangePct)}%`} | ${interval(p.costPerResolvedChangeCi, (v) => `${signed(v)}%`)} |`,
      );
  }
  if (report.paired.some((p) => p.unequalAttemptTasks))
    lines.push(
      "",
      `Some instances have different numbers of counted attempts on the two sides (infrastructure failures or missing attempts): ${report.paired
        .filter((p) => p.unequalAttemptTasks)
        .map(
          (p) =>
            `${p.treatment.replace(/\/agenthead$/, "")} ${p.unequalAttemptTasks} of ${p.tasks}`,
        )
        .join(
          ", ",
        )}. The rates compare totals over each side's counted attempts, so those instances weigh differently on each side.`,
    );
  lines.push(
    "",
    "## Pareto: cost against resolve rate",
    "",
    "| Series | Mean cost per attempt | Resolve rate | On the frontier |",
    "| --- | ---: | ---: | :-: |",
  );
  for (const s of [...report.series].sort(
    (a, b) => a.meanCostPerAttempt - b.meanCostPerAttempt,
  ))
    lines.push(
      `| ${s.series} | ${usd(s.meanCostPerAttempt)} | ${pct(s.resolveRate)} | ${s.pareto ? "yes" : ""} |`,
    );
  lines.push(
    "",
    "## Tokens and time",
    "",
    "| Series | Input | Cached | Cache write | Output | Wall time (s) |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const s of report.series)
    lines.push(
      `| ${s.series} | ${s.inputTokens} | ${s.cachedTokens} | ${s.cacheWriteTokens} | ${s.outputTokens} | ${(s.wallTimeMs / 1000).toFixed(1)} |`,
    );
  const keys = report.series.map((s) => s.series);
  lines.push(
    "",
    "## Per task",
    "",
    `| Instance | ${keys.map((k) => `${k} (resolved/attempts, cost)`).join(" | ")} |`,
    `| --- | ${keys.map(() => "---").join(" | ")} |`,
  );
  for (const t of report.tasks)
    lines.push(
      `| ${t.instanceId} | ${keys.map((k) => `${t.results[k]!.resolved}/${t.results[k]!.attempts}, ${usd(t.results[k]!.cost)}`).join(" | ")} |`,
    );
  lines.push(
    "",
    `Intervals: ${report.bootstrap.resamples.toLocaleString("en-US")} resamples, seed ${report.bootstrap.seed}. ${report.bootstrap.method}.`,
    "A verified success is resolved by the harness and, for a team run, ended with a conductor SHIP and a verified repro when one was required; for a run with no conductor it equals resolved.",
    "",
  );
  return lines.join("\n");
}
