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
import { fakeAgent } from "./fake.js";
import { killActiveAgents } from "./processes.js";
import { examplePricing, parsePricingTable, type Rates } from "./pricing.js";
import {
  buildReport,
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
import { DEFAULT_CHECK_TIMEOUT_MS, loadTasks } from "./tasks.js";

const help = `Usage: cortex-bench run [--tasks <dir>] [options]

  --agent fake|claude|codex            The local dry-run agent (default), or Claude
                                       through the Messages API (needs ANTHROPIC_API_KEY);
                                       codex uses a local Codex CLI login
  --tasks <dir>                        Task set (default: the bundled dry-run tasks for
                                       fake, the bundled coding tasks for claude/codex)
  --repeats <count>                    Attempts per task (default 1)
  --model <name>                       Model (default fake, or claude-sonnet-5-5 for claude)
  --effort <name>                      Codex reasoning effort (required with --agent codex)
  --pricing <file>                     JSON rates in USD per million tokens (required for
                                       codex estimates; Claude prices are built in)
  --max-attempts <count>               Codex total attempt cap (default and hard maximum 100)
  --attempt-timeout <seconds>          Codex wall-time per attempt (default 300, maximum 600)
  --budget <usd>                       Per-attempt USD limit (default 1; Codex: unlimited,
                                       or an explicit estimate acceptance threshold)
  --budget-usd <usd>                   Run cap (required for claude; Codex: estimated,
                                       checked between attempts, may overshoot)
  --permissions read-only|workspace-write   Agent access (default workspace-write)
  --check-timeout <seconds>            Kill a check after this long (default 60; task.json
                                       can set its own checkTimeout)
  --context-budget <tokens|adaptive>   Cortex evidence token budget. The default,
                                       adaptive, lets core size the pack (1,000 to
                                       4,000 tokens) and send none when it would not
                                       pay; a number packs to that budget, every time
  --fake-recover                       Let the fake recover files its task names
                                       when Cortex shows a view or omits them
  --cold-cache                         Isolate task caches per attempt (default)
  --no-cold-cache                      Allow task cache reuse across attempts
  --stop-on-pass                       End on a passing check (Codex: at turn boundaries)
  --edit-tool                          Offer edit_file (old_string/new_string)
  --prefix-cache                       Cache system prompt and tools explicitly
  --out <file>                         JSON report path (default report.json)

Each task/repeat runs baseline and cortex (core buildPack). The fake gets raw
context in baseline; Claude and Codex start from the prompt alone and explore.
The side-by-side Markdown table is written to stdout.
`;

export interface CliOptions {
  /** Replaces the Anthropic client, so tests never reach the network. */
  claudeClient?: MessagesClient;
}

const bundledTasks = (set: string) =>
  fileURLToPath(new URL(`../tasks/${set}/`, import.meta.url));

async function writeJsonReport(path: string, json: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".cortex-bench-"));
  try {
    const file = join(staging, "report.json");
    await writeFile(file, json);
    await rename(file, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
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
  if (positionals.length !== 1 || positionals[0] !== "run") {
    throw new Error("Expected 'run'. See --help for options.");
  }
  const { agent } = values;
  if (agent !== "fake" && agent !== "claude" && agent !== "codex") {
    throw new Error(
      `Unknown agent '${agent}'. Available agents: fake, claude, codex.`,
    );
  }
  if (
    values.permissions !== "read-only" &&
    values.permissions !== "workspace-write"
  ) {
    throw new Error("--permissions must be read-only or workspace-write");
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
    values.effort !== undefined ||
    values["max-attempts"] !== undefined ||
    values["attempt-timeout"] !== undefined
  ) {
    throw new Error(
      "--effort, --max-attempts and --attempt-timeout apply only to --agent codex",
    );
  }
  const model =
    values.model ?? (agent === "claude" ? DEFAULT_CLAUDE_MODEL : "fake");
  let rates: Rates | undefined;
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
    const pricing =
      values.pricing === undefined
        ? examplePricing
        : parsePricingTable(JSON.parse(await readFile(values.pricing, "utf8")));
    rates = pricing[model];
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
    ...(agent === "codex"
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
    budget:
      values.budget === undefined
        ? agent === "codex"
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
    contextBudget:
      values["context-budget"] === "adaptive"
        ? "adaptive"
        : values["context-budget"].trim()
          ? Number(values["context-budget"])
          : NaN,
    ...(agent === "fake" ? { fakeRecover: values["fake-recover"] } : {}),
    checkTimeoutMs:
      checkTimeoutSeconds === undefined
        ? DEFAULT_CHECK_TIMEOUT_MS
        : checkTimeoutSeconds * 1000,
  };
  const tasks = await loadTasks(
    values.tasks ?? bundledTasks(agent === "fake" ? "dry-run" : "coding"),
  );
  // The key is read, and checked, before any task runs.
  const adapter: AgentAdapter =
    agent === "claude"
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
      if (agent === "codex") {
        interrupted = true;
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
    running = runTasks(tasks, observed, config);
    const attempts = await running;
    if (interrupted) return;
    const plannedAttempts =
      tasks.length * config.repeats * configurations.length;
    const stopped: Stopped | undefined =
      attempts.length < plannedAttempts
        ? {
            plannedAttempts,
            reason: stopReason ?? "The run budget was spent.",
          }
        : undefined;
    if (stopped) {
      process.stderr.write(
        `cortex-bench: stopped after ${attempts.length} of ${plannedAttempts} attempts: ${stopped.reason}\n`,
      );
    }
    report = buildReport(config, attempts, stopped);
  } finally {
    signals.forEach((signal, i) => process.off(signal, handlers[i]!));
  }
  await writeJsonReport(values.out, serializeReport(report));
  process.stdout.write(renderMarkdown(report));
}
