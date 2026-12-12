import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:os";
import { dirname, join, resolve } from "node:path";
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
  parsePackRoles,
  parseVerifierSandbox,
  validateRoutedConfig,
} from "./routing-config.js";
import { verifierPreflight } from "./preflight.js";
import type { AgentAdapter as NativeAdapter } from "@agenthead/conductor";
import { parsePackLayout } from "@agenthead/core";
import { parsePackSize } from "./context.js";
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
  InfraError,
  runTasks,
  StopRunError,
  type AgentAdapter,
  type RunConfig,
} from "./runner.js";
import {
  gradeRunDir,
  cleanExecCheck,
  imageExecCheck,
  isOracleAgent,
  parseShard,
  type SwebenchHelper,
  ORACLE_AGENTS,
  PythonHelper,
  reportFromRunDirs,
  runSwebench,
} from "./swebench.js";
import { renderSwebenchMarkdown } from "./swebench-report.js";
import { renderValidation, validateTasks } from "./validate.js";
import { DEFAULT_CHECK_TIMEOUT_MS, loadTasks } from "./tasks.js";

const help = `Usage: agenthead-bench run [--tasks <dir>] [options]
       agenthead-bench validate --tasks <dir> [--cache-dir <dir>] [--check-timeout <seconds>] [--out <report.json>]
       agenthead-bench compare --team <report.json> --single <report.json> [--out comparison.json]
       agenthead-bench swebench run [options]    run arms on SWE-bench Verified and grade them locally
       agenthead-bench swebench grade --out-dir <dir>
       agenthead-bench swebench report --run-dir <dir> [--run-dir <dir> ...] [--out <file>]
       agenthead-bench swebench exec-check [selection and --shard as for run] [--home <dir>]
                                           [--out-dir <dir> [--keep]]
                                         build one instance image and run python in it, no model;
                                         --keep leaves the prepared instance for the verifier preflight
       agenthead-bench swebench clean --out-dir <dir>
                                         remove the instance exec-check --keep left
       agenthead-bench verifier-preflight [--verifier-sandbox on|off] [--home <dir>] [--model <name>]
                                          [--exec-wrapper <run-in-image path> [--exec-workspace <dir>]]
                                         one small Claude call that must run a shell command with the
                                         verifier's exact settings (with --exec-wrapper, through that
                                         wrapper, with Bash limited to it); exit 1 if it cannot

  --agent fake|claude|codex|team|single
                                       fake is offline (default); claude uses the API;
                                       codex uses a local Codex CLI login;
                                       team/single route local codex or claude-code CLIs
  --routing <file>                     Fixed plan/implement/verify JSON targets (team/single)
                                       Each target sets agent, model and effort; Claude models:
                                       claude-haiku-5-5, claude-sonnet-5-5, claude-opus-5-5
  --budget-tokens <n>                  Conductor token budget (default 100000; swebench run: 2000000,
                                       the conductor's own default). The plan call may use at most
                                       half; implementation and review keep the other half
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
                                       team/single default 1800, maximum 3600 (whole conductor run;
                                       swebench run: 3600)
  --plan-timeout, --implement-timeout, --verify-timeout <seconds>
                                       Team/single: wall time of each conductor role call, also
                                       bounded by what is left of the attempt (defaults: plan 300,
                                       implement 300, verify 900; swebench run: 600, 1500, 900)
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
  --mcp-mode hybrid|prepended|tools     Codex: existing setup, prepended pack without MCP, or MCP-only context.
  --pack-layout ranked|edges|descending  Order of the AgentHead pack (default ranked, unchanged).
                                       edges alternates the strongest evidence between the
                                       start and end and puts the task last, for a paired
                                       A/B on the same tasks and pack contents; descending
                                       is an experimental control (strict rank order, task
                                       last), not a recommended mode
  --repack-after-plan                 Team/single AgentHead arm: index and re-pack with the plan;
                                       unmeasured, off by default, no extra model calls
  --repack-iterations <n>              Local passes over the same plan (default 1); requires the flag
  --pack-roles plan,implement|all      Team/single, agenthead arm: the conductor calls that get the
                                       full pack text, from plan, implement (the first implement
                                       call), fix (implement calls after a BLOCK) and verify. The
                                       others get the task, the plan, the change so far and a short
                                       pack summary (paths, recover by path). Default plan,implement;
                                       all sends the pack to every call
  --pack-size adaptive|fixed|minimal   How the AgentHead pack is sized. fixed fills --context-budget, as
                                       before. adaptive treats the budget as a ceiling and stops adding
                                       evidence when relevance drops (below 0.3 of the top score, below
                                       a minimum score, or at the first large score gap), so a pack can
                                       be small or none. minimal sends only the files graph localization
                                       names (the best lexical matches without a graph), up to 1500
                                       tokens. The chosen size and why are in each attempt's pack record.
                                       Default adaptive for --agent team or single, fixed otherwise
  --reuse-session on|off               Team/single: resume the implementer's Claude Code session for fix
                                       rounds and send only the feedback and what changed. The planner,
                                       the verifier and any fallback implementer always start fresh;
                                       Codex is not resumed. Default on
  --prompt-order stable|legacy         Team/single: stable puts what repeats first (the task and pack, the
                                       plan) and what changes last (diff, feedback, report), so provider
                                       prompt caching can reuse the prefix; legacy leads with each call's
                                       instruction, as before. Default stable
  --verifier-sandbox on|off            Team/single: off runs the Claude verifier without Claude Code's
                                       sandbox, for an ephemeral CI runner where the sandbox cannot
                                       start (permission deny rules still apply). Default on, or off
                                       when AGENTHEAD_BENCH_CI=1 is set; the flag wins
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

swebench run takes the same agent, routing, pricing, budget and pack options, plus:
  --instances <id,id,...> | --sample <n> [--seed <n>] [--repo <owner/name,...>]
                                       Which Verified instances (default: --sample 10 --seed 0);
                                       a sample is seeded and stratified by repo
  --arms baseline,agenthead            Arms to run (default both; baseline sends no pack)
  --shard <i/n>                        Run only the selected instances at positions i, i+n, ... (from
                                       one), to split one seeded sample over n jobs; give every shard
                                       the same selection, --label and its own --out-dir, then merge
                                       with swebench report
  --localize graph                     Rank the pack with graph localization (indexes each checkout)
  --require-repro                      Team, experimental and not model-tested: the verifier's repro
                                       runs in the instance's Docker image
  --require-visible-check              Team/single: require the conductor to run the visible suite in the instance image before SHIP
  --image-exec                         Experimental, not model-tested, off by default: tell the agents
                                       how to run code in the instance's image (through a wrapper
                                       script, with their changes applied). Claude Code's sandbox
                                       cannot reach Docker, so a Claude team needs --verifier-sandbox
                                       off, which also lets the implementer run Bash
  --keep-grading-logs                  Keep the harness's run directories (they name tests)
  --label <name>                       Names the run in the report (default agent-model)
  --out-dir <dir>                      Run directory (default swebench-run); rerun to resume
  --no-grade                           Collect patches only; grade later with swebench grade
  --build-workers, --grade-workers <n>  Image builds and graded instances in parallel (default 2 / 4)
  --grade-timeout <seconds>            Per-instance test run (default 1800)
  --home <dir>                         Dataset, mirror and image-log cache (~/.cache/agenthead-bench/swebench)
  Validation agents, no model and no cost: --agent gold (reference patches), empty, touch.
Needs Docker and uv; see docs/benchmarks.md#swe-bench-verified.

Each task/repeat runs baseline and agenthead (core buildPack). The fake gets raw
context in baseline; Claude and Codex start from the prompt alone and explore.
The side-by-side Markdown table is written to stdout.
Routed Claude calls use fresh non-persistent sessions without user/project settings
or inherited MCP servers. Override its binary with AGENTHEAD_BENCH_CLAUDE_BIN;
AGENTHEAD_BENCH_CODEX_BIN and AGENTHEAD_BENCH_MCP_BIN also apply.
`;

export interface CliOptions {
  /** Replaces the Python helper, so tests need no Docker, uv or network. */
  swebenchHelper?: SwebenchHelper;
  /** Replaces the Anthropic client, so tests never reach the network. */
  claudeClient?: MessagesClient;
  /** Inject fake conductor adapters for offline tests. */
  conductorAdapters?: readonly NativeAdapter[];
}

/** Repeated flags and comma-separated values both work. */
const list = (values: readonly string[]) =>
  values.flatMap((value) => value.split(",")).filter(Boolean);

function onOff(flag: string, value: string): boolean {
  if (value !== "on" && value !== "off")
    throw new Error(`${flag} must be on or off`);
  return value === "on";
}

function parsePromptOrder(value: string): "stable" | "legacy" {
  if (value !== "stable" && value !== "legacy")
    throw new Error("--prompt-order must be stable or legacy");
  return value;
}

function parseLocalize(value: string): "graph" {
  if (value !== "graph") throw new Error("--localize must be graph");
  return value;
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
  "--sample",
  "--seed",
  "--build-workers",
  "--grade-workers",
  "--grade-timeout",
  "--budget",
  "--budget-usd",
  "--repeats",
  "--check-timeout",
  "--context-budget",
  "--max-attempts",
  "--attempt-timeout",
  "--budget-tokens",
  "--max-rounds",
  "--plan-timeout",
  "--implement-timeout",
  "--verify-timeout",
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

/**
 * The verifier sandbox setting: the flag, else AGENTHEAD_BENCH_CI=1 (a disposable
 * CI runner) means off, else on. Only an explicit off turns it off anywhere else.
 */
function verifierSandboxSetting(
  flag: string | undefined,
  env: NodeJS.ProcessEnv = process.env,
): "on" | "off" {
  if (flag !== undefined) return parseVerifierSandbox(flag);
  return env.AGENTHEAD_BENCH_CI === "1" ? "off" : "on";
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
      "plan-timeout": { type: "string" },
      "implement-timeout": { type: "string" },
      "verify-timeout": { type: "string" },
      shard: { type: "string" },
      pricing: { type: "string" },
      budget: { type: "string" },
      "budget-usd": { type: "string" },
      permissions: { type: "string", default: "workspace-write" },
      "check-timeout": { type: "string" },
      "context-budget": { type: "string", default: "adaptive" },
      "mcp-mode": { type: "string" },
      "pack-layout": { type: "string" },
      "pack-roles": { type: "string" },
      "pack-size": { type: "string" },
      "repack-after-plan": { type: "boolean" },
      "repack-iterations": { type: "string" },
      "reuse-session": { type: "string" },
      "prompt-order": { type: "string" },
      "verifier-sandbox": { type: "string" },
      "exec-wrapper": { type: "string" },
      "exec-workspace": { type: "string" },
      keep: { type: "boolean", default: false },
      recite: { type: "boolean", default: false },
      "fake-recover": { type: "boolean", default: false },
      "cold-cache": { type: "boolean", default: true },
      "no-cold-cache": { type: "boolean", default: false },
      "stop-on-pass": { type: "boolean", default: false },
      "edit-tool": { type: "boolean", default: false },
      "prefix-cache": { type: "boolean", default: false },
      out: { type: "string", default: "report.json" },
      instances: { type: "string", multiple: true },
      sample: { type: "string" },
      seed: { type: "string" },
      repo: { type: "string", multiple: true },
      arms: { type: "string" },
      localize: { type: "string" },
      "require-repro": { type: "boolean", default: false },
      "require-visible-check": { type: "boolean", default: false },
      "image-exec": { type: "boolean", default: false },
      "keep-grading-logs": { type: "boolean", default: false },
      label: { type: "string" },
      "out-dir": { type: "string", default: "swebench-run" },
      "no-grade": { type: "boolean", default: false },
      "build-workers": { type: "string" },
      "grade-workers": { type: "string" },
      "grade-timeout": { type: "string" },
      "run-dir": { type: "string", multiple: true },
      home: { type: "string" },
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
  if (positionals.length === 1 && positionals[0] === "verifier-preflight") {
    const sandbox = verifierSandboxSetting(values["verifier-sandbox"]);
    const wrapper = values["exec-wrapper"];
    // `exec-check --keep` records the checkout beside the wrapper.
    const workspace = wrapper
      ? (
          values["exec-workspace"] ??
          (await readFile(join(dirname(wrapper), "fixture"), "utf8").catch(
            () => "",
          ))
        ).trim()
      : "";
    if (wrapper && !workspace)
      throw new Error(
        "--exec-wrapper needs the kept instance's checkout: run swebench exec-check --keep --out-dir first, or pass --exec-workspace",
      );
    const outcome = await verifierPreflight({
      sandbox,
      ...(workspace ? { execWorkspace: workspace } : {}),
      ...(values["exec-wrapper"]
        ? { execWrapper: values["exec-wrapper"] }
        : {}),
      ...(values.home ? { denyPaths: [resolve(values.home)] } : {}),
      ...(values.model ? { model: values.model } : {}),
    });
    process.stdout.write(`${outcome.message}\n`);
    if (!outcome.ok) process.exitCode = 1;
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
  const swebench = positionals[0] === "swebench";
  const helper = () =>
    options.swebenchHelper ??
    new PythonHelper({ ...(values.home ? { home: values.home } : {}) });
  const count = (flag: string, value: string | undefined) => {
    if (value === undefined) return undefined;
    const n = Number(value);
    if (!Number.isSafeInteger(n) || n < 0)
      throw new Error(`${flag} must be a non-negative integer`);
    return n;
  };
  if (swebench && positionals.length === 2 && positionals[1] === "grade") {
    const report = await gradeRunDir({
      outDir: values["out-dir"],
      helper: helper(),
      gradeWorkers: count("--grade-workers", values["grade-workers"]),
      gradeTimeoutSeconds: count("--grade-timeout", values["grade-timeout"]),
      buildWorkers: count("--build-workers", values["build-workers"]),
      keepGradingLogs: values["keep-grading-logs"],
      log: (line) => process.stderr.write(`swebench: ${line}\n`),
    });
    process.stdout.write(renderSwebenchMarkdown(report));
    return;
  }
  if (swebench && positionals.length === 2 && positionals[1] === "clean") {
    if (
      !args.some((arg) => arg === "--out-dir" || arg.startsWith("--out-dir="))
    )
      throw new Error("swebench clean requires --out-dir <dir>");
    process.stdout.write(
      `${await cleanExecCheck({ helper: helper(), outDir: values["out-dir"] })}\n`,
    );
    return;
  }
  if (swebench && positionals.length === 2 && positionals[1] === "exec-check") {
    const seed = count("--seed", values.seed);
    const sample =
      count("--sample", values.sample) ?? (values.instances ? undefined : 10);
    process.stdout.write(
      `${await imageExecCheck({
        helper: helper(),
        select: {
          ...(values.instances
            ? { ids: list(values.instances) }
            : { sample, seed: seed ?? 0 }),
          ...(values.repo ? { repos: list(values.repo) } : {}),
        },
        ...(values.shard === undefined
          ? {}
          : { shard: parseShard(values.shard) }),
        ...(args.some(
          (arg) => arg === "--out-dir" || arg.startsWith("--out-dir="),
        )
          ? { outDir: values["out-dir"] }
          : {}),
        ...(values.keep ? { keep: true } : {}),
        log: (line) => process.stderr.write(`swebench: ${line}\n`),
      })}\n`,
    );
    return;
  }
  if (swebench && positionals.length === 2 && positionals[1] === "report") {
    if (!values["run-dir"]?.length)
      throw new Error("swebench report requires --run-dir <dir>");
    const report = await reportFromRunDirs(values["run-dir"]);
    if (args.some((arg) => arg === "--out" || arg.startsWith("--out=")))
      await writeJsonReport(values.out, JSON.stringify(report, null, 2) + "\n");
    process.stdout.write(renderSwebenchMarkdown(report));
    return;
  }
  if (
    swebench
      ? positionals.length !== 2 || positionals[1] !== "run"
      : positionals.length !== 1 || positionals[0] !== "run"
  ) {
    throw new Error(
      "Expected 'run' or 'swebench run|grade|report'. See --help for options.",
    );
  }
  const { agent } = values;
  if (!swebench) {
    for (const flag of [
      "instances",
      "sample",
      "seed",
      "repo",
      "arms",
      "shard",
      "localize",
      "require-repro",
      "image-exec",
      "keep-grading-logs",
      "label",
      "no-grade",
      "build-workers",
      "grade-workers",
      "grade-timeout",
      "home",
    ] as const)
      if (values[flag] !== undefined && values[flag] !== false)
        throw new Error(`--${flag} applies only to the swebench command`);
  }
  if (isOracleAgent(agent) && !swebench)
    throw new Error(`--agent ${agent} applies only to the swebench command`);
  if (values["run-command"] && agent !== "claude")
    throw new Error("--run-command applies only to --agent claude");
  if (values["allow-unsandboxed-run-command"] && !values["run-command"])
    throw new Error("--allow-unsandboxed-run-command requires --run-command");
  if (
    agent !== "fake" &&
    agent !== "claude" &&
    agent !== "codex" &&
    !isRoutedAgent(agent) &&
    !isOracleAgent(agent)
  ) {
    throw new Error(
      `Unknown agent '${agent}'. Available agents: fake, claude, codex, team, single${swebench ? `, ${ORACLE_AGENTS.join(", ")}` : ""}.`,
    );
  }
  if (swebench && !isRoutedAgent(agent) && !isOracleAgent(agent))
    throw new Error(
      `swebench supports --agent team or single, and the validation agents ${ORACLE_AGENTS.join(", ")}: the other agents get a task check that does not exist here, as the official harness grades after the run`,
    );
  if (values["require-visible-check"] && !isRoutedAgent(agent))
    throw new Error(
      "--require-visible-check needs --agent team or single: only the conductor runs required checks",
    );
  if (values["require-repro"] && agent !== "team")
    throw new Error(
      "--require-repro needs --agent team: single verifies itself",
    );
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
      values["plan-timeout"] !== undefined ||
      values["implement-timeout"] !== undefined ||
      values["verify-timeout"] !== undefined ||
      values["repro-command"] !== undefined ||
      values["pack-roles"] !== undefined ||
      values["repack-after-plan"] !== undefined ||
      values["repack-iterations"] !== undefined ||
      values["reuse-session"] !== undefined ||
      values["prompt-order"] !== undefined ||
      values["verifier-sandbox"] !== undefined)
  )
    throw new Error(
      "--routing, --budget-tokens, --max-rounds, --plan-timeout, --implement-timeout, --verify-timeout, --repro-command, --pack-roles, --repack-after-plan, --repack-iterations, --reuse-session, --prompt-order and --verifier-sandbox require --agent team or single",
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
        : isOracleAgent(agent)
          ? "oracle"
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
  } else if (isOracleAgent(agent)) {
    // Oracle agents call no model, so nothing is billed.
    rates = { input: 0, output: 0, cached: 0 };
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

  if (
    values["repack-iterations"] !== undefined &&
    (!/^[1-9]\d*$/.test(values["repack-iterations"]) ||
      !Number.isSafeInteger(Number(values["repack-iterations"])) ||
      !values["repack-after-plan"])
  )
    throw new Error(
      "--repack-iterations must be positive and requires --repack-after-plan",
    );
  const roleTimeoutsMs: Partial<
    Record<"plan" | "implement" | "verify", number>
  > = {};
  for (const role of ["plan", "implement", "verify"] as const) {
    const seconds = values[`${role}-timeout`];
    if (seconds === undefined) continue;
    const ms = seconds.trim() ? Math.round(Number(seconds) * 1000) : NaN;
    if (!Number.isSafeInteger(ms) || ms < 1 || ms >= 2 ** 31)
      throw new Error(`--${role}-timeout must be a positive number of seconds`);
    roleTimeoutsMs[role] = ms;
  }
  const runBudget = values["budget-usd"];
  const verifierSandbox = verifierSandboxSetting(values["verifier-sandbox"]);
  const mcpMode = values["mcp-mode"];
  if (
    mcpMode !== undefined &&
    (agent !== "codex" || !["hybrid", "prepended", "tools"].includes(mcpMode))
  )
    throw new Error(
      "--mcp-mode requires --agent codex and hybrid, prepended or tools",
    );
  const config: RunConfig = {
    ...(mcpMode === undefined
      ? {}
      : { mcpMode: mcpMode as RunConfig["mcpMode"] }),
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
          ...(values["repack-after-plan"]
            ? {
                repackAfterPlan: true,
                repackIterations: Number(values["repack-iterations"] ?? 1),
              }
            : {}),
          ...(values["budget-tokens"] === undefined
            ? {}
            : { budgetTokens: Number(values["budget-tokens"]) }),
          ...(values["max-rounds"] === undefined
            ? {}
            : { maxRounds: Number(values["max-rounds"]) }),
          ...(Object.keys(roleTimeoutsMs).length ? { roleTimeoutsMs } : {}),
          ...(values["pack-roles"] === undefined
            ? {}
            : { packRoles: parsePackRoles(values["pack-roles"]) }),
          // Always explicit for a routed run, so a saved report says what ran
          // and a report without them is known to predate the switches.
          reuseSession:
            values["reuse-session"] === undefined
              ? true
              : onOff("--reuse-session", values["reuse-session"]),
          promptOrder:
            values["prompt-order"] === undefined
              ? ("stable" as const)
              : parsePromptOrder(values["prompt-order"]),
          packSize:
            values["pack-size"] === undefined
              ? ("adaptive" as const)
              : parsePackSize(values["pack-size"]),
          ...(verifierSandbox === "off" ||
          values["verifier-sandbox"] !== undefined
            ? { verifierSandbox }
            : {}),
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
    ...(values["pack-size"] === undefined
      ? {}
      : { packSize: parsePackSize(values["pack-size"]) }),
    ...(values["pack-layout"] === undefined
      ? {}
      : { packLayout: parsePackLayout(values["pack-layout"]) }),
    ...(values.localize === undefined
      ? {}
      : { localize: parseLocalize(values.localize) }),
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
  const tasks = swebench
    ? []
    : await loadTasks(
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
  let infraFailure = false;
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
        if (error instanceof InfraError) infraFailure = true;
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
    if (swebench) {
      const arms = (values.arms ?? "baseline,agenthead")
        .split(",")
        .map((arm) => arm.trim());
      if (arms.some((arm) => arm !== "baseline" && arm !== "agenthead"))
        throw new Error("--arms must list baseline and/or agenthead");
      const seed = count("--seed", values.seed);
      const sample =
        count("--sample", values.sample) ?? (values.instances ? undefined : 10);
      const label =
        values.label ?? `${agent}-${model}`.replace(/[^A-Za-z0-9._+-]/g, "-");
      const reproTemplate = values["repro-command"]?.trim().split(/\s+/);
      running = runSwebench({
        outDir: values["out-dir"],
        helper: helper(),
        adapter: observed,
        config: {
          ...config,
          onStop: (reason) => {
            stopReason = reason;
          },
        },
        arms: arms as ("baseline" | "agenthead")[],
        label,
        select: {
          ...(values.instances
            ? { ids: list(values.instances) }
            : { sample, seed: seed ?? 0 }),
          ...(values.repo ? { repos: list(values.repo) } : {}),
        },
        ...(values.shard === undefined
          ? {}
          : { shard: parseShard(values.shard) }),
        localize: values.localize !== undefined,
        requireRepro: values["require-repro"] || reproTemplate !== undefined,
        ...(reproTemplate ? { reproCommand: reproTemplate } : {}),
        imageExec: values["image-exec"],
        requireVisibleCheck: values["require-visible-check"],
        keepGradingLogs: values["keep-grading-logs"],
        grade: !values["no-grade"],
        buildWorkers: count("--build-workers", values["build-workers"]),
        gradeWorkers: count("--grade-workers", values["grade-workers"]),
        gradeTimeoutSeconds: count("--grade-timeout", values["grade-timeout"]),
        log: (line) => process.stderr.write(`swebench: ${line}\n`),
      }).then((result) => {
        if (stopReason)
          process.stderr.write(
            `agenthead-bench: stopped early: ${stopReason}\n`,
          );
        if (result) process.stdout.write(renderSwebenchMarkdown(result));
        // An infrastructure stop is a failed run, whatever finished before it.
        if (infraFailure) process.exitCode = 1;
        return [];
      });
      await running;
      return;
    }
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
  if (infraFailure) process.exitCode = 1;
}
