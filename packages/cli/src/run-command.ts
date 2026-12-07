import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  loadRoutingConfig,
  parsePricingTable,
  type RoutingRole,
} from "@agenthead/core";
import {
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_ROUNDS,
  agentRegistry,
  discoverAgents,
  DevinAgentAdapter,
  runTask,
  type AgentAdapter,
  type RunDependencies,
} from "@agenthead/conductor";
import { localizeProject } from "@agenthead/graph";
import {
  CommandError,
  UsageError,
  emit,
  openStore,
  parse,
  type Context,
} from "./context.js";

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
  const discovered = (await discoverAgents({ cwd })).map((agent) => ({
    agent: agent.id === "claude" ? "claude-code" : agent.id,
    status:
      (agent.id !== "devin" || experimentalDevin) &&
      (agent.status === "available" || agent.status === "auth-unknown")
        ? ("available" as const)
        : ("unavailable" as const),
  }));
  return {
    adapters: agentRegistry.map((agent) =>
      agent.id === "devin"
        ? new DevinAgentAdapter({ experimental: experimentalDevin })
        : agent.create(),
    ),
    routingConfig,
    agents:
      routingConfig.agents?.map((entry) => ({
        ...entry,
        status:
          discovered.find(
            (agent) => agent.agent.toLowerCase() === entry.agent.toLowerCase(),
          )?.status === "available"
            ? (entry.status ?? "available")
            : "unavailable",
      })) ?? discovered,
  };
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
    agents: { type: "string" },
    pricing: { type: "string" },
    "plan-timeout": { type: "string" },
    "implement-timeout": { type: "string" },
    "verify-timeout": { type: "string" },
    localize: { type: "string" },
  });
  if (values.localize !== undefined && values.localize !== "graph")
    throw new UsageError('--localize must be "graph"');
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
  const store = openStore(ctx);
  try {
    const summary = await runTask(
      {
        task,
        cwd: ctx.cwd,
        budgetTokens,
        maxRounds,
        roleTimeoutsMs,
        quotaCooldownMinutes,
        ...(values.localize ? { localize: "graph" as const } : {}),
      },
      {
        ...dependencies,
        store,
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
        `Fix rounds: ${summary.fixRounds}/${maxRounds}; tokens: ${summary.tokensUsed}/${summary.budgetTokens}${summary.estimatedUsage ? " (includes estimates)" : ""}`,
        ...(summary.cost === undefined
          ? []
          : [`Estimated cost (USD): ${summary.cost}`]),
        ...summary.cooldowns.map(
          (cooldown) =>
            `Cooldown: ${cooldown.agent} (${cooldown.reason}) until ${cooldown.until}`,
        ),
        `Changed files: ${summary.changedFiles.join(", ") || "none"}`,
        `Agents: ${summary.attempts.map((a) => `${a.role}=${a.agent}/${a.model}`).join(", ") || "none"}`,
        `Ledger: ${summary.ledger.verified ? "verified" : "unverified"}; inspect with agenthead ledger show --task ${summary.taskId}`,
        ...(summary.findings ? [summary.findings] : []),
      ].join("\n"),
    );
    return summary.status === "ship" ? 0 : 1;
  } finally {
    store.close();
  }
}
