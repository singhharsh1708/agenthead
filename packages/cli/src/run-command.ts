import { constants } from "node:os";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadRoutingConfig,
  parsePackLayout,
  localModelsFor,
  parsePricingTable,
  type ContextPack,
  type RoutingRole,
} from "@agenthead/core";
import {
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_ROUNDS,
  agentRegistry,
  discoverAgents,
  DevinAgentAdapter,
  killActiveAgents,
  runTask,
  renderTaskPrompt,
  type AgentAdapter,
  type RunDependencies,
  type RunSummary,
  type RunTaskOptions,
} from "@agenthead/conductor";
import { loadGraphSignals, localizeProject } from "@agenthead/graph";
import {
  CommandError,
  UsageError,
  emit,
  openStore,
  parse,
  type Context,
} from "./context.js";

import { packEvidence, planEvidence } from "./pack-adapter.js";

function integer(
  value: string | undefined,
  fallback: number,
  name: string,
  minimum: number,
): number {
  if (value === undefined) return fallback;
  const parsed = Number(value);
  if (
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(parsed) ||
    parsed < minimum
  ) {
    throw new UsageError(`${name} must be a whole number >= ${minimum}`);
  }
  return parsed;
}

/** Split a command line into argv, honoring single and double quotes; no shell. */
export function splitCommand(line: string, name: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote = "";
  let started = false;
  for (const char of line) {
    if (quote) {
      if (char === quote) quote = "";
      else current += char;
    } else if (char === '"' || char === "'") {
      quote = char;
      started = true;
    } else if (/\s/.test(char)) {
      if (started || current) parts.push(current);
      current = "";
      started = false;
    } else current += char;
  }
  if (quote) throw new UsageError(`${name} has an unclosed quote`);
  if (started || current) parts.push(current);
  if (!parts.length || !parts[0]?.trim())
    throw new UsageError(`${name} must not be empty`);
  return parts;
}

/** Explicit module loading keeps test adapters and local agent CLIs interchangeable. */
export async function loadAgents(
  path: string,
  cwd: string,
): Promise<RunDependencies> {
  const module = (await import(
    pathToFileURL(resolve(cwd, path)).href
  )) as Partial<RunDependencies>;
  if (
    !Array.isArray(module.adapters) ||
    !module.adapters.every(
      (adapter: AgentAdapter) =>
        adapter &&
        typeof adapter.name === "string" &&
        typeof adapter.run === "function",
    )
  ) {
    throw new CommandError(
      "Agent module must export an adapters array of AgentAdapter objects",
    );
  }
  if (
    module.routeTask !== undefined &&
    typeof module.routeTask !== "function"
  ) {
    throw new CommandError("Agent module routeTask must be a function");
  }
  return {
    adapters: module.adapters,
    agents: module.agents,
    routingConfig: module.routingConfig,
    routeTask: module.routeTask,
    pricing: module.pricing,
  };
}

export async function nativeAgents(
  cwd: string,
  experimentalDevin = false,
): Promise<RunDependencies> {
  const routingConfig = loadRoutingConfig(cwd);
  const discovered = (await discoverAgents({ cwd })).map((agent) => {
    const id = agent.id === "claude" ? "claude-code" : agent.id;
    // A CLI that is installed but not logged in can still run a local model
    // (Ollama, LM Studio): offer it for those models only, never its cloud ones.
    const localOnly =
      agent.status === "auth-missing" || agent.status === "login-required"
        ? localModelsFor(routingConfig, id)
        : [];
    return {
      agent: id,
      status:
        (agent.id !== "devin" || experimentalDevin) &&
        (agent.status === "available" ||
          agent.status === "auth-unknown" ||
          localOnly.length > 0)
          ? ("available" as const)
          : ("unavailable" as const),
      ...(localOnly.length ? { models: localOnly } : {}),
    };
  });
  return {
    adapters: agentRegistry.map((agent) =>
      agent.id === "devin"
        ? new DevinAgentAdapter({ experimental: experimentalDevin })
        : agent.create(),
    ),
    routingConfig,
    agents:
      routingConfig.agents?.map((entry) => {
        const found = discovered.find(
          (agent) => agent.agent.toLowerCase() === entry.agent.toLowerCase(),
        );
        return {
          ...entry,
          status:
            found?.status === "available"
              ? (entry.status ?? "available")
              : "unavailable",
          ...(found && "models" in found && !entry.models
            ? { models: found.models }
            : {}),
        };
      }) ?? discovered,
  };
}

/** The lines a run prints about local models: spend, totals, unloads and fallbacks. */
export function localLines(summary: RunSummary): string[] {
  return [
    ...(summary.costBreakdown
      ? [
          `Spend (USD): cloud ${summary.costBreakdown.cloudUsd ?? "unknown (no rates for a cloud model; pass --pricing)"}${summary.costLowerBound ? " (lower bound)" : ""}; local 0; equivalent cloud cost of the local tokens ${summary.costBreakdown.equivalentCloudUsd === undefined ? "n/a (no reference rate: give a local model a reference rate in --pricing or set local.referenceModel)" : `${summary.costBreakdown.equivalentCloudUsd} at ${summary.costBreakdown.reference}`}`,
        ]
      : []),
    ...(summary.local
      ? [
          `Local: ${summary.local.calls} call${summary.local.calls === 1 ? "" : "s"} (${summary.local.failed} failed), ${summary.local.inputTokens} in / ${summary.local.outputTokens} out tokens, load ${(summary.local.loadMs / 1000).toFixed(1)} s, generation ${(summary.local.generationMs / 1000).toFixed(1)} s${summary.local.tokensPerSecond === undefined ? "" : `, ~${summary.local.tokensPerSecond} tokens/s`}`,
        ]
      : []),
    ...summary.attempts.flatMap((a) =>
      (a.local?.unloaded ?? []).map(
        (model) =>
          `Unloaded ${model} to make room for ${a.model} (before the ${a.role} call)`,
      ),
    ),
    ...(summary.fallbacks ?? []).map(
      (fallback) =>
        `Fallback: ${fallback.role} ${fallback.provider}/${fallback.model} failed (${fallback.kind}): ${fallback.reason}${fallback.to ? `; ran ${fallback.to.agent}/${fallback.to.model} instead` : "; no further choice"}`,
    ),
  ];
}

export async function conductorRun(
  args: string[],
  ctx: Context,
): Promise<number> {
  const { values, positionals } = parse(args, {
    "experimental-devin": { type: "boolean" },
    "quota-cooldown": { type: "string" },
    "budget-tokens": { type: "string" },
    "max-rounds": { type: "string" },
    "implement-reserve": { type: "string" },
    agents: { type: "string" },
    pricing: { type: "string" },
    "plan-timeout": { type: "string" },
    "implement-timeout": { type: "string" },
    "verify-timeout": { type: "string" },
    localize: { type: "string" },
    layout: { type: "string" },
    "repack-after-plan": { type: "boolean" },
    "repack-iterations": { type: "string" },
    "require-repro": { type: "boolean" },
    "required-check": { type: "string", multiple: true },
    "repro-command": { type: "string" },
    "regression-command": { type: "string" },
    "protected-tests": { type: "string", multiple: true },
    "allow-test-edits": { type: "boolean" },
    "assertion-pattern": { type: "string" },
  });
  if (values.localize !== undefined && values.localize !== "graph")
    throw new UsageError('--localize must be "graph"');
  let layout;
  try {
    layout = parsePackLayout(values.layout ?? "ranked");
  } catch {
    throw new UsageError("--layout must be ranked, edges or descending");
  }
  const repackIterations = integer(
    values["repack-iterations"],
    1,
    "--repack-iterations",
    1,
  );
  if (values["repack-iterations"] !== undefined && !values["repack-after-plan"])
    throw new UsageError("--repack-iterations requires --repack-after-plan");
  const requiredChecks = values["required-check"]?.map((line) =>
    splitCommand(line, "--required-check"),
  );
  const [task, ...extra] = positionals;
  if (!task?.trim() || extra.length)
    throw new UsageError("agenthead run takes one quoted task");
  const budgetTokens = integer(
    values["budget-tokens"],
    DEFAULT_BUDGET_TOKENS,
    "--budget-tokens",
    1,
  );
  const maxRounds = integer(
    values["max-rounds"],
    DEFAULT_MAX_ROUNDS,
    "--max-rounds",
    0,
  );
  if (maxRounds > 2)
    throw new UsageError("--max-rounds cannot exceed two fix rounds");
  const reserveText = values["implement-reserve"];
  const implementReserve =
    reserveText === undefined
      ? undefined
      : reserveText.trim() === ""
        ? Number.NaN
        : Number(reserveText);
  if (
    implementReserve !== undefined &&
    !(implementReserve >= 0 && implementReserve <= 0.9)
  )
    throw new UsageError("--implement-reserve must be a number from 0 to 0.9");
  const path = values.agents ?? process.env.AGENTHEAD_AGENTS_MODULE;
  const dependencies: RunDependencies = path
    ? await loadAgents(path, ctx.cwd)
    : await nativeAgents(ctx.cwd, values["experimental-devin"]);
  const roleTimeoutsMs: Partial<Record<RoutingRole, number>> = {};
  for (const role of ["plan", "implement", "verify"] as const) {
    const flag = `${role}-timeout` as const;
    if (values[flag] !== undefined) {
      const ms = integer(values[flag], 0, `--${flag}`, 1) * 1000;
      if (ms >= 2 ** 31)
        throw new UsageError(`--${flag} must be below 2147483.648 seconds`);
      roleTimeoutsMs[role] = ms;
    }
  }
  if (values.pricing)
    dependencies.pricing = parsePricingTable(
      JSON.parse(readFileSync(resolve(ctx.cwd, values.pricing), "utf8")),
    );
  const quotaCooldownMinutes = integer(
    values["quota-cooldown"],
    5,
    "--quota-cooldown",
    1,
  );
  if (quotaCooldownMinutes * 60_000 >= 2 ** 31)
    throw new UsageError("--quota-cooldown is too large");
  for (const flag of [
    "repro-command",
    "regression-command",
    "assertion-pattern",
  ] as const)
    if (values[flag] !== undefined && !values["require-repro"])
      throw new UsageError(`--${flag} requires --require-repro`);
  let repro: RunTaskOptions["repro"];
  if (values["require-repro"]) {
    if (!values["repro-command"])
      throw new UsageError(
        '--require-repro needs --repro-command, for example --repro-command "npx vitest run {file}"',
      );
    const command = splitCommand(values["repro-command"], "--repro-command");
    if (!command.some((part) => part.includes("{file}")))
      throw new UsageError("--repro-command must contain {file}");
    repro = {
      command,
      ...(values["regression-command"]
        ? {
            regressionCommand: splitCommand(
              values["regression-command"],
              "--regression-command",
            ),
          }
        : {}),
      ...(values["assertion-pattern"] === undefined
        ? {}
        : { assertionPattern: values["assertion-pattern"] }),
    };
    if (repro.assertionPattern !== undefined)
      try {
        new RegExp(repro.assertionPattern);
      } catch {
        throw new UsageError("--assertion-pattern must be a valid regex");
      }
  }
  const store = openStore(ctx);
  // Agents and repro commands run in their own process groups, which a
  // terminal's Ctrl-C does not reach: stop them before exiting.
  const stop = (["SIGINT", "SIGTERM"] as const).map((signal) => {
    const handler = () => {
      killActiveAgents();
      process.exit(128 + constants.signals[signal]);
    };
    process.on(signal, handler);
    return [signal, handler] as const;
  });
  try {
    const graph = values["repack-after-plan"]
      ? loadGraphSignals(ctx.cwd)
      : undefined;
    let currentPack: ContextPack | undefined;
    const render = (pack: ContextPack) =>
      renderTaskPrompt(task, {
        configuration: "agenthead",
        pack,
        config: { coldCache: false, packLayout: layout },
      });
    if (values["repack-after-plan"])
      currentPack = packEvidence(
        store,
        store.searchTask(task).filter((record) => !record.stale),
        task,
        undefined,
        graph,
      );
    const summary = await runTask(
      {
        task,
        ...(values["repack-after-plan"]
          ? {
              repackAfterPlan: true,
              repackIterations,
              repackFallbackTask: render(currentPack!),
            }
          : {}),
        cwd: ctx.cwd,
        budgetTokens,
        maxRounds,
        ...(implementReserve === undefined ? {} : { implementReserve }),
        roleTimeoutsMs,
        quotaCooldownMinutes,
        ...(values.localize ? { localize: "graph" as const } : {}),
        ...(repro ? { repro } : {}),
        requiredChecks,
        ...(values["protected-tests"]
          ? { protectedGlobs: values["protected-tests"] }
          : {}),
        ...(values["allow-test-edits"] ? { allowTestEdits: true } : {}),
      },
      {
        ...dependencies,
        store,
        ...(values["repack-after-plan"]
          ? {
              repack: (plan: string) => {
                const packed = packEvidence(
                  store,
                  planEvidence(store, task, plan, graph).filter(
                    (record) => !record.stale,
                  ),
                  task,
                  currentPack!.budget,
                  graph,
                  false,
                  layout,
                  values.localize ? "graph" : undefined,
                  plan,
                  currentPack,
                );
                currentPack = packed;
                return { task: render(packed), evidence: packed.planRepack! };
              },
            }
          : {}),
        ...(values.localize
          ? {
              localize: (text: string) => {
                const found = localizeProject(ctx.cwd, text);
                return found.status === "ok" ? found.localization : undefined;
              },
            }
          : {}),
      },
    );
    emit(
      ctx,
      values.json,
      summary,
      [
        `${summary.status.toUpperCase()}: ${summary.reason}`,
        `Task: ${summary.taskId}`,
        `Check policy: ${summary.checkPolicy ?? "reported_only"}`,
        ...(summary.checks ?? []).map(
          (entry) =>
            `Check [${entry.provenance}]: ${entry.command}; exit ${entry.exit_code}${entry.execution ? `; check_id ${entry.execution.check_id}${entry.execution.rejection ? `; ${entry.execution.rejection}` : ""}` : ""}`,
        ),
        `Fix rounds: ${summary.fixRounds}/${maxRounds}; tokens: ${summary.tokensUsed}/${summary.budgetTokens}${summary.usageLowerBound ? " (lower-bound usage)" : ""}${summary.estimatedUsage ? " (includes estimates)" : ""}`,
        ...(summary.planOverdraft
          ? [
              `Plan used ${summary.planOverdraft.planTokens} of ${summary.budgetTokens} tokens, past its share; because of --implement-reserve the budget was raised to ${summary.planOverdraft.effectiveBudgetTokens}`,
            ]
          : []),
        ...(summary.cost === undefined
          ? []
          : [
              `Estimated cost (USD): ${summary.cost}${summary.costLowerBound ? " (lower bound)" : ""}`,
            ]),
        ...localLines(summary),
        `Protection: ${summary.protection.blockedEdits.length} blocked, ${summary.protection.allowedEdits.length} allowed by override, ${summary.protection.configEdits.length} config edits flagged for review, ${summary.protection.addedTests.length} new tests`,
        ...(summary.repro
          ? [
              `Repro: ${summary.repro.outcome}; base exit ${summary.repro.base?.exitCode ?? "n/a"}, after exit ${summary.repro.after?.exitCode ?? "n/a"}; hash ${summary.repro.reproHash?.slice(0, 12) ?? "n/a"}`,
            ]
          : []),
        ...summary.cooldowns.map(
          (cooldown) =>
            `Cooldown: ${cooldown.agent} (${cooldown.reason}) until ${cooldown.until}`,
        ),
        `Changed files: ${summary.changedFiles.join(", ") || "none"}`,
        `Agents: ${summary.attempts.map((a) => `${a.role}=${a.agent}/${a.model}${a.provider ? `@${a.provider}` : ""}`).join(", ") || "none"}`,
        `Ledger: ${summary.ledger.verified ? "verified" : "unverified"}; inspect with agenthead ledger show --task ${summary.taskId}`,
        ...(summary.findings ? [summary.findings] : []),
      ].join("\n"),
    );
    return summary.status === "ship" ? 0 : 1;
  } finally {
    for (const [signal, handler] of stop) process.off(signal, handler);
    store.close();
  }
}
