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
  /** Why the attempt did not finish cleanly (timeout, adapter error, budget). */
  attemptError?: string;
}

export type Interval = [number, number] | null;

export interface TaskTotals {
  instanceId: string;
  attempts: number;
  resolved: number;
  verified: number;
  cost: number;
}

export interface SeriesSummary {
  series: string;
  tasks: number;
  attempts: number;
  resolved: number;
  verifiedSuccesses: number;
  /** Counts of attempts the harness could not grade, included in `attempts`. */
  errors: number;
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
      resolved: 0,
      verified: 0,
      cost: 0,
    };
    task.attempts++;
    task.resolved += r.resolved ? 1 : 0;
    task.verified += r.verifiedSuccess ? 1 : 0;
    task.cost += r.cost;
    by.set(r.instanceId, task);
  }
  return [...by.values()].sort((a, b) =>
    a.instanceId < b.instanceId ? -1 : 1,
  );
}

const sum = (
  tasks: readonly TaskTotals[],
  field: "attempts" | "resolved" | "verified" | "cost",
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
    resolved,
    verifiedSuccesses: verified,
    errors: records.filter((r) => r.status === "error").length,
    resolveRate: attempts ? resolved / attempts : 0,
    resolveRateCi: clusteredBootstrap(tasks, (s) =>
      ratio(sum(s, "resolved"), sum(s, "attempts")),
    ),
    totalCost,
    meanCostPerAttempt: attempts ? totalCost / attempts : 0,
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
    resolveRateDiffPp: rateDiff(pairs) ?? 0,
    resolveRateDiffCi: clusteredBootstrap(pairs, rateDiff),
    costPerResolvedChangePct: costChange(pairs) ?? null,
    costPerResolvedChangeCi: clusteredBootstrap(pairs, costChange),
  };
}

export function buildSwebenchReport(
  records: readonly SwebenchRecord[],
  runs: unknown[] = [],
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
  lines.push(
    "Resolved comes only from the official SWE-bench harness, run locally in Docker. Cost is priced from reported usage and counts every attempt, failures included.",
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
  if (report.series.some((s) => s.errors))
    lines.push(
      "",
      `Attempts the harness could not grade count as unresolved: ${report.series
        .filter((s) => s.errors)
        .map((s) => `${s.series} ${s.errors}`)
        .join(", ")}.`,
    );
  if (report.paired.length) {
    lines.push(
      "",
      "## Pack against no pack (paired by task)",
      "",
      "| Run | Tasks | Resolve rate difference (pp) | 95% CI | Cost per resolved change | 95% CI |",
      "| --- | ---: | ---: | --- | ---: | --- |",
    );
    for (const p of report.paired)
      lines.push(
        `| ${p.treatment.replace(/\/agenthead$/, "")} | ${p.tasks} | ${signed(p.resolveRateDiffPp)} | ${interval(p.resolveRateDiffCi, (v) => signed(v))} | ${p.costPerResolvedChangePct === null ? "n/a" : `${signed(p.costPerResolvedChangePct)}%`} | ${interval(p.costPerResolvedChangeCi, (v) => `${signed(v)}%`)} |`,
      );
  }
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
