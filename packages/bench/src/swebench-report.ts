import type { CacheWriteTokensByTtl } from "@agenthead/core";
import type {
  PromptFingerprint,
  UsageMetadata,
  LocalCallMetrics,
} from "@agenthead/conductor";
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
  /** Visible conductor checks were explicitly required; series labels carry the suffix too. */
  requiredChecks?: true;
  /** USD priced from reported usage; zero for the oracle validation agents. */
  cost: number;
  inputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  cacheWriteTokensByTtl?: CacheWriteTokensByTtl;
  uncachedInputTokens?: number;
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
    /** Input tokens including the cache reads and writes below; absent in older reports. */
    inputTokens?: number;
    cachedTokens?: number;
    cacheWriteTokens?: number;
    cacheWriteTokensByTtl?: CacheWriteTokensByTtl;
    uncachedInputTokens?: number;
    usageMetadata?: UsageMetadata;
    promptFingerprint?: PromptFingerprint;
    costLowerBound?: true;
    reportedCostUsd?: number;
    outputTokens?: number;
    /** Present on a fix call that was asked to resume the implementer's session. */
    session?: {
      requested: true;
      resumed: boolean;
      differenced?: true;
      fresh?: string;
    };
    /** The call's usage may understate what it used. */
    usageLowerBound?: true;
    turns?: number;
    outputChars?: number;
    timedOut?: true;
    usageSource?: string;
    /** Set when the call ran a model on this machine. */
    provider?: string;
    local?: LocalCallMetrics;
    /** The call's tokens at the reference cloud rate; a local call's own cost is 0. */
    equivalentCost?: number;
    localFailure?: { kind: string; environment: boolean };
  }[];
  /** What the AgentHead arm was shown; paths and sizes, never file text. */
  pack?: PackRecord;
}

/** Calls grouped the way a cache sees them: the implementer's first call apart from its fix rounds. */
export const CALL_KINDS = ["plan", "implement", "fix", "verify"] as const;
export type CallKind = (typeof CALL_KINDS)[number];
const callKind = (call: {
  role: string;
  round: number;
}): CallKind | undefined =>
  call.role === "implement"
    ? call.round > 0
      ? "fix"
      : "implement"
    : call.role === "plan" || call.role === "verify"
      ? call.role
      : undefined;

/** The cache's share of a series' input, and what a resolved task cost in tokens. */
export interface CacheSummary {
  cacheWriteTokensByTtl: CacheWriteTokensByTtl;
  /** Ratios calculated from incomplete usage are not themselves bounds. */
  usageLowerBound: boolean;
  /** Cache reads over input tokens (input includes reads and writes). Null with no input. */
  cacheReadShare: number | null;
  /** Cache writes over input tokens. */
  cacheWriteShare: number | null;
  /** Cache-read share of the calls of each kind that recorded their usage; null when none did. */
  cacheReadShareByCall: Record<CallKind, number | null>;
  /** Input plus output tokens of every attempt, over resolved attempts; null with none resolved. */
  tokensPerResolved: number | null;
  /** Diagnostic excluding reads; reads are paid work at the model-specific rate. */
  newTokensPerResolved: number | null;
}

/** Session reuse, requested and confirmed apart, over the fix calls that asked for it. */
export interface SessionSummary {
  /** Fix calls that were asked to resume the implementer's session. */
  requested: number;
  /** Of those, the calls whose CLI continued that session. */
  confirmed: number;
  /** Confirmed calls whose usage was the session's modelUsage totals now minus the previous call's. */
  differenced: number;
  /** Calls whose usage may understate what they used. */
  lowerBound: number;
  /** Fix calls the series ran, whether or not reuse was requested. */
  fixCalls: number;
}

/** What the pack size chose, over the series' AgentHead attempts that recorded a pack. */
export interface PackSizeSummary {
  /** Attempts that recorded a pack decision. */
  attempts: number;
  /** Of those, the ones that sent a pack. */
  sent: number;
  /** Mean tokens of the packs that were sent. */
  meanTokens: number | null;
  /** Attempts by what stopped the pack: all, budget, cutoff, knee, minimal, or none sent. */
  byReason: Record<string, number>;
}

/** Local calls of a series: spend kept apart from cloud, with the equivalent cloud cost. */
export interface LocalSeriesSummary {
  calls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  loadMs: number;
  generationMs: number;
  tokensPerSecond: number | null;
  /** Billed USD of the series' cloud calls. */
  cloudCost: number;
  /** What the local calls' tokens would have cost at the reference rate; null if any lacked one. */
  equivalentCloudCost: number | null;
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
  costLowerBound?: true;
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
  /** Final SHIPs rejected by required checks after fix rounds were exhausted. */
  unverified: number;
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
  cache: CacheSummary;
  /** Present when any call ran a local model. */
  local?: LocalSeriesSummary;
  /** Present when any call asked to reuse a session. */
  sessions?: SessionSummary;
  /** Present for a series that recorded packs. */
  packSize?: PackSizeSummary;
  pareto: boolean;
}

export interface PairedDifference {
  costLowerBound?: true;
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

const isUsageLowerBound = (r: SwebenchRecord) =>
  !!(
    r.costEstimated ||
    r.calls?.some(
      (c) => c.usageLowerBound || c.timedOut || c.usageSource === "estimated",
    )
  );
const isCostLowerBound = (r: SwebenchRecord) =>
  !!(
    r.costEstimated ||
    r.costLowerBound ||
    (r.cacheWriteTokens > 0 &&
      (!r.cacheWriteTokensByTtl || r.cacheWriteTokensByTtl.unknown > 0)) ||
    isUsageLowerBound(r) ||
    r.calls?.some((c) => c.costLowerBound)
  );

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
    if (isCostLowerBound(r)) task.costLowerBound = true;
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
    unverified: records.filter((r) => r.conductorStatus === "unverified")
      .length,
    costLowerBoundAttempts: records.filter((r) => isCostLowerBound(r)).length,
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
    cache: summarizeCache(records, resolved),
    ...localOf(records, totalCost),
    ...sessionsOf(records),
    ...packSizeOf(records),
  };
}

function localOf(
  records: readonly SwebenchRecord[],
  totalCost: number,
): { local?: LocalSeriesSummary } {
  const calls = records.flatMap((r) =>
    (r.calls ?? []).filter((call) => call.provider),
  );
  if (!calls.length) return {};
  const rated = calls.filter((call) => call.local?.tokensPerSecond);
  const rateMs = rated.reduce((n, c) => n + (c.local?.generationMs ?? 0), 0);
  const rateTokens = rated.reduce((n, c) => n + (c.outputTokens ?? 0), 0);
  return {
    local: {
      calls: calls.length,
      failedCalls: calls.filter((c) => c.localFailure).length,
      inputTokens: calls.reduce((n, c) => n + (c.inputTokens ?? 0), 0),
      outputTokens: calls.reduce((n, c) => n + (c.outputTokens ?? 0), 0),
      loadMs: calls.reduce((n, c) => n + (c.local?.loadMs ?? 0), 0),
      generationMs: calls.reduce((n, c) => n + (c.local?.generationMs ?? 0), 0),
      tokensPerSecond:
        rateMs > 0
          ? Math.round((rateTokens / (rateMs / 1000)) * 10) / 10
          : null,
      // Local calls bill 0, so the series cost is all cloud.
      cloudCost: totalCost,
      equivalentCloudCost: calls.every((c) => c.equivalentCost !== undefined)
        ? calls.reduce((n, c) => n + c.equivalentCost!, 0)
        : null,
    },
  };
}

function summarizeCache(
  records: readonly SwebenchRecord[],
  resolved: number,
): CacheSummary {
  const sumOf = (
    field: "inputTokens" | "cachedTokens" | "cacheWriteTokens" | "outputTokens",
  ) => records.reduce((total, r) => total + r[field], 0);
  const input = sumOf("inputTokens");
  const output = sumOf("outputTokens");
  const byCall = Object.fromEntries(
    CALL_KINDS.map((kind) => {
      let read = 0;
      let all = 0;
      for (const r of records)
        for (const call of r.calls ?? []) {
          if (callKind(call) !== kind || call.inputTokens === undefined)
            continue;
          all += call.inputTokens;
          read += call.cachedTokens ?? 0;
        }
      return [kind, all > 0 ? read / all : null];
    }),
  ) as Record<CallKind, number | null>;
  const ttl: CacheWriteTokensByTtl = { "5m": 0, "1h": 0, unknown: 0 };
  for (const r of records) {
    const partition = r.cacheWriteTokensByTtl;
    for (const key of ["5m", "1h", "unknown"] as const)
      ttl[key] +=
        partition?.[key] ?? (key === "unknown" ? r.cacheWriteTokens : 0);
  }
  return {
    cacheWriteTokensByTtl: ttl,
    usageLowerBound: records.some(isUsageLowerBound),
    cacheReadShare: ratio(sumOf("cachedTokens"), input) ?? null,
    cacheWriteShare: ratio(sumOf("cacheWriteTokens"), input) ?? null,
    cacheReadShareByCall: byCall,
    tokensPerResolved: resolved ? (input + output) / resolved : null,
    newTokensPerResolved: resolved
      ? (input - sumOf("cachedTokens") + output) / resolved
      : null,
  };
}

function sessionsOf(
  records: readonly SwebenchRecord[],
): { sessions: SessionSummary } | Record<string, never> {
  const calls = records.flatMap((r) => r.calls ?? []);
  const asked = calls.filter((call) => call.session);
  if (asked.length === 0) return {};
  return {
    sessions: {
      requested: asked.length,
      confirmed: asked.filter((call) => call.session!.resumed).length,
      differenced: asked.filter((call) => call.session!.differenced).length,
      lowerBound: calls.filter((call) => call.usageLowerBound).length,
      fixCalls: calls.filter((call) => callKind(call) === "fix").length,
    },
  };
}

function packSizeOf(
  records: readonly SwebenchRecord[],
): { packSize: PackSizeSummary } | Record<string, never> {
  const packs = records.flatMap((r) => (r.pack ? [r.pack] : []));
  if (packs.length === 0) return {};
  const sent = packs.filter((pack) => pack.decision === "pack");
  const byReason: Record<string, number> = {};
  for (const pack of packs) {
    const reason =
      pack.decision === "none" ? "none sent" : (pack.stop?.reason ?? "fixed");
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  return {
    packSize: {
      attempts: packs.length,
      sent: sent.length,
      meanTokens: sent.length
        ? sent.reduce((total, pack) => total + pack.usedTokens, 0) / sent.length
        : null,
      byReason,
    },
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
    ...(records.some(
      (r) =>
        (seriesKey(r) === treatment || seriesKey(r) === control) &&
        isCostLowerBound(r),
    )
      ? { costLowerBound: true as const }
      : {}),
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
        `${s.series}: the cost of ${s.costLowerBoundAttempts} attempt${s.costLowerBoundAttempts === 1 ? "" : "s"} is a lower bound (usage was estimated, a call timed out before it reported, or a resumed session's usage could not be checked against its cost), so cost per resolved is understated.`,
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

const labelBound = (value: string, bound: boolean, label = "lower bound") =>
  bound && value !== "n/a" ? `${value} (${label})` : value;
const seriesCost = (s: SeriesSummary, value: string) =>
  labelBound(value, s.costLowerBoundAttempts > 0);
const seriesUsage = (s: SeriesSummary, value: string) =>
  labelBound(value, s.cache.usageLowerBound, "lower-bound usage");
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
  // The pack size decides what the AgentHead arm was shown; say which, per run.
  const sizes = new Set<string>();
  for (const run of report.runs) {
    const { label, packSize } = (run ?? {}) as {
      label?: string;
      packSize?: string;
    };
    if (packSize)
      sizes.add(
        `${label ?? "run"}: ${
          packSize === "fixed"
            ? "fixed, which fills the budget"
            : packSize === "adaptive"
              ? "adaptive, which stops adding evidence when relevance drops; its thresholds (minimum score 3, cutoff 0.3 of the top score, knee gap 0.4 of the top score) are uncalibrated first guesses"
              : "minimal, which sends only localized files up to 1,500 tokens; the lexical fallback when there is no graph is an uncalibrated first guess"
        }`,
      );
  }
  if (sizes.size)
    lines.push(...[...sizes].map((p) => `**Pack size** (${p})`), "");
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
    "Legacy records priced cache writes at the 5-minute rate, and Claude Code writes 1-hour caches, so their costs are understated.",
    "",
    "## Results by series",
    "",
    "| Series | Tasks | Attempts | Resolved | Rate | 95% CI | Cost | Cost per resolved | 95% CI | Cost per verified | Pareto |",
    "| --- | ---: | ---: | ---: | ---: | --- | ---: | ---: | --- | ---: | :-: |",
  );
  for (const s of report.series)
    lines.push(
      `| ${s.series} | ${s.tasks} | ${s.attempts} | ${s.resolved} | ${pct(s.resolveRate)} | ${interval(s.resolveRateCi, pct)} | ${seriesCost(s, usd(s.totalCost))} | ${seriesCost(s, usd(s.costPerResolved))} | ${seriesCost(s, interval(s.costPerResolvedCi, usd))} | ${seriesCost(s, usd(s.costPerVerifiedSuccess))} | ${s.costLowerBoundAttempts ? "unknown (lower-bound cost)" : s.pareto ? "yes" : ""} |`,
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
  const local = report.series.filter((s) => s.local);
  if (local.length)
    lines.push(
      "",
      "Local models (cloud spend and local spend are kept apart; local calls bill $0):",
      "",
      "| Series | Local calls | Failed | Input tokens | Output tokens | Load (s) | Generation (s) | Tokens/s | Cloud spend | Local spend | Equivalent cloud cost of local tokens |",
      "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
      ...local.map((s) => {
        const l = s.local!;
        return `| ${s.series} | ${l.calls} | ${l.failedCalls} | ${seriesUsage(s, String(l.inputTokens))} | ${seriesUsage(s, String(l.outputTokens))} | ${(l.loadMs / 1000).toFixed(1)} | ${(l.generationMs / 1000).toFixed(1)} | ${seriesUsage(s, String(l.tokensPerSecond ?? "n/a"))} | ${seriesCost(s, usd(l.cloudCost))} | $0.0000 | ${seriesUsage(s, usd(l.equivalentCloudCost))} |`;
      }),
      "",
      "Tokens per second is output tokens over each call's wall time with model load and queueing taken out; an agent's own tool time is inside it, so it understates the model's decode speed. The equivalent cloud cost prices the local tokens at the pricing file's reference rate; it is what the same tokens would have cost, not money spent.",
    );
  const stopped = report.series.filter(
    (s) =>
      s.budgetStops ||
      s.unverifiedPatches ||
      s.unverified ||
      s.costLowerBoundAttempts,
  );
  if (stopped.length)
    lines.push(
      "",
      "Attempts that did not end cleanly (their patches were still graded):",
      "",
      "| Series | Stopped on budget | Stopped on budget with a resolved patch | Timed out with an unverified patch | Required checks unverified | Cost is a lower bound |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
      ...stopped.map(
        (s) =>
          `| ${s.series} | ${s.budgetStops} | ${s.budgetStopsResolved} | ${s.unverifiedPatches} | ${s.unverified ?? 0} | ${s.costLowerBoundAttempts} |`,
      ),
      "",
      "A resolved patch from an attempt that stopped on the budget is not a verified success: the verifier never returned SHIP. Required-check unverified attempts keep their harness result and cost, but never count as verified successes.",
    );
  if (report.paired.length) {
    lines.push(
      "",
      "## Pack against no pack (paired by task)",
      "",
      "| Run | Tasks | Unequal attempts | Resolve rate difference (pp) | 95% CI | Cost per resolved change | 95% CI |",
      "| --- | ---: | ---: | ---: | --- | ---: | --- |",
    );
    for (const p of report.paired) {
      const bound = report.series.some(
        (s) =>
          (s.series === p.treatment || s.series === p.control) &&
          s.costLowerBoundAttempts > 0,
      );
      lines.push(
        `| ${p.treatment.replace(/\/agenthead$/, "")} | ${p.tasks} | ${p.unequalAttemptTasks} | ${signed(p.resolveRateDiffPp)} | ${interval(p.resolveRateDiffCi, (v) => signed(v))} | ${labelBound(p.costPerResolvedChangePct === null ? "n/a" : `${signed(p.costPerResolvedChangePct)}%`, bound, "lower-bound costs")} | ${labelBound(
          interval(p.costPerResolvedChangeCi, (v) => `${signed(v)}%`),
          bound,
          "lower-bound costs",
        )} |`,
      );
    }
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
      `| ${s.series} | ${seriesCost(s, usd(s.meanCostPerAttempt))} | ${pct(s.resolveRate)} | ${s.costLowerBoundAttempts ? "unknown (lower-bound cost)" : s.pareto ? "yes" : ""} |`,
    );
  lines.push(
    "",
    "## Tokens and time",
    "",
    "| Series | Input | Cached | Cache write | Write 5m | Write 1h | Write unknown | Uncached input | Output | Wall time (s) |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const s of report.series)
    lines.push(
      `| ${s.series} | ${seriesUsage(s, String(s.inputTokens))} | ${seriesUsage(s, String(s.cachedTokens))} | ${seriesUsage(s, String(s.cacheWriteTokens))} | ${seriesUsage(s, String(s.cache.cacheWriteTokensByTtl["5m"]))} | ${seriesUsage(s, String(s.cache.cacheWriteTokensByTtl["1h"]))} | ${seriesUsage(s, String(s.cache.cacheWriteTokensByTtl.unknown))} | ${seriesUsage(s, String(s.inputTokens - s.cachedTokens - s.cacheWriteTokens))} | ${seriesUsage(s, String(s.outputTokens))} | ${(s.wallTimeMs / 1000).toFixed(1)} |`,
    );
  const share = (v: number | null) => (v === null ? "n/a" : pct(v));
  const count = (v: number | null) =>
    v === null ? "n/a" : Math.round(v).toLocaleString("en-US");
  lines.push(
    "",
    "## Cache and tokens per resolved",
    "",
    "Cache reads are observed, paid work at the model-specific read price. Session reuse and local hash/timing candidates do not prove a provider cache hit or its miss cause. Input includes cache reads and writes, so the read share is reads over input. Tokens per resolved is every attempt's input plus output over the resolved attempts; the second figure leaves out cache reads. The share by call is over the calls that recorded their usage (the implementer's first call apart from its fix rounds).",
    "",
    "| Series | Observed cache read share | Cache write share | Plan | Implement | Fix | Verify | Tokens per resolved | Without cache reads |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );
  for (const s of report.series) {
    const by = s.cache.cacheReadShareByCall;
    lines.push(
      `| ${s.series} | ${seriesUsage(s, share(s.cache.cacheReadShare))} | ${seriesUsage(s, share(s.cache.cacheWriteShare))} | ${seriesUsage(s, share(by.plan))} | ${seriesUsage(s, share(by.implement))} | ${seriesUsage(s, share(by.fix))} | ${seriesUsage(s, share(by.verify))} | ${seriesUsage(s, count(s.cache.tokensPerResolved))} | ${seriesUsage(s, count(s.cache.newTokensPerResolved))} |`,
    );
  }
  const withSessions = report.series.filter((s) => s.sessions);
  if (withSessions.length)
    lines.push(
      "",
      "Session reuse, requested and confirmed apart. A confirmed resume is one the CLI answered with the same session; differenced means the usage is the session's modelUsage totals now minus the previous call's, and a lower bound means a figure may understate.",
      "",
      "| Series | Fix calls | Reuse requested | Resumed (confirmed) | Usage differenced | Usage lower bound |",
      "| --- | ---: | ---: | ---: | ---: | ---: |",
      ...withSessions.map(
        (s) =>
          `| ${s.series} | ${s.sessions!.fixCalls} | ${s.sessions!.requested} | ${s.sessions!.confirmed} | ${s.sessions!.differenced} | ${s.sessions!.lowerBound} |`,
      ),
    );
  const withPacks = report.series.filter((s) => s.packSize);
  if (withPacks.length)
    lines.push(
      "",
      "Pack size: how many attempts got a pack, its mean size, and what stopped it.",
      "",
      "| Series | Attempts | Pack sent | Mean pack tokens | Stopped on |",
      "| --- | ---: | ---: | ---: | --- |",
      ...withPacks.map(
        (s) =>
          `| ${s.series} | ${s.packSize!.attempts} | ${s.packSize!.sent} | ${count(s.packSize!.meanTokens)} | ${Object.entries(
            s.packSize!.byReason,
          )
            .sort(([a], [b]) => (a < b ? -1 : 1))
            .map(([reason, n]) => `${reason} ${n}`)
            .join(", ")} |`,
      ),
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
      `| ${t.instanceId} | ${keys.map((k) => `${t.results[k]!.resolved}/${t.results[k]!.attempts}, ${labelBound(usd(t.results[k]!.cost), !!t.results[k]!.costLowerBound)}`).join(" | ")} |`,
    );
  lines.push(
    "",
    `Intervals: ${report.bootstrap.resamples.toLocaleString("en-US")} resamples, seed ${report.bootstrap.seed}. ${report.bootstrap.method}.`,
    "A verified success is resolved by the harness and, for a team run, ended with a conductor SHIP and a verified repro when one was required; for a run with no conductor it equals resolved. Opt-in runs labelled -required-checks also require the conductor's executed visible checks to pass; their unverified count records exhausted gate failures.",
    "",
  );
  return lines.join("\n");
}
