import { formatRecallReport } from "./recall.js";
import { renderCheckLogs } from "./tasks.js";
import type { Attempt, Configuration, RunConfig } from "./runner.js";
import { withRunDefaults } from "./runner.js";
import {
  DEFAULT_PACK_ROLES,
  isRoutedAgent,
  roles,
  validateRoutedConfig,
} from "./routing-config.js";

/** Calls that ran a model on this machine, apart from cloud spend. Routed runs only. */
export interface LocalMetrics {
  calls: number;
  failedCalls: number;
  inputTokens: number;
  outputTokens: number;
  /** Time spent loading models before calls. */
  loadMs: number;
  /** Call wall time with load and queueing taken out. */
  generationMs: number;
  /** Output tokens over generation time; a floor, since agent tool time is in it. */
  tokensPerSecond: number | null;
  /** Billed USD of the cloud calls. */
  cloudCost: number;
  /** Always 0: local calls bill nothing. */
  localCost: 0;
  /** The local tokens at the pricing file's reference cloud rate; null when a call lacked one. */
  equivalentCloudCost: number | null;
}

export interface Metrics {
  costLowerBound?: true;
  usageLowerBound?: true;
  /** Total scoring command wall time, when recorded. */
  checkWallTimeMs?: number;
  /** Present when any routed call ran a local model. */
  local?: LocalMetrics;
  /** Conductor totals, present only for routed runs. */
  fixRounds?: number;
  rounds?: number;
  /** Passing scoring checks whose final conductor status is BLOCK or unverified, counted once each. */
  checksPassedWhileBlocked?: number;
  /**
   * Routed runs only. A verified success passed the hidden check and ended with
   * a conductor SHIP; when the run required a repro test, that repro must also
   * have failed on base and passed after the change.
   */
  verifiedSuccesses?: number;
  /** totalCost / verifiedSuccesses, failed attempts included; "n/a" with none. */
  costPerVerifiedSuccess?: number | "n/a";
  toolUsage?: Record<
    "pack" | "recover",
    {
      observedRuns: number;
      runsCalling: number;
      callRate: number;
      calls: number;
      callsPerRun: number;
      tokensPerCall: number;
      successesWhenCalled: number;
    }
  >;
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
  /** Total initial evidence-pack tokens across attempts. */
  packTokens?: number;
  commandCalls?: number;
  /** Attempts in which AgentHead sent no pack; always 0 for baseline. */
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

/** Passed the hidden check and the conductor's own, possibly stricter, done. */
export function isVerifiedSuccess(attempt: Attempt): boolean {
  const conductor = attempt.conductor;
  return (
    attempt.passed &&
    conductor?.status === "ship" &&
    (conductor.repro === undefined || conductor.repro.outcome === "verified")
  );
}

function localMetrics(attempts: readonly Attempt[]): LocalMetrics | undefined {
  const all = attempts.flatMap((a) => a.conductor?.calls ?? []);
  const calls = all.filter((call) => call.provider);
  if (!calls.length) return undefined;
  const rated = calls.filter((call) => call.local?.tokensPerSecond);
  const rateMs = rated.reduce((n, c) => n + (c.local?.generationMs ?? 0), 0);
  const rateTokens = rated.reduce((n, c) => n + c.usage.outputTokens, 0);
  return {
    calls: calls.length,
    failedCalls: calls.filter((c) => c.localFailure).length,
    inputTokens: calls.reduce((n, c) => n + c.usage.inputTokens, 0),
    outputTokens: calls.reduce((n, c) => n + c.usage.outputTokens, 0),
    loadMs: calls.reduce((n, c) => n + (c.local?.loadMs ?? 0), 0),
    generationMs: calls.reduce((n, c) => n + (c.local?.generationMs ?? 0), 0),
    tokensPerSecond:
      rateMs > 0 ? Math.round((rateTokens / (rateMs / 1000)) * 10) / 10 : null,
    cloudCost: all
      .filter((call) => !call.provider)
      .reduce((n, c) => n + c.cost, 0),
    localCost: 0,
    equivalentCloudCost: calls.every((c) => c.equivalentCost !== undefined)
      ? calls.reduce((n, c) => n + c.equivalentCost!, 0)
      : null,
  };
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
  const local = localMetrics(attempts);
  return {
    ...codexTelemetry,
    ...(attempts.some((a) => a.toolCalls !== undefined)
      ? {
          toolUsage: Object.fromEntries(
            (["pack", "recover"] as const).map((tool) => {
              const observed = attempts.filter(
                (a) => a.toolCalls !== undefined,
              );
              const calling = observed.filter((a) =>
                a.toolCalls!.some((call) => call.tool === tool),
              );
              const calls = observed.flatMap((a) =>
                a.toolCalls!.filter((call) => call.tool === tool),
              );
              return [
                tool,
                {
                  observedRuns: observed.length,
                  runsCalling: calling.length,
                  callRate: calling.length / observed.length,
                  calls: calls.length,
                  callsPerRun: calls.length / observed.length,
                  tokensPerCall: calls.length
                    ? calls.reduce((n, c) => n + c.tokens_returned, 0) /
                      calls.length
                    : 0,
                  successesWhenCalled: calling.filter((a) => a.passed).length,
                },
              ];
            }),
          ) as NonNullable<Metrics["toolUsage"]>,
        }
      : {}),
    ...(local ? { local } : {}),
    ...(attempts.some((a) => a.checkWallTimeMs !== undefined)
      ? {
          checkWallTimeMs: attempts.reduce(
            (sum, a) => sum + (a.checkWallTimeMs ?? 0),
            0,
          ),
        }
      : {}),
    ...(attempts.some((attempt) => attempt.packTokens !== undefined)
      ? {
          packTokens: attempts.reduce(
            (sum, attempt) => sum + (attempt.packTokens ?? 0),
            0,
          ),
        }
      : {}),
    ...(attempts.some((attempt) => attempt.commandCalls !== undefined)
      ? {
          commandCalls: attempts.reduce(
            (sum, attempt) => sum + (attempt.commandCalls ?? 0),
            0,
          ),
        }
      : {}),
    ...(attempts.some((attempt) => attempt.conductor)
      ? {
          verifiedSuccesses: attempts.filter(isVerifiedSuccess).length,
          costPerVerifiedSuccess: attempts.some(isVerifiedSuccess)
            ? totalCost / attempts.filter(isVerifiedSuccess).length
            : ("n/a" as const),
          fixRounds: attempts.reduce(
            (sum, attempt) => sum + (attempt.conductor?.fixRounds ?? 0),
            0,
          ),
          rounds: attempts.reduce(
            (sum, attempt) => sum + (attempt.conductor?.rounds ?? 0),
            0,
          ),
          checksPassedWhileBlocked: attempts.filter(
            (attempt) =>
              attempt.passed &&
              (attempt.conductor?.status === "block" ||
                attempt.conductor?.status === "unverified"),
          ).length,
        }
      : {}),
    ...(attempts.some((a) => a.costLowerBound || a.costEstimated)
      ? { costLowerBound: true as const }
      : {}),
    ...(attempts.some(
      (a) =>
        a.costEstimated ||
        a.conductor?.calls.some((c) => c.usageLowerBound || c.timedOut),
    )
      ? { usageLowerBound: true as const }
      : {}),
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
  return { baseline: build("baseline"), agenthead: build("agenthead") };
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
    ...(config.agent === "codex" || isRoutedAgent(config.agent)
      ? { costBasis: "estimated" as const }
      : {}),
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
  "equivalentCost",
  "cloudCost",
  "equivalentCloudCost",
  "totalCost",
  "costPerSuccess",
  "costPerVerifiedSuccess",
  "unreportedCost",
]);

/** Round to 12 significant digits, dropping float noise such as 0.30000000000000004. */
export function roundCost(value: number): number {
  return Number(value.toPrecision(12));
}

/** Cost fields are rounded to 12 significant digits; counts remain exact. */
export function serializeReport(report: Report | RoutedComparison): string {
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

const bounded = (
  value: string | number,
  flag: boolean | undefined,
  label = "lower bound",
) => (flag && value !== "n/a" ? `${value} (${label})` : value);

function cells(
  metrics: Metrics | TaskMetrics,
  codex = false,
  routed = false,
  checkTiming = false,
): (string | number)[] {
  return [
    metrics.attempts,
    metrics.successes,
    percent.format(metrics.successRate),
    bounded(dollars.format(metrics.totalCost), metrics.costLowerBound),
    metrics.costPerSuccess === "n/a"
      ? "n/a"
      : bounded(dollars.format(metrics.costPerSuccess), metrics.costLowerBound),
    bounded(metrics.inputTokens, metrics.usageLowerBound, "lower-bound usage"),
    bounded(metrics.outputTokens, metrics.usageLowerBound, "lower-bound usage"),
    ...(codex
      ? [
          bounded(
            metrics.cachedTokens,
            metrics.usageLowerBound,
            "lower-bound usage",
          ),
          bounded(
            metrics.cacheWriteTokens,
            metrics.usageLowerBound,
            "lower-bound usage",
          ),
          bounded(
            metrics.reasoningTokens ?? 0,
            metrics.usageLowerBound,
            "lower-bound usage",
          ),
          metrics.turns ?? 0,
        ]
      : []),
    ...(routed
      ? [
          metrics.rounds ?? 0,
          metrics.fixRounds ?? 0,
          metrics.checksPassedWhileBlocked ?? "n/a",
          metrics.verifiedSuccesses ?? "n/a",
          metrics.costPerVerifiedSuccess === undefined ||
          metrics.costPerVerifiedSuccess === "n/a"
            ? "n/a"
            : bounded(
                dollars.format(metrics.costPerVerifiedSuccess),
                metrics.costLowerBound,
              ),
        ]
      : []),
    metrics.recoveries,
    metrics.noopAttempts,
    seconds.format(metrics.wallTimeMs / 1000),
    ...(checkTiming
      ? [
          metrics.checkWallTimeMs === undefined
            ? "n/a"
            : seconds.format(metrics.checkWallTimeMs / 1000),
        ]
      : []),
    metrics.packTokens ?? "n/a",
    metrics.commandCalls ?? "n/a",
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
  const checkTiming = report.attempts.some(
    (a) => a.checkWallTimeMs !== undefined,
  );
  const routed = isRoutedAgent(report.config.agent);
  const codex = report.config.agent === "codex" || routed;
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
    ...(routed
      ? [
          "Rounds",
          "Fix rounds",
          "Checks passed while BLOCK",
          "Verified successes",
          "Estimated cost per verified success (USD)",
        ]
      : []),
    "Recoveries",
    "Noop attempts",
    "Wall time (s)",
    ...(checkTiming ? ["Check wall time (s)"] : []),
    "Pack tokens",
    "Command calls",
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
      ...headings.map((heading) => `agenthead ${heading}`),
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
      ...cells(report.summary.baseline, codex, routed, checkTiming),
      ...cells(report.summary.agenthead, codex, routed, checkTiming),
    ]),
    ...report.groups.map((group) =>
      row([
        "Group",
        group.group,
        "",
        ...cells(group.baseline, codex, routed, checkTiming),
        ...cells(group.agenthead, codex, routed, checkTiming),
      ]),
    ),
    ...report.tasks.map((task) =>
      row([
        "Task",
        task.group,
        task.taskId,
        ...cells(task.baseline, codex, routed, checkTiming),
        ...cells(task.agenthead, codex, routed, checkTiming),
      ]),
    ),
    "",
    ...(report.config.agent === "codex"
      ? [`MCP context mode: ${report.config.mcpMode ?? "hybrid"}.`, ""]
      : []),
    ...(report.config.runCommand
      ? [
          `Command sandbox: ${[...new Set(report.attempts.map((attempt) => attempt.commandSandbox ?? "unknown"))].join(", ") || "no attempts"}.`,
          "",
        ]
      : []),
    ...(report.attempts.some((a) => a.planRecall)
      ? [
          "Plan retrieval recall (same attempt and budget; grading labels stay outside retrieval):",
          "",
          "```text",
          formatRecallReport(
            report.attempts.flatMap((a) =>
              a.planRecall
                ? [
                    {
                      id: a.taskId,
                      arm: "one-shot",
                      pack: a.planRecall.oneShot,
                    },
                    {
                      id: a.taskId,
                      arm: "two-stage",
                      pack: a.planRecall.twoStage,
                    },
                  ]
                : [],
            ),
          ),
          "```",
          "",
          "Success and usage above describe the executed arm; the one-shot pack is measured locally without a second implementation call.",
          "",
        ]
      : []),
    ...(routed
      ? [
          `${report.config.agent === "single" ? "Single uses self-verification by the same agent and model in a separate fresh call." : "Team uses an independent verifier agent/model."} All costs are estimated API-equivalent USD, not subscription invoices. Missing usage is estimated from visible prompt/output only and may undercount tool traffic. Hidden isolated checks decide success, separately from conductor verdicts.`,
          "",
          "Checks passed while BLOCK counts passing attempts that ended with conductor status block, once per attempt; earlier BLOCKs followed by SHIP are excluded. Missing metrics in older reports are n/a.",
          "",
          "A verified success passed the hidden check and ended with a conductor SHIP; when the run required a repro test, the repro must also have failed on base and passed after the change. Cost per verified success = total cost of all attempts / verified successes, so no verified successes is n/a.",
          "",
        ]
      : []),
    ...(["baseline", "agenthead"] as const).flatMap((configuration) => {
      const l = report.summary[configuration as Configuration].local;
      return l
        ? [
            `Local models, ${configuration}: ${l.calls} local calls (${l.failedCalls} failed), ${bounded(l.inputTokens, report.summary[configuration].usageLowerBound, "lower-bound usage")} input and ${bounded(l.outputTokens, report.summary[configuration].usageLowerBound, "lower-bound usage")} output tokens, load ${seconds.format(l.loadMs / 1000)} s, generation ${seconds.format(l.generationMs / 1000)} s${l.tokensPerSecond === null ? "" : `, about ${l.tokensPerSecond} tokens/s`}. Cloud spend ${bounded(dollars.format(l.cloudCost), report.summary[configuration].costLowerBound)} USD; local spend 0 USD; equivalent cloud cost of the local tokens ${l.equivalentCloudCost === null ? "n/a (a model has no reference rate)" : `${bounded(dollars.format(l.equivalentCloudCost), report.summary[configuration].usageLowerBound, "lower-bound usage")} USD at the pricing file's reference rate (what the same tokens would have cost, not money spent)`}. Tokens per second counts the call's wall time without model load, tool time included, so it understates decode speed.`,
            "",
          ]
        : [];
    }),
    ...(codex && !routed
      ? [
          "Codex costs are estimated API-equivalent USD from the configured pricing table. Subscription runs have no per-call bill. Unreported usage is unknown and excluded from the estimate; reasoning tokens are included in output tokens.",
          "",
        ]
      : []),
    ...(["baseline", "agenthead"] as const).flatMap((configuration) => {
      const usage = report.summary[configuration].toolUsage;
      return usage
        ? [
            ...(["pack", "recover"] as const).map((tool) => {
              const m = usage[tool];
              return `MCP ${configuration} ${tool}: ${m.runsCalling}/${m.observedRuns} runs (${percent.format(m.callRate)}), ${m.calls} calls, ${m.callsPerRun.toFixed(2)} calls/run, ${m.tokensPerCall.toFixed(1)} tokens/call, ${m.successesWhenCalled} successful calling runs.`;
            }),
            "",
          ]
        : [`MCP ${configuration}: call telemetry unavailable.`, ""];
    }),
    "MCP tokens measure tool responses inside the child. Prepended pack tokens and conductor parent-handoff tails are separate; child Bash/Read output savings are unmeasured.",
    "",
    "Cost per success = total cost of all attempts / successful attempts, separately for each configuration.",
    "",
    `AgentHead sent no pack (noop) in ${report.summary.agenthead.noopAttempts} of ${report.summary.agenthead.attempts} attempts; those attempts got baseline's input.`,
    "",
    `Tasks solved at least once: baseline ${report.summary.baseline.tasksSolved} of ${report.summary.baseline.tasks}; agenthead ${report.summary.agenthead.tasksSolved} of ${report.summary.agenthead.tasks}.`,
    "",
    ...(report.config.runBudget === undefined
      ? []
      : [
          `Run budget: spent ${bounded(dollars.format(report.summary.baseline.totalCost + report.summary.agenthead.totalCost), report.summary.baseline.costLowerBound || report.summary.agenthead.costLowerBound)} of ${dollars.format(report.config.runBudget)} USD.`,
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
    ...report.attempts.flatMap((a) =>
      a.check
        ? renderCheckLogs(
            `Check ${a.taskId} / ${a.configuration} / repeat ${a.repeat}: ${a.check.outcome}, ${Math.round(a.checkWallTimeMs ?? a.check.wallTimeMs)} ms`,
            a.check,
          )
        : [],
    ),
  ].join("\n");
}

/** Two complete reports, retaining both context configurations and provenance. */
export interface RoutedComparison {
  kind: "routed-team-vs-single";
  team: Report;
  single: Report;
}

export function buildRoutedComparison(
  team: Report,
  single: Report,
): RoutedComparison {
  if (team?.config?.agent !== "team" || single?.config?.agent !== "single")
    throw new Error(
      "Compare requires a --agent team report and a --agent single report",
    );
  validateRoutedConfig(team.config);
  validateRoutedConfig(single.config);
  for (const report of [team, single]) {
    if (
      !Array.isArray(report.attempts) ||
      !Array.isArray(report.tasks) ||
      !report.summary?.baseline ||
      !report.summary.agenthead
    )
      throw new Error(
        "Invalid routed report: missing attempts, tasks or summary",
      );
    if (report.attempts.some((attempt) => !attempt.taskFingerprint))
      throw new Error("Routed comparison requires task fingerprints");
  }
  for (const key of [
    "repeats",
    "coldCache",
    "permissions",
    "attemptTimeoutMs",
    "maxAttempts",
    "budget",
    "runBudget",
    "budgetTokens",
    "maxRounds",
    "checkTimeoutMs",
    "contextBudget",
  ] as const) {
    if (team.config[key] !== single.config[key])
      throw new Error(`Comparison settings differ: ${key}`);
  }
  // An omitted option means the default, so an explicit one can pair with it.
  if (
    (team.config.packLayout ?? "ranked") !==
    (single.config.packLayout ?? "ranked")
  )
    throw new Error("Comparison settings differ: packLayout");
  if ((team.config.recite ?? false) !== (single.config.recite ?? false))
    throw new Error("Comparison settings differ: recite");
  if (
    JSON.stringify(team.config.packRoles ?? DEFAULT_PACK_ROLES) !==
    JSON.stringify(single.config.packRoles ?? DEFAULT_PACK_ROLES)
  )
    throw new Error("Comparison settings differ: packRoles");
  if (
    (team.config.verifierSandbox ?? "on") !==
    (single.config.verifierSandbox ?? "on")
  )
    throw new Error("Comparison settings differ: verifierSandbox");
  // A report without these predates them: it ran fixed, fresh and legacy.
  for (const [key, fallback] of [
    ["packSize", "fixed"],
    ["reuseSession", false],
    ["promptOrder", "legacy"],
  ] as const)
    if ((team.config[key] ?? fallback) !== (single.config[key] ?? fallback))
      throw new Error(`Comparison settings differ: ${key}`);
  if (
    (["plan", "implement", "verify"] as const).some(
      (role) =>
        team.config.roleTimeoutsMs?.[role] !==
        single.config.roleTimeoutsMs?.[role],
    )
  )
    throw new Error("Comparison settings differ: roleTimeoutsMs");
  const priceEntries = (report: Report) =>
    Object.entries(report.config.pricing!).sort(([a], [b]) =>
      a.localeCompare(b),
    );
  if (
    JSON.stringify(priceEntries(team)) !== JSON.stringify(priceEntries(single))
  )
    throw new Error("Comparison pricing tables differ");
  const taskKeys = (report: Report) =>
    report.tasks
      .map(({ group, taskId }) => JSON.stringify([group, taskId]))
      .sort();
  if (JSON.stringify(taskKeys(team)) !== JSON.stringify(taskKeys(single)))
    throw new Error("Comparison task sets differ");
  const fingerprints = (report: Report) =>
    [
      ...new Set(
        report.attempts.map((attempt) =>
          JSON.stringify([
            attempt.group,
            attempt.taskId,
            attempt.taskFingerprint,
          ]),
        ),
      ),
    ].sort();
  if (
    JSON.stringify(fingerprints(team)) !== JSON.stringify(fingerprints(single))
  )
    throw new Error("Comparison task/check/fixture fingerprints differ");
  return { kind: "routed-team-vs-single", team, single };
}

export function renderRoutedComparison(report: RoutedComparison): string {
  const headings = [
    "Successes / attempts",
    "Success rate",
    "Estimated USD/success",
    "Wall time (s)",
    "Mean wall time (s)",
    "Rounds",
    "Fix rounds",
    "Checks passed while BLOCK",
    "Verified successes",
    "Estimated USD/verified success",
  ];
  const metrics = (m: Metrics) => [
    `${m.successes}/${m.attempts}`,
    percent.format(m.successRate),
    m.costPerSuccess === "n/a"
      ? "n/a"
      : bounded(dollars.format(m.costPerSuccess), m.costLowerBound),
    seconds.format(m.wallTimeMs / 1000),
    m.attempts ? seconds.format(m.wallTimeMs / m.attempts / 1000) : "n/a",
    m.rounds ?? 0,
    m.fixRounds ?? 0,
    m.checksPassedWhileBlocked ?? "n/a",
    m.verifiedSuccesses ?? "n/a",
    m.costPerVerifiedSuccess === undefined || m.costPerVerifiedSuccess === "n/a"
      ? "n/a"
      : bounded(dollars.format(m.costPerVerifiedSuccess), m.costLowerBound),
  ];
  const rows: string[] = [];
  for (const configuration of ["baseline", "agenthead"] as const) {
    rows.push(
      row([
        "Overall",
        configuration,
        "",
        ...metrics(report.team.summary[configuration]),
        ...metrics(report.single.summary[configuration]),
      ]),
    );
    for (const task of report.team.tasks) {
      const other = report.single.tasks.find(
        (entry) => entry.taskId === task.taskId && entry.group === task.group,
      )!;
      rows.push(
        row([
          task.group,
          configuration,
          task.taskId,
          ...metrics(task[configuration]),
          ...metrics(other[configuration]),
        ]),
      );
    }
  }
  const assignment = (side: "team" | "single") =>
    `${side}: ${roles
      .map((role) => {
        const target = report[side].config.routing![role];
        return `${role}=${target.agent}/${target.model}/${target.effort}`;
      })
      .join(", ")}`;
  return [
    "# Routed team vs single model",
    "",
    assignment("team"),
    "",
    assignment("single"),
    "",
    row([
      "Scope",
      "Context",
      "Task",
      ...headings.map((h) => `team ${h}`),
      ...headings.map((h) => `single ${h}`),
    ]),
    row([
      "---",
      "---",
      "---",
      ...Array<string>(headings.length * 2).fill("---:"),
    ]),
    ...rows,
    "",
    "All costs are estimated API-equivalent USD from per-model rates, not subscription invoices. Cost per success includes failed attempts; no successes is n/a. Wall time includes agent work and the final hidden isolated check. Rounds include the initial implementation/review; fix rounds exclude it.",
    "",
    "Single uses self-verification by the same model in a separate fresh call and disposable workspace. Team verification uses a different agent/model. Hidden checks decide success independently of SHIP/BLOCK verdicts. Missing token usage is estimated from visible text and can undercount tool traffic.",
    "",
    "Checks passed while BLOCK counts passing attempts that ended with conductor status block, once per attempt; earlier BLOCKs followed by SHIP are excluded. Missing metrics in older reports are n/a.",
    "",
    "A verified success passed the hidden check and ended with a conductor SHIP; when the run required a repro test, the repro must also have failed on base and passed after the change. Cost per verified success includes failed attempts; none is n/a.",
    "",
    ...(["team", "single"] as const).flatMap((side) =>
      report[side].stopped
        ? [
            `${side} stopped early: ${report[side].attempts.length}/${report[side].stopped!.plannedAttempts} attempts. ${report[side].stopped!.reason}`,
            "",
          ]
        : [],
    ),
  ].join("\n");
}
