import { classifyTask, type TaskClass } from "./router.js";
import { calculateCost, parsePricingTable, type Usage } from "./pricing.js";
import {
  DEFAULT_ROUTING_AGENTS,
  independenceKey,
  validateRoutingConfig,
  type RoutingConfig,
  type RoutingRole,
  type RoutingTarget,
} from "./routing.js";

export interface RoutingObservation extends RoutingTarget {
  taskClass: TaskClass;
  role: RoutingRole;
  success: boolean;
  cost: number;
  source: string;
}
export interface LearningRow extends RoutingTarget {
  taskClass: TaskClass;
  role: RoutingRole;
  attempts: number;
  successes: number;
  successRate: number;
  totalCost: number;
  costPerSuccess: number | null;
  sources: string[];
  selected: boolean;
}
export interface RoutingLearning {
  tolerance: number;
  minSamples: number;
  rows: LearningRow[];
  warnings: string[];
  config: RoutingConfig;
}
const roles = ["plan", "implement", "verify"] as const;
const classes = [
  "question",
  "bug_fix",
  "feature",
  "architecture",
  "security_review",
  "learning",
  "refactor",
] as const;
function record(value: unknown, at: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new TypeError(`${at} must be an object`);
  return value as Record<string, unknown>;
}
function nonblank(value: unknown): value is string {
  return typeof value === "string" && !!value.trim() && value.trim() === value;
}
function money(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}
/** Calls that never reached the model (server down, model missing, no memory) say nothing about it. */
const environmentFailure = (call: Record<string, unknown>) =>
  record(call.localFailure ?? {}, "localFailure").environment === true;
const localProvider = (value: unknown) =>
  value === "ollama" || value === "lmstudio" ? value : undefined;
const agentId = (agent: string) =>
  agent.toLowerCase() === "claude" ? "claude-code" : agent.toLowerCase();

/** Read the bench Report / RoutedComparison shapes without a dependency on bench. */
export function benchObservations(
  value: unknown,
  source: string,
): { observations: RoutingObservation[]; warnings: string[] } {
  const observations: RoutingObservation[] = [];
  const warnings = new Set<string>();
  const read = (value: unknown, label: string) => {
    const report = record(value, label);
    if (report.kind === "routed-team-vs-single") {
      read(report.team, `${label}:team`);
      read(report.single, `${label}:single`);
      return;
    }
    const config = record(report.config, `${label}.config`);
    if (!Array.isArray(report.attempts))
      throw new TypeError(`${label}.attempts must be an array`);
    for (const [index, value] of report.attempts.entries()) {
      const at = `${label}.attempts[${index}]`;
      const attempt = record(value, at);
      if (typeof attempt.passed !== "boolean" || !nonblank(attempt.taskId))
        throw new TypeError(`${at} needs passed and taskId`);
      let taskClass: TaskClass;
      if (attempt.taskClass !== undefined) {
        if (!classes.includes(attempt.taskClass as TaskClass))
          throw new TypeError(`${at}.taskClass is invalid`);
        taskClass = attempt.taskClass as TaskClass;
      } else {
        taskClass = classifyTask(
          typeof attempt.prompt === "string"
            ? attempt.prompt
            : attempt.taskId.replace(/[-_/]+/g, " "),
        ).class;
        warnings.add(
          `${label}: older task classes inferred from prompt/taskId; regenerate reports for exact prompt classification.`,
        );
      }
      const conductor =
        attempt.conductor === undefined
          ? undefined
          : record(attempt.conductor, `${at}.conductor`);
      if (conductor && !Array.isArray(conductor.calls))
        throw new TypeError(`${at}.conductor.calls must be an array`);
      const calls = conductor ? (conductor.calls as unknown[]) : [attempt];
      const lastRound = conductor
        ? Math.max(
            0,
            ...calls.map((call) => {
              const c = record(call, at);
              return c.role === "implement" && typeof c.round === "number"
                ? c.round
                : 0;
            }),
          )
        : 0;
      for (const raw of calls) {
        const call = record(raw, at);
        const role = conductor ? call.role : "implement";
        if (!roles.includes(role as RoutingRole))
          throw new TypeError(`${at}: invalid role`);
        const fixed =
          config.routing === undefined
            ? undefined
            : record(config.routing, `${label}.config.routing`)[role as string];
        const routed =
          fixed === undefined
            ? undefined
            : record(fixed, `${at}.routing.${role}`);
        const agent = conductor ? call.agent : config.agent;
        const model = conductor ? call.model : config.model;
        const provider = conductor ? call.provider : config.provider;
        const baseUrl = conductor ? call.baseUrl : config.baseUrl;
        if (conductor && environmentFailure(call)) {
          warnings.add(
            `${label}: skipped local calls that failed before reaching the model (server down, model not pulled, out of memory); they say nothing about its quality.`,
          );
          continue;
        }
        // Self-reviews from single-agent benchmarks are not independent evidence.
        if (
          role === "verify" &&
          calls.some((raw) => {
            const author = record(raw, at);
            return (
              author.role === "implement" &&
              typeof author.agent === "string" &&
              typeof agent === "string" &&
              typeof author.model === "string" &&
              typeof model === "string" &&
              // Local weights are the same reviewer whatever agent or server runs them.
              independenceKey({
                agent: agentId(author.agent),
                model: author.model,
                provider: localProvider(author.provider),
              }) ===
                independenceKey({
                  agent: agentId(agent),
                  model,
                  provider: localProvider(provider),
                })
            );
          })
        )
          continue;
        // Older conductor calls lacked effort; fixed bench routing supplies it.
        const effort =
          call.effort ??
          (routed && routed.agent === agent && routed.model === model
            ? routed.effort
            : undefined) ??
          (!conductor ? config.effort : undefined);
        if (!nonblank(agent) || !nonblank(model))
          throw new TypeError(`${at}: missing agent/model`);
        if (!["low", "medium", "high", "xhigh"].includes(String(effort))) {
          warnings.add(
            `${label}: skipped calls with unknown effort; no effort is invented.`,
          );
          continue;
        }
        let cost = call.cost;
        if (cost === undefined && config.pricing !== undefined && call.usage) {
          const prices = parsePricingTable(config.pricing);
          if (Object.hasOwn(prices, model))
            cost = calculateCost(call.usage as Usage, prices[model]!);
        }
        if (!money(cost))
          throw new TypeError(`${at}: missing or invalid call cost`);
        observations.push({
          taskClass,
          role: role as RoutingRole,
          agent: agentId(agent),
          model: model.toLowerCase(),
          effort: effort as RoutingTarget["effort"],
          ...(provider === "ollama" || provider === "lmstudio"
            ? { provider }
            : {}),
          ...(provider && typeof baseUrl === "string" ? { baseUrl } : {}),
          cost,
          source: label,
          success:
            !call.error &&
            (role === "verify"
              ? call.verdict === (attempt.passed ? "SHIP" : "BLOCK")
              : attempt.passed) &&
            (!conductor ||
              (call.exitCode === 0 &&
                (role !== "implement" || call.round === lastRound))),
        });
      }
    }
  };
  read(value, source);
  return { observations, warnings: [...warnings] };
}

/** Absolute success-rate tolerance; failures contribute cost even with zero successes. */
export function learnRouting(
  observations: readonly RoutingObservation[],
  options: {
    tolerance?: number;
    minSamples?: number;
    config?: RoutingConfig;
  } = {},
): RoutingLearning {
  const tolerance = options.tolerance ?? 0.05;
  const minSamples = options.minSamples ?? 3;
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 1)
    throw new TypeError("tolerance must be between 0 and 1");
  if (!Number.isSafeInteger(minSamples) || minSamples < 1)
    throw new TypeError("minSamples must be a positive integer");
  const config: RoutingConfig = structuredClone(options.config ?? {});
  validateRoutingConfig(config);
  const buckets = new Map<string, LearningRow>();
  for (const o of observations) {
    if (
      !classes.includes(o.taskClass) ||
      !roles.includes(o.role) ||
      typeof o.success !== "boolean" ||
      !money(o.cost)
    )
      throw new TypeError("Invalid routing observation");
    validateRoutingConfig({
      classes: {
        [o.taskClass]: {
          [o.role === "verify" ? "plan" : o.role]: [
            {
              agent: o.agent,
              model: o.model,
              effort: o.effort,
              ...(o.provider ? { provider: o.provider } : {}),
              ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}),
            },
          ],
        },
      },
    });
    const target = {
      agent: agentId(o.agent),
      model: o.model.toLowerCase(),
      effort: o.effort,
      ...(o.provider ? { provider: o.provider } : {}),
      ...(o.baseUrl ? { baseUrl: o.baseUrl } : {}),
    };
    const key = JSON.stringify([
      o.taskClass,
      o.role,
      target.agent,
      target.model,
      target.effort,
      target.provider ?? null,
      target.baseUrl ?? null,
    ]);
    const row = buckets.get(key) ?? {
      ...target,
      taskClass: o.taskClass,
      role: o.role,
      attempts: 0,
      successes: 0,
      successRate: 0,
      totalCost: 0,
      costPerSuccess: null,
      sources: [],
      selected: false,
    };
    row.attempts++;
    row.successes += Number(o.success);
    row.totalCost += o.cost;
    if (!Number.isFinite(row.totalCost))
      throw new TypeError("Learning cost exceeds numeric range");
    if (!row.sources.includes(o.source)) row.sources.push(o.source);
    buckets.set(key, row);
  }
  const rows = [...buckets.values()].sort((a, b) =>
    JSON.stringify([
      a.taskClass,
      a.role,
      a.agent,
      a.model,
      a.effort,
      a.provider ?? "",
      a.baseUrl ?? "",
    ]).localeCompare(
      JSON.stringify([
        b.taskClass,
        b.role,
        b.agent,
        b.model,
        b.effort,
        b.provider ?? "",
        b.baseUrl ?? "",
      ]),
    ),
  );
  for (const row of rows) {
    row.successRate = row.successes / row.attempts;
    row.costPerSuccess = row.successes ? row.totalCost / row.successes : null;
    row.sources.sort();
  }
  for (const taskClass of classes)
    for (const role of roles) {
      const eligible = rows.filter(
        (row) =>
          row.taskClass === taskClass &&
          row.role === role &&
          row.attempts >= minSamples &&
          row.successes > 0 &&
          (role !== "verify" ||
            (row.agent !== "devin" && ["medium", "high"].includes(row.effort))),
      );
      const best = Math.max(...eligible.map((row) => row.successRate));
      const selected = eligible
        .filter((row) => row.successRate + tolerance + Number.EPSILON >= best)
        .sort(
          (a, b) =>
            a.costPerSuccess! - b.costPerSuccess! ||
            b.successRate - a.successRate ||
            b.attempts - a.attempts ||
            JSON.stringify(a).localeCompare(JSON.stringify(b)),
        );
      if (!selected.length) continue;
      for (const row of selected) row.selected = true;
      config.classes ??= {};
      config.classes[taskClass] ??= {};
      config.classes[taskClass]![role] = selected.map(
        ({ agent, model, effort, provider, baseUrl }) => ({
          agent,
          model,
          effort,
          ...(provider ? { provider } : {}),
          ...(baseUrl ? { baseUrl } : {}),
        }),
      );
    }
  // Include learned custom agents in the planning inventory, retaining existing health constraints.
  const inventory = [...(config.agents ?? DEFAULT_ROUTING_AGENTS)];
  for (const row of rows.filter((row) => row.selected))
    if (!inventory.some((entry) => agentId(entry.agent) === row.agent))
      inventory.push({ agent: row.agent });
  if (config.agents || inventory.length > DEFAULT_ROUTING_AGENTS.length)
    config.agents = inventory;
  validateRoutingConfig(config);
  return { tolerance, minSamples, rows, warnings: [], config };
}
