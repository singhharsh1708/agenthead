import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  ClaudeAgentAdapter,
  claudePricing,
  claudeRates,
  DEFAULT_CLAUDE_MODEL,
  type MessagesClient,
} from "./claude.js";
import { CodexAgentAdapter } from "./codex.js";
import { RoutedAgentAdapter } from "./routed.js";
import {
  isRoutedAgent,
  parseBenchRouting,
  validateRoutedConfig,
} from "./routing-config.js";
import type { AgentAdapter as NativeAdapter } from "@agenthead/conductor";
import { parsePackLayout } from "@agenthead/core";
import { fakeAgent } from "./fake.js";
import { killActiveAgents } from "./processes.js";
import {
  examplePricing,
  parsePricingTable,
  type Rates,
  type PricingTable,
} from "./pricing.js";
import {
  buildReport,
  buildRoutedComparison,
  renderRoutedComparison,
  type Report,
  renderMarkdown,
  serializeReport,
  type Stopped,
} from "./report.js";
import {
  BudgetExhaustedError,
  cleanupActive,
  configurations,
  runTasks,
  StopRunError,
  type AgentAdapter,
  type RunConfig,
} from "./runner.js";
import { renderValidation, validateTasks } from "./validate.js";
import { DEFAULT_CHECK_TIMEOUT_MS, loadTasks } from "./tasks.js";

const help = `Usage: agenthead-bench run [--tasks <dir>] [options]
       agenthead-bench validate --tasks <dir> [--cache-dir <dir>] [--check-timeout <seconds>] [--out <report.json>]
       agenthead-bench compare --team <report.json> --single <report.json> [--out comparison.json]

  --agent fake|claude|codex|team|single
                                       fake is offline (default); claude uses the API;
                                       codex uses a local Codex CLI login;
                                       team/single route local codex or claude-code CLIs
  --routing <file>                     Fixed plan/implement/verify JSON targets (team/single)
                                       Each target sets agent, model and effort; Claude models:
                                       claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5
  --budget-tokens <n>                  Conductor token budget (default 100000)
  --max-rounds <n>                     Conductor fix rounds, 0 to 2 (default 2)
  --repro-command "<cmd {file}>"       Team only: require a repro test from the verifier model
                                       that fails on base and passes after the change (split on
                                       spaces, no shell, e.g. "node {file}"). Reports then
                                       count verified successes only when the repro verified
  --tasks <dir>                        Task set (default: the bundled dry-run tasks for
                                       fake, the bundled coding tasks for other agents)
  --repeats <count>                    Attempts per task (default 1)
  --model <name>                       Model (default fake, or claude-sonnet-5-5 for claude)
  --effort <name>                      Codex reasoning effort (required with --agent codex)
  --pricing <file>                     JSON rates in USD per million tokens (required for
                                       codex/team/single estimates; only --agent claude has built-in prices)
  --max-attempts <count>               Native agent total attempt cap (default and hard maximum 100)
  --attempt-timeout <seconds>          Wall-time per attempt: codex default 300, maximum 600;
                                       team/single default 1800, maximum 3600 (whole conductor run)
  --budget <usd>                       Per-attempt USD limit (default 1; Codex: unlimited,
                                       or an explicit estimate acceptance threshold)
  --budget-usd <usd>                   Run cap (required for claude; Codex: estimated,
                                       checked between attempts, may overshoot)
  --permissions read-only|workspace-write   Agent access (default workspace-write)
  --check-timeout <seconds>            Kill a check after this long (default 60; task.json
                                       can set its own checkTimeout)
  --context-budget <tokens|adaptive>   AgentHead evidence token budget. The default,
                                       adaptive, lets core size the pack (1,000 to
                                       4,000 tokens) and send none when it would not
                                       pay; a number packs to that budget, every time
  --pack-layout ranked|edges|descending  Order of the AgentHead pack (default ranked, unchanged).
                                       edges alternates the strongest evidence between the
                                       start and end and puts the task last, for a paired
                                       A/B on the same tasks and pack contents; descending
                                       is an experimental control (strict rank order, task
                                       last), not a recommended mode
  --recite                             After the task, ask the agent to list the evidence
                                       items it will use (an arm for either layout)
  --fake-recover                       Let the fake recover files its task names
                                       when AgentHead shows a view or omits them
  --cold-cache                         Isolate task caches per attempt (default)
  --no-cold-cache                      Allow task cache reuse across attempts
  --stop-on-pass                       End on a passing check (Codex: at turn boundaries)
  --edit-tool                          Offer edit_file (old_string/new_string)
  --prefix-cache                       Cache system prompt and tools explicitly
  --run-command                        Offer argv-only run_command to Claude (opt-in)
  --allow-unsandboxed-run-command      Accept repo commands without filesystem/network isolation
  --cache-dir <dir>                    Parent directory for run-private repo caches
  --out <file>                         JSON report path (default report.json)

Each task/repeat runs baseline and agenthead (core buildPack). The fake gets raw
context in baseline; Claude and Codex start from the prompt alone and explore.
The side-by-side Markdown table is written to stdout.
Routed Claude calls use fresh non-persistent sessions without user/project settings
or inherited MCP servers. Override its binary with AGENTHEAD_BENCH_CLAUDE_BIN;
AGENTHEAD_BENCH_CODEX_BIN and AGENTHEAD_BENCH_MCP_BIN also apply.
`;

export interface CliOptions {
  /** Replaces the Anthropic client, so tests never reach the network. */
  claudeClient?: MessagesClient;
  /** Inject fake conductor adapters for offline tests. */
  conductorAdapters?: readonly NativeAdapter[];
}

const bundledTasks = (set: string) =>
  fileURLToPath(new URL(`../tasks/${set}/`, import.meta.url));

async function writeJsonReport(path: string, json: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".agenthead-bench-"));
  try {
    const file = join(staging, "report.json");
    await writeFile(file, json);
    await rename(file, path);
  } finally {
    await rm(staging, { recursive: true, force: true, maxRetries: 10 });
  }
}

const numericFlags = new Set([
  "--budget",
  "--budget-usd",
  "--repeats",
  "--check-timeout",
  "--context-budget",
  "--max-attempts",
  "--attempt-timeout",
  "--budget-tokens",
  "--max-rounds",
]);

/**
 * parseArgs reads "--budget -1" as two options. Join a negative number to its
 * flag so the harness's own validation can reject it with a clear message.
 */
function joinNegativeNumbers(args: string[]): string[] {
  const joined: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const next = args[i + 1];
    if (numericFlags.has(arg) && next !== undefined && /^-[\d.]/.test(next)) {
      joined.push(`${arg}=${next}`);
      i++;
    } else {
      joined.push(arg);
    }
  }
  return joined;
}

export async function runCli(
  args: string[],
  options: CliOptions = {},
): Promise<void> {
  const { values, positionals } = parseArgs({
    args: joinNegativeNumbers(args),
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      tasks: { type: "string" },
      "cache-dir": { type: "string" },
      "run-command": { type: "boolean", default: false },
      "allow-unsandboxed-run-command": { type: "boolean", default: false },
      routing: { type: "string" },
      team: { type: "string" },
      single: { type: "string" },
      "budget-tokens": { type: "string" },
      "max-rounds": { type: "string" },
      "repro-command": { type: "string" },
      agent: { type: "string", default: "fake" },
      repeats: { type: "string", default: "1" },
      model: { type: "string" },
      effort: { type: "string" },
      "max-attempts": { type: "string" },
      "attempt-timeout": { type: "string" },
      pricing: { type: "string" },
      budget: { type: "string" },
      "budget-usd": { type: "string" },
      permissions: { type: "string", default: "workspace-write" },
      "check-timeout": { type: "string" },
      "context-budget": { type: "string", default: "adaptive" },
      "pack-layout": { type: "string" },
      recite: { type: "boolean", default: false },
      "fake-recover": { type: "boolean", default: false },
      "cold-cache": { type: "boolean", default: true },
      "no-cold-cache": { type: "boolean", default: false },
      "stop-on-pass": { type: "boolean", default: false },
      "edit-tool": { type: "boolean", default: false },
      "prefix-cache": { type: "boolean", default: false },
      out: { type: "string", default: "report.json" },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }
  if (positionals.length === 1 && positionals[0] === "validate") {
    if (!values.tasks) throw new Error("validate requires --tasks <dir>");
    const checkTimeoutMs =
      values["check-timeout"] === undefined
        ? undefined
        : Number(values["check-timeout"]) * 1000;
    if (
      checkTimeoutMs !== undefined &&
      (!Number.isFinite(checkTimeoutMs) || checkTimeoutMs <= 0)
    )
      throw new Error("Check timeout must be positive");
    const stop = () => {
      cleanupActive();
      process.exit(130);
    };
    process.once("SIGINT", stop);
    process.once("SIGTERM", stop);
    try {
      const results = await validateTasks(await loadTasks(values.tasks), {
        cacheDir: values["cache-dir"],
        checkTimeoutMs,
        onTaskComplete: (result) =>
          process.stdout.write(
            `${result.taskId}: ${result.valid ? "valid" : "INVALID"}; base=${result.base ?? "n/a"}, fix=${result.fix ?? "n/a"}; check ${Math.round(result.checkWallTimeMs)} ms${result.error ? `; ${result.error}` : ""}\n`,
          ),
      });
      if (args.some((arg) => arg === "--out" || arg.startsWith("--out=")))
        await writeJsonReport(
          values.out!,
          JSON.stringify(results, null, 2) + "\n",
        );
      process.stdout.write(renderValidation(results));
      if (results.some((result) => !result.valid))
        throw new Error("Repo task validation failed");
    } finally {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
    }
    return;
  }
  if (positionals.length === 1 && positionals[0] === "compare") {
    if (!values.team || !values.single)
      throw new Error("compare requires --team and --single report files");
    const team = JSON.parse(await readFile(values.team, "utf8")) as Report;
    const single = JSON.parse(await readFile(values.single, "utf8")) as Report;
    const comparison = buildRoutedComparison(team, single);
    await writeJsonReport(values.out, serializeReport(comparison));
    process.stdout.write(renderRoutedComparison(comparison));
    return;
  }
  if (positionals.length !== 1 || positionals[0] !== "run") {
    throw new Error("Expected 'run'. See --help for options.");
  }
  const { agent } = values;
  if (values["run-command"] && agent !== "claude")
    throw new Error("--run-command applies only to --agent claude");
  if (values["allow-unsandboxed-run-command"] && !values["run-command"])
    throw new Error("--allow-unsandboxed-run-command requires --run-command");
  if (
    agent !== "fake" &&
    agent !== "claude" &&
    agent !== "codex" &&
    !isRoutedAgent(agent)
  ) {
    throw new Error(
      `Unknown agent '${agent}'. Available agents: fake, claude, codex, team, single.`,
    );
  }
  if (
    values.permissions !== "read-only" &&
    values.permissions !== "workspace-write"
  ) {
    throw new Error("--permissions must be read-only or workspace-write");
  }
  const routed = isRoutedAgent(agent);
  if (
    !routed &&
    (values.routing !== undefined ||
      values["budget-tokens"] !== undefined ||
      values["max-rounds"] !== undefined ||
      values["repro-command"] !== undefined)
  )
    throw new Error(
      "--routing, --budget-tokens, --max-rounds and --repro-command require --agent team or single",
    );
  if (routed && !values.routing)
    throw new Error("--routing is required with --agent team or single");
  if (
    values["repro-command"] !== undefined &&
    !values["repro-command"].includes("{file}")
  )
    throw new Error("--repro-command must contain {file}");
  const routing = routed
    ? parseBenchRouting(
        JSON.parse(await readFile(values.routing ?? "", "utf8")),
      )
    : undefined;
  if (routed) {
    if (!values.pricing)
      throw new Error("--pricing is required for per-model routed estimates");
    if (values.model !== undefined || values.effort !== undefined)
      throw new Error("Routed models and efforts come from --routing");
  }
  if (agent === "codex") {
    if (!values.model?.trim())
      throw new Error("--model is required with --agent codex");
    if (!values.effort?.trim())
      throw new Error("--effort is required with --agent codex");
    if (values.pricing === undefined)
      throw new Error(
        "--pricing is required with --agent codex for API-equivalent estimates",
      );
    if (values["fake-recover"] || values["edit-tool"] || values["prefix-cache"])
      throw new Error(
        "--fake-recover, --edit-tool and --prefix-cache are not Codex options",
      );
  } else if (
    !routed &&
    (values.effort !== undefined ||
      values["max-attempts"] !== undefined ||
      values["attempt-timeout"] !== undefined)
  ) {
    throw new Error(
      "--effort, --max-attempts and --attempt-timeout apply only to --agent codex",
    );
  }
  const model =
    values.model ??
    (routing
      ? agent === "single"
        ? routing.implement.model
        : "routed-team"
      : agent === "claude"
        ? DEFAULT_CLAUDE_MODEL
        : "fake");
  let rates: Rates | undefined;
  let pricing: PricingTable | undefined;
  if (agent === "claude") {
    if (values.pricing !== undefined)
      throw new Error(
        "--pricing applies only to --agent fake; Claude prices are built in",
      );
    if (values["fake-recover"])
      throw new Error("--fake-recover applies only to --agent fake");
    if (values["budget-usd"] === undefined)
      throw new Error("--budget-usd is required with --agent claude");
    rates = claudeRates(model);
    if (!rates) {
      throw new Error(
        `Unsupported Claude model '${model}'. Supported: ${Object.keys(claudePricing).join(", ")}.`,
      );
    }
  } else {
    pricing =
      values.pricing === undefined
        ? examplePricing
        : parsePricingTable(JSON.parse(await readFile(values.pricing, "utf8")));
    rates = pricing[routing?.implement.model ?? model];
    if (!rates) {
      throw new Error(`Missing pricing for model '${model}'`);
    }
  }

  const checkTimeoutSeconds =
    values["check-timeout"] === undefined
      ? undefined
      : Number(values["check-timeout"]);
  if (
    checkTimeoutSeconds !== undefined &&
    (!Number.isFinite(checkTimeoutSeconds) || checkTimeoutSeconds <= 0)
  ) {
    throw new Error("Check timeout must be a positive number of seconds");
  }

  const runBudget = values["budget-usd"];
  const config: RunConfig = {
    agent,
    model,
    ...(agent === "codex" || routed
      ? {
          effort: values.effort,
          ...(values["max-attempts"] === undefined
            ? {}
            : { maxAttempts: Number(values["max-attempts"]) }),
          ...(values["attempt-timeout"] === undefined
            ? {}
            : { attemptTimeoutMs: Number(values["attempt-timeout"]) * 1000 }),
        }
      : {}),
    ...(routing
      ? {
          routing,
          pricing,
          ...(values["budget-tokens"] === undefined
            ? {}
            : { budgetTokens: Number(values["budget-tokens"]) }),
          ...(values["max-rounds"] === undefined
            ? {}
            : { maxRounds: Number(values["max-rounds"]) }),
          ...(values["repro-command"] === undefined
            ? {}
            : {
                repro: {
                  command: values["repro-command"].trim().split(/\s+/),
                },
              }),
        }
      : {}),
    budget:
      values.budget === undefined
        ? agent === "codex" || routed
          ? Infinity
          : 1
        : values.budget.trim()
          ? Number(values.budget)
          : NaN,
    ...(runBudget === undefined
      ? {}
      : { runBudget: runBudget.trim() ? Number(runBudget) : NaN }),
    permissions: values.permissions,
    repeats: Number(values.repeats),
    rates,
    coldCache: values["cold-cache"] && !values["no-cold-cache"],
    stopOnPass: values["stop-on-pass"],
    editTool: values["edit-tool"],
    prefixCache: values["prefix-cache"],
    runCommand: values["run-command"],
    ...(values["allow-unsandboxed-run-command"]
      ? { allowUnsandboxedRunCommand: true }
      : {}),
    ...(values["cache-dir"] ? { cacheDir: values["cache-dir"] } : {}),
    contextBudget:
      values["context-budget"] === "adaptive"
        ? "adaptive"
        : values["context-budget"].trim()
          ? Number(values["context-budget"])
          : NaN,
    ...(values["pack-layout"] === undefined
      ? {}
      : { packLayout: parsePackLayout(values["pack-layout"]) }),
    ...(values.recite ? { recite: true } : {}),
    ...(agent === "fake" || routed
      ? { fakeRecover: values["fake-recover"] }
      : {}),
    checkTimeoutMs:
      checkTimeoutSeconds === undefined
        ? DEFAULT_CHECK_TIMEOUT_MS
        : checkTimeoutSeconds * 1000,
  };
  if (routed) validateRoutedConfig(config);
  const tasks = await loadTasks(
    values.tasks ?? bundledTasks(agent === "fake" ? "dry-run" : "coding"),
  );
  // The key is read, and checked, before any task runs.
  const cancellation = new AbortController();
  const adapter: AgentAdapter = routed
    ? new RoutedAgentAdapter(
        agent as "team" | "single",
        options.conductorAdapters,
        cancellation.signal,
      )
    : agent === "claude"
      ? new ClaudeAgentAdapter({ client: options.claudeClient })
      : agent === "codex"
        ? new CodexAgentAdapter()
        : fakeAgent;
  let stopReason: string | undefined;
  let interrupted = false;
  const observed: AgentAdapter = {
    name: adapter.name,
    async run(task, context) {
      if (interrupted) throw new StopRunError("Codex run interrupted");
      try {
        return await adapter.run(task, context);
      } catch (error) {
        if (
          error instanceof BudgetExhaustedError ||
          error instanceof StopRunError
        )
          stopReason = error.message;
        throw error;
      }
    },
  };
  // Ctrl-C or a kill must not leave temp workspaces or check processes behind.
  const signals = ["SIGINT", "SIGTERM"] as const;
  let running: ReturnType<typeof runTasks> | undefined;
  const handlers = signals.map((signal) => {
    const handler = async () => {
      if (agent === "codex" || routed) {
        interrupted = true;
        cancellation.abort();
        killActiveAgents();
        // Let the adapter preserve refreshed credentials before removing home.
        await running?.catch(() => undefined);
      }
      cleanupActive();
      process.exit(128 + constants.signals[signal]);
    };
    process.once(signal, handler);
    return handler;
  });
  let report;
  try {
    running = runTasks(tasks, observed, {
      ...config,
      onStop: (reason) => {
        stopReason = reason;
      },
    });
    const attempts = await running;
    if (interrupted) return;
    const plannedAttempts =
      tasks.length * config.repeats * configurations.length;
    const stopped: Stopped | undefined =
      attempts.length < plannedAttempts
        ? {
            plannedAttempts,
            reason:
              stopReason ?? "The run stopped before all attempts completed.",
          }
        : undefined;
    if (stopped) {
      process.stderr.write(
        `agenthead-bench: stopped after ${attempts.length} of ${plannedAttempts} attempts: ${stopped.reason}\n`,
      );
    }
    report = buildReport(config, attempts, stopped);
  } finally {
    signals.forEach((signal, i) => process.off(signal, handlers[i]!));
  }
  await writeJsonReport(values.out, serializeReport(report));
  process.stdout.write(renderMarkdown(report));
}
