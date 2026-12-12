import { createHash } from "node:crypto";
import { once } from "node:events";
import { rmSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { packRecall, type PackRecall, type RecallGold } from "./recall.js";
import {
  EvidenceStore,
  readToolCalls,
  type ToolCall,
  classifyTask,
  parsePackLayout,
  type TaskClass,
  type ContextPack,
  type PackLayout,
  type PackLocalize,
  type RecoveryHandle,
} from "@agenthead/core";
import {
  CODEX_DEFAULT_TIMEOUT_MS,
  CODEX_MAX_ATTEMPTS,
  validateCodexConfig,
} from "./codex-config.js";
import {
  activeAgents,
  killActiveAgents,
  killProcessGroup,
} from "./processes.js";
import {
  detectCommandSandbox,
  runWorkspaceCommand,
  type CommandResult,
  type CommandSandbox,
} from "./command.js";
import {
  cleanupRepoCaches,
  copyTaskWorkspace,
  materializeRepo,
  repoIdentity,
  RepoCache,
} from "./repo.js";
import {
  PACK_SIZES,
  packRecord,
  prepareContext,
  type PackRecord,
  type PackSize,
} from "./context.js";
import {
  calculateCost,
  calculateCostEstimate,
  type CompleteUsage,
  type Rates,
  type Usage,
  type PricingTable,
} from "./pricing.js";
import type { RoutedTelemetry } from "./routed.js";
import type { ReproOptions } from "@agenthead/conductor";
import { pythonToolchain } from "./python-toolchain.js";
import {
  isRoutedAgent,
  ROUTED_DEFAULT_TIMEOUT_MS,
  validateRoutedConfig,
  type BenchRouting,
  type PackRole,
} from "./routing-config.js";
import {
  checkEnvironment,
  checkWorkspaceReport,
  type CheckReport,
  digestTree,
  killActiveChecks,
  taskRoots,
  taskPrivatePaths,
  type CheckOutcome,
  type Task,
} from "./tasks.js";

export interface RunConfig {
  /** Called when the run ends early, including runner-owned budget stops. */
  readonly onStop?: (reason: string) => void;
  readonly agent: string;
  readonly model: string;
  /** Codex reasoning effort, fixed across configurations. */
  readonly effort?: string;
  /** Fixed conductor role assignments and per-model USD rates. */
  readonly routing?: BenchRouting;
  readonly pricing?: Readonly<PricingTable>;
  readonly budgetTokens?: number;
  readonly maxRounds?: number;
  /** Unmeasured local retrieval after the plan; default off. */
  readonly repackAfterPlan?: boolean;
  readonly repackIterations?: number;
  /**
   * Routed runs: wall time of each conductor role call, in ms. A role left out
   * keeps the conductor's own limit (plan and implement 300 s, verify 900 s).
   * Each call is also bounded by what is left of the attempt timeout.
   */
  readonly roleTimeoutsMs?: Partial<
    Record<"plan" | "implement" | "verify", number>
  >;
  /** Team runs only: require a repro test that fails on base and passes after. */
  readonly repro?: ReproOptions;
  /** Trusted commands run by the conductor before SHIP. */
  readonly requiredChecks?: readonly (readonly string[])[];
  /** Attempt wall time: Codex defaults to 300s (max 600s), routed to 1800s (max 3600s). */
  readonly attemptTimeoutMs?: number;
  /** Codex total attempt cap, including both configurations; at most 100. */
  readonly maxAttempts?: number;
  /** USD cap for API adapters; estimated acceptance threshold for Codex (Infinity = unlimited). */
  readonly budget: number;
  /**
   * Hard USD cap for the whole run. No attempt starts once it is spent, and
   * API adapters stop before a model call that could exceed what is left.
   * Codex uses reported estimates between attempts and can overshoot within one.
   */
  readonly runBudget?: number;
  readonly permissions: "read-only" | "workspace-write";
  readonly repeats: number;
  readonly rates: Readonly<Rates>;
  /** Default time a check may run before it is killed; a task can override it. */
  readonly checkTimeoutMs: number;
  /**
   * Token budget for AgentHead evidence text, excluding prompt and metadata, or
   * "adaptive" for core's adaptive budget and its decision to send no pack.
   */
  readonly contextBudget: number | "adaptive";
  /** Codex context ablation; hybrid preserves the existing pack plus MCP setup. */
  readonly mcpMode?: "hybrid" | "prepended" | "tools";
  /**
   * Pack layout for the AgentHead arm: "ranked" (default), "edges" or the "descending" control. Only
   * the order changes, so a paired A/B uses the same pack contents.
   */
  readonly packLayout?: PackLayout;
  /**
   * Rank the AgentHead pack with graph localization as well (off by default).
   * Reads the code graph the task's fixture already carries; without one the
   * pack ranks as before.
   */
  readonly localize?: PackLocalize;
  /**
   * How the AgentHead pack is sized: "fixed" fills the budget, "adaptive" stops
   * when relevance drops (the budget is then a ceiling), "minimal" sends only
   * localized files up to a small cap. Default "adaptive" for routed runs and
   * "fixed" for the others.
   */
  readonly packSize?: PackSize;
  /**
   * Routed runs: resume the implementer's Claude Code session for fix rounds,
   * sending only the feedback. Default true; false starts every call fresh.
   */
  readonly reuseSession?: boolean;
  /**
   * Routed runs: "stable" orders each prompt with what repeats first and what
   * changes last, for provider prompt caching (default); "legacy" leads with
   * the instruction, as before.
   */
  readonly promptOrder?: "stable" | "legacy";
  /**
   * Routed runs: keep the first resumed call's result event here (a JSON file,
   * the reply text left out), so a paid run shows the CLI's real usage,
   * modelUsage and cost fields for the model it used. Written once, never over
   * an existing file.
   */
  readonly resumeEventPath?: string;
  /** Ask the agent to list the evidence items (paths or ids as labelled) it will use, after the task. */
  readonly recite?: boolean;
  /**
   * Routed runs, AgentHead arm: the conductor calls that get the full pack text.
   * The others get the task, the plan, the change so far and a short pack summary
   * (paths and how to recover them). Default plan and implement (the first
   * implement call); "plan,implement,fix,verify" sends the pack to every call.
   */
  readonly packRoles?: readonly PackRole[];
  /**
   * Routed runs: "off" runs the Claude verifier without Claude Code's sandbox,
   * for a disposable CI runner where the sandbox cannot start. Deny rules still
   * apply. Default "on" (the sandbox, failing closed).
   */
  readonly verifierSandbox?: "on" | "off";
  /**
   * Routed Claude runs: also let the implementer run Bash, unsandboxed. For
   * `swebench run --image-exec`, where agents run tests through a Docker helper
   * Claude Code's sandbox cannot reach. Needs verifierSandbox "off".
   */
  readonly implementerBash?: boolean;
  /**
   * Routed Claude runs with the sandbox off: the only Bash commands approved, as
   * Claude Code prefix patterns (for example `/path/run-in-image *`), for the
   * verifier and, with implementerBash, the implementer. Other commands are
   * refused apart from Claude Code's built-in read-only ones; network tools are
   * also denied by name. Absent: the verifier's Bash is not limited.
   */
  readonly bashAllow?: readonly string[];
  /**
   * Benchmarks with hidden answers (SWE-bench): paths an agent must never read and
   * a token that exists only in the answers. Routed Claude calls get permission
   * deny rules for the paths, and every call's output is scanned for the token and
   * the paths; a hit is recorded as `conductor.contamination`.
   */
  readonly leakGuard?: {
    readonly canary: string;
    readonly paths: readonly string[];
  };
  /** Parent of the attempts' temporary workspaces (default: the system temp directory). */
  readonly workspaceRoot?: string;
  /** Which configurations to run (default both). */
  readonly configurations?: readonly Configuration[];
  /**
   * Called once per attempt after the agent has finished and before its
   * workspace is deleted, including when the agent failed. A throw fails the run.
   * Used to collect what the agent left behind; the workspace is not a copy.
   */
  readonly onWorkspace?: (attempt: {
    taskId: string;
    configuration: Configuration;
    repeat: number;
    workspace: string;
  }) => Promise<void>;
  /** Let the fake agent recover the views and omissions of files its task names. */
  readonly fakeRecover?: boolean;
  /** Isolate task-content caches between attempts (default true). */
  readonly coldCache?: boolean;
  /** End on a passing check (Claude tool call or Codex turn boundary). */
  readonly stopOnPass?: boolean;
  /** Offer edit_file alongside write_file in the Claude loop. */
  readonly editTool?: boolean;
  /** Cache the Claude system prompt and tools at explicit breakpoints. */
  readonly prefixCache?: boolean;
  /** Offer argv-only command execution in the Claude loop. */
  readonly runCommand?: boolean;
  /** Explicitly accept host command execution when repo-task sandboxing is unavailable. */
  readonly allowUnsandboxedRunCommand?: boolean;
  /** Parent directory for run-private repository mirrors and worktrees. */
  readonly cacheDir?: string;
}

/** Defaults shared by library runs and serialized reports. */
export function withRunDefaults(config: RunConfig): RunConfig {
  return {
    ...config,
    ...(config.agent === "codex" || isRoutedAgent(config.agent)
      ? {
          attemptTimeoutMs:
            config.attemptTimeoutMs ??
            (isRoutedAgent(config.agent)
              ? ROUTED_DEFAULT_TIMEOUT_MS
              : CODEX_DEFAULT_TIMEOUT_MS),
          maxAttempts: config.maxAttempts ?? CODEX_MAX_ATTEMPTS,
          ...(isRoutedAgent(config.agent)
            ? {
                budgetTokens: config.budgetTokens ?? 100_000,
                maxRounds: config.maxRounds ?? 2,
              }
            : {}),
        }
      : {}),
    coldCache: config.coldCache ?? true,
    stopOnPass: config.stopOnPass ?? false,
    editTool: config.editTool ?? false,
    prefixCache: config.prefixCache ?? false,
    runCommand: config.runCommand ?? false,
  };
}

export const configurations = ["baseline", "agenthead"] as const;
export type Configuration = (typeof configurations)[number];

export interface RequestUsage extends CompleteUsage {
  /** Logical model turn, starting at 1; retries share a turn. */
  turn: number;
  /** False when the request failed without usage; token fields are then zero. */
  usageReported: boolean;
}

export type AgentUsage = Usage & { conductor?: RoutedTelemetry };

export type AttemptResult = CompleteUsage & {
  check?: CheckReport;
  /** Total time spent in scoring checks, including tool-requested checks. */
  checkWallTimeMs?: number;
  conductor?: RoutedTelemetry;
  /** Paired retrieval recall against grading-only labels, at the same ceiling. */
  planRecall?: { oneShot: PackRecall; twoStage: PackRecall };
  cost: number;
  wallTimeMs: number;
  passed: boolean;
  /** Number of logical model turns requested, including a failed final turn. */
  turns: number;
  /** One entry per API request, retries included, in request order. */
  requests: RequestUsage[];
};

/** Why an attempt failed, when the cause is not simply a failing check. */
export type FailureReason = "timeout" | "agent_error" | "budget" | "infra";

export interface Attempt extends AttemptResult {
  /** Prompt classification retained for learning routing policies. */
  taskClass?: TaskClass;
  /** Task/check/fixture content hash for comparing routed runs. */
  taskFingerprint?: string;
  configuration: Configuration;
  /** Core recoveries plus read_file calls for omitted files, including failed reads. */
  recoveries: number;
  /** Observed local MCP calls, excluding prepended packs and parent handoffs. */
  toolCalls?: ToolCall[];
  /** Evidence text tokens sent in the initial pack (0 for baseline/noop). */
  packTokens?: number;
  /** What the AgentHead arm was shown and why; absent for baseline. Paths only, never file text. */
  pack?: PackRecord;
  /**
   * Some usage was estimated from visible text, not reported, so the cost
   * understates what was spent: a lower bound.
   */
  costEstimated?: true;
  /** A call timed out: work after its last reported usage is not in the cost. */
  costLowerBound?: true;
  /** Invocations handed to Claude run_command, including invalid/failed commands. */
  commandCalls?: number;
  /** Actual command executor selected for this attempt, present with runCommand. */
  commandSandbox?: CommandSandbox["kind"] | "none";
  /** AgentHead decided to send no pack, so the attempt got baseline's input. */
  noop: boolean;
  reason?: FailureReason;
  /** Adapter failure or budget stop details, alongside the machine-readable reason. */
  error?: string;
  taskId: string;
  group: string;
  repeat: number;
}

export interface AttemptContext {
  readonly workspace: string;
  /** Preflighted toolchain overrides, shared with routed roles. */
  readonly agentEnv?: Readonly<NodeJS.ProcessEnv>;
  /** Caller-owned conductor evidence, outside the agent workspace. */
  readonly store?: EvidenceStore;
  readonly repeat: number;
  readonly config: RunConfig;
  readonly configuration: Configuration;
  /** Complete initial input: task prompt and raw or packed fixture evidence. */
  readonly input: string;
  /**
   * Present for AgentHead; view and omitted items expose recoverable handles.
   * When it is a noop, AgentHead sends nothing extra and input is baseline's.
   */
  readonly pack?: ContextPack;
  readonly repack?: Awaited<ReturnType<typeof prepareContext>>["repack"];
  /** USD left under the run's cap when this attempt started; Infinity without one. */
  readonly remainingRunBudget: number;
  /** Read archived context through core and log the recovery for this attempt. */
  recover(handle: RecoveryHandle): Buffer;
  /** Count a workspace read of a normalized path the sent pack omitted. */
  recordFileRead(path: string): void;
  /** Record each API request's usage, including failed requests and retries. */
  recordRequest(usage: RequestUsage): void;
  /** Run the task's check on a copy of the workspace as it is now, without finishing. */
  runCheck(): Promise<CheckOutcome>;
  runCommand(argv: unknown, timeoutMs?: number): Promise<CommandResult>;
  /** Return this after all agent work to obtain checked, priced telemetry. */
  finish(usage: AgentUsage): Promise<AttemptResult>;
}

/** Integrate a coding agent; the runner owns pricing, checks and recoveries. */
export interface AgentAdapter {
  readonly name: string;
  run(
    task: Readonly<Pick<Task, "id" | "group" | "prompt">>,
    context: AttemptContext,
  ): Promise<AgentUsage>;
}

/** Backwards-compatible name for adapters using context.finish(). */
export type Agent = AgentAdapter;

/**
 * An adapter throws this when its next model call could exceed what is left
 * of the run's USD cap. No later attempt starts. The attempt fails with reason
 * "budget", or is left out of the results if it reported no usage through
 * finish(), as nothing ran.
 */
export class BudgetExhaustedError extends Error {
  override readonly name = "BudgetExhaustedError";
}

/** An attempt exhausted its token budget; later attempts may still run. */
export class AgentBudgetError extends Error {
  override readonly name = "AgentBudgetError";
}

/** An adapter exceeded its hard wall-time limit. */
export class AgentTimeoutError extends Error {
  override readonly name = "AgentTimeoutError";
}

/** An adapter throws this for a failure every later attempt would repeat; the run stops. */
export class StopRunError extends Error {
  override readonly name: string = "StopRunError";
}

/**
 * The environment cannot run the agent's tools (the verifier's sandbox, say), so
 * no result can be trusted: the run stops and the attempt is recorded as an
 * infrastructure failure, not a BLOCK or a task failure.
 */
export class InfraError extends StopRunError {
  override readonly name = "InfraError";
}

/**
 * The task set or a fixture changed while the run was going, for example
 * because code that a check ran wrote to it. The run aborts: its results,
 * and the task files themselves, can no longer be trusted.
 */
export class TaskFilesChangedError extends Error {
  override readonly name = "TaskFilesChangedError";
}

/** The pack size an attempt uses: routed runs default to adaptive, the others to fixed. */
export function effectivePackSize(config: RunConfig): PackSize {
  return (
    config.packSize ?? (isRoutedAgent(config.agent) ? "adaptive" : "fixed")
  );
}

/** Flags for a routed attempt whose cost is not the whole spend. */
function costFlags(conductor: RoutedTelemetry | undefined) {
  return {
    ...(conductor?.calls.some((call) => call.estimated)
      ? { costEstimated: true as const }
      : {}),
    ...(conductor?.calls.some(
      (call) => call.timedOut || call.usageLowerBound || call.costLowerBound,
    )
      ? { costLowerBound: true as const }
      : {}),
  };
}

const activeWorkspaces = new Set<string>();
const activeStores = new Set<EvidenceStore>();

/**
 * Kill running checks and delete the temp workspaces of attempts in flight.
 * Synchronous, so it is safe to call from a signal handler before exiting.
 */
export function cleanupActive(): void {
  killActiveAgents();
  killActiveChecks();
  // Windows cannot unlink an open SQLite database. Close stores before deleting.
  for (const store of activeStores) store.close();
  activeStores.clear();
  cleanupRepoCaches();
  for (const workspace of activeWorkspaces) {
    rmSync(workspace, { recursive: true, force: true, maxRetries: 10 });
  }
  activeWorkspaces.clear();
}

async function runAttempt(
  task: Task,
  repeat: number,
  configuration: Configuration,
  config: RunConfig,
  agent: AgentAdapter,
  remainingRunBudget: number,
  workspaceParent: string,
  sandbox: CommandSandbox | undefined,
  taskFingerprint?: string,
  agentEnv?: NodeJS.ProcessEnv,
): Promise<{ attempt?: Attempt; stopRun: boolean }> {
  const directory = await mkdtemp(join(workspaceParent, "attempt-"));
  const workspace = join(directory, "workspace");
  activeWorkspaces.add(directory);
  let store: EvidenceStore | undefined;
  try {
    await copyTaskWorkspace(task, workspace);
    // Keep evidence outside the agent workspace for both configurations. Codex
    // MCP serves this directory; its sources are relative to it (workspace/...).
    store = new EvidenceStore(directory);
    activeStores.add(store);
    const evidenceStore = store;
    const previousToolCalls = readToolCalls(workspace).length;
    const toolCalls = () => [
      ...readToolCalls(directory),
      ...readToolCalls(workspace).slice(previousToolCalls),
    ];
    const prepared = await prepareContext(
      store,
      workspace,
      task,
      configuration,
      config.contextBudget,
      undefined,
      config.packLayout,
      config.localize,
      effectivePackSize(config),
      config.repackAfterPlan,
    );
    let implementationPack: ContextPack | undefined;
    const repack = async (plan: string) => {
      const next = await prepared.repack(plan);
      implementationPack = next.pack;
      return next;
    };
    const recall = async () => {
      if (!implementationPack || !prepared.pack) return undefined;
      let gold: RecallGold | undefined = task.recallGold;
      if (!gold) {
        const solution = join(
          task.directory ?? dirname(task.fixture ?? ""),
          "solution",
        );
        try {
          const files = (
            await readdir(solution, { recursive: true, withFileTypes: true })
          )
            .filter((entry) => entry.isFile())
            .map((entry) =>
              relative(solution, join(entry.parentPath, entry.name)).replaceAll(
                "\\",
                "/",
              ),
            );
          gold = { files };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
          gold = { files: [] };
        }
      }
      return {
        oneShot: packRecall(prepared.pack, gold),
        twoStage: packRecall(implementationPack, gold),
      };
    };
    let fileRecoveries = 0;
    let commandCalls = 0;
    const toolsOnly = config.agent === "codex" && config.mcpMode === "tools";
    const packTokens =
      toolsOnly || prepared.pack?.noop ? 0 : (prepared.pack?.usedTokens ?? 0);
    const packInfo =
      prepared.pack && !toolsOnly
        ? {
            pack: packRecord(
              prepared.pack,
              config.contextBudget,
              effectivePackSize(config),
            ),
          }
        : {};
    const requests: RequestUsage[] = [];
    const telemetry = () => ({
      requests: requests.map((request) => ({ ...request })),
      turns: requests.reduce((max, request) => Math.max(max, request.turn), 0),
    });
    const recoveries = () =>
      fileRecoveries +
      evidenceStore
        .recoveryStats()
        .byTask.reduce((sum, row) => sum + row.count, 0);
    const noop = toolsOnly ? false : (prepared.pack?.noop ?? false);
    const start = performance.now();
    const checkTimeoutMs = task.checkTimeoutMs ?? config.checkTimeoutMs;
    let timedOut = false;
    let reported = false;
    let check: Promise<CheckOutcome> | undefined;
    let checkReport: CheckReport | undefined;
    let checkWallTimeMs = 0;
    // All agent command processes have exited before importing fix objects, and
    // each check's finally removes those objects before another command starts.
    let pending = Promise.resolve();
    let acceptingTools = true;
    function exclusive<T>(operation: () => Promise<T>): Promise<T> {
      const result = pending.then(operation);
      pending = result.then(
        () => undefined,
        () => undefined,
      );
      return result;
    }
    async function score(): Promise<CheckOutcome> {
      // Native adapters may request a check at a turn boundary before their CLI
      // has exited. Do not import a fix while that process can still run tools.
      if (task.repo)
        await Promise.all(
          [...activeAgents].map(async (child) => {
            if (child.exitCode === null && child.signalCode === null)
              await once(child, "close");
            killProcessGroup(child);
          }),
        );
      checkReport = await checkWorkspaceReport(
        task,
        workspace,
        checkTimeoutMs,
        [workspaceParent],
      );
      checkWallTimeMs += checkReport.wallTimeMs;
      return checkReport.outcome;
    }
    function runCheck(): Promise<CheckOutcome> {
      if (!acceptingTools)
        return Promise.reject(new Error("Attempt has finished"));
      return exclusive(score);
    }
    const commandIsolation = config.runCommand
      ? { commandSandbox: sandbox?.kind ?? ("none" as const) }
      : {};
    // The usage most recently reported to finish(), kept in case the agent throws.
    let conductor: RoutedTelemetry | undefined;
    const price = (usage: Usage) =>
      conductor
        ? conductor.calls.reduce(
            (sum, call) =>
              sum + calculateCost(call.usage, config.pricing![call.model]!),
            0,
          )
        : calculateCost(usage, config.rates);
    let known: CompleteUsage = {
      inputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      unreportedCost: 0,
    };
    async function finish(usage: AgentUsage): Promise<AttemptResult> {
      const { inputTokens, cachedTokens, outputTokens } = usage;
      const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
      const unreportedCost = usage.unreportedCost ?? 0;
      const retention = usage.cacheWriteTokensByTtl
        ? { cacheWriteTokensByTtl: usage.cacheWriteTokensByTtl }
        : {};
      const costBound =
        !conductor && calculateCostEstimate(usage, config.rates).lowerBound
          ? { costLowerBound: true as const }
          : {};
      const reasoning =
        usage.reasoningTokens === undefined
          ? {}
          : { reasoningTokens: usage.reasoningTokens };
      conductor = usage.conductor;
      const cost = price(usage);
      known = {
        inputTokens,
        cachedTokens,
        cacheWriteTokens,
        outputTokens,
        unreportedCost,
        ...reasoning,
        ...retention,
      };
      reported = true;
      check ??= exclusive(score);
      const outcome = await check;
      timedOut = outcome === "timeout";
      const planRecall = conductor?.repackFallback ? undefined : await recall();
      return {
        ...(planRecall ? { planRecall } : {}),
        inputTokens,
        cachedTokens,
        cacheWriteTokens,
        outputTokens,
        unreportedCost,
        ...reasoning,
        ...retention,
        ...(conductor ? { conductor } : {}),
        cost,
        ...costBound,
        check: checkReport,
        checkWallTimeMs,
        wallTimeMs: performance.now() - start,
        passed: outcome === "passed" && cost <= config.budget,
        ...telemetry(),
      };
    }
    const { id, group, prompt } = task;
    let result: AttemptResult;
    try {
      const usage = await agent.run(
        { id, group, prompt },
        {
          workspace,
          ...(agentEnv ? { agentEnv } : {}),
          store: evidenceStore,
          repeat,
          config,
          configuration,
          ...prepared,
          ...(config.repackAfterPlan ? { repack } : {}),
          remainingRunBudget,
          recover: (handle) => evidenceStore.recover(handle, { taskId: id }),
          recordFileRead: (path) => {
            if (
              configuration === "agenthead" &&
              !noop &&
              prepared.pack?.items.some(
                (item) => item.id === path && item.mode === "omitted",
              )
            )
              fileRecoveries++;
          },
          recordRequest: (request) => requests.push({ ...request }),
          runCheck,
          runCommand: async (argv, timeoutMs) => {
            if (!config.runCommand) throw new Error("run_command is disabled");
            if (config.permissions !== "workspace-write")
              throw new Error("The workspace is read-only in this run");
            if (!acceptingTools) throw new Error("Attempt has finished");
            commandCalls++;
            return exclusive(() =>
              runWorkspaceCommand(
                workspace,
                argv,
                timeoutMs,
                checkEnvironment(task, [workspaceParent]),
                sandbox,
                taskPrivatePaths(task),
              ),
            );
          },
          finish,
        },
      );
      acceptingTools = false;
      result = await finish(usage);
    } catch (error) {
      // A broken agent fails its own attempt; the rest of the run carries on
      // unless the adapter says every later attempt would fail the same way.
      acceptingTools = false;
      await pending;
      await check?.catch(() => undefined);
      const budget = error instanceof BudgetExhaustedError;
      const stopRun = budget || error instanceof StopRunError;
      if (stopRun) config.onStop?.(error.message);
      if (budget && !reported) return { stopRun };
      return {
        stopRun,
        attempt: {
          ...(taskFingerprint ? { taskFingerprint } : {}),
          taskId: id,
          taskClass: classifyTask(task.prompt).class,
          group,
          repeat,
          configuration,
          toolCalls: toolCalls(),
          recoveries: recoveries(),
          noop,
          packTokens,
          ...packInfo,
          commandCalls,
          ...commandIsolation,
          ...known,
          ...telemetry(),
          ...(conductor ? { conductor } : {}),
          ...costFlags(conductor),
          ...(!conductor &&
          calculateCostEstimate(known, config.rates).lowerBound
            ? { costLowerBound: true as const }
            : {}),
          check: checkReport,
          checkWallTimeMs,
          cost: price(known),
          wallTimeMs: performance.now() - start,
          passed: false,
          reason:
            budget || error instanceof AgentBudgetError
              ? "budget"
              : error instanceof AgentTimeoutError
                ? "timeout"
                : error instanceof InfraError
                  ? "infra"
                  : "agent_error",
          error: error instanceof Error ? error.message : String(error),
        },
      };
    }
    return {
      stopRun: false,
      attempt: {
        ...(taskFingerprint ? { taskFingerprint } : {}),
        taskId: id,
        taskClass: classifyTask(task.prompt).class,
        group,
        repeat,
        configuration,
        toolCalls: toolCalls(),
        recoveries: recoveries(),
        noop,
        packTokens,
        ...packInfo,
        commandCalls,
        ...commandIsolation,
        ...result,
        ...costFlags(result.conductor),
        ...(timedOut ? { reason: "timeout" as const } : {}),
      },
    };
  } finally {
    try {
      // After the agent is done, whatever happened to it: the workspace is
      // all it left. Skipped when the copy itself failed.
      if (config.onWorkspace && store)
        await config.onWorkspace({
          taskId: task.id,
          configuration,
          repeat,
          workspace,
        });
    } finally {
      if (store && activeStores.delete(store)) store.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 10 });
      activeWorkspaces.delete(directory);
    }
  }
}

export async function runTasks(
  tasks: readonly Task[],
  agent: AgentAdapter,
  config: RunConfig,
): Promise<Attempt[]> {
  if (config.agent !== agent.name || !config.model.trim()) {
    throw new Error("Select the configured agent and a non-empty model");
  }
  if (config.runCommand && config.agent !== "claude")
    throw new Error("runCommand applies only to the Claude loop");
  if (!Number.isSafeInteger(config.repeats) || config.repeats < 1) {
    throw new Error("Repeats must be a positive integer");
  }
  if (
    (!Number.isFinite(config.budget) &&
      !(
        (config.agent === "codex" || isRoutedAgent(config.agent)) &&
        config.budget === Infinity
      )) ||
    config.budget < 0
  ) {
    throw new Error("Budget must be a finite non-negative USD amount");
  }
  if (
    config.runBudget !== undefined &&
    (!Number.isFinite(config.runBudget) || config.runBudget < 0)
  ) {
    throw new Error("Run budget must be a finite non-negative USD amount");
  }
  if (!["read-only", "workspace-write"].includes(config.permissions)) {
    throw new Error("Permissions must be read-only or workspace-write");
  }
  if (!Number.isFinite(config.checkTimeoutMs) || config.checkTimeoutMs <= 0) {
    throw new Error("Check timeout must be a positive number of milliseconds");
  }
  if (
    config.contextBudget !== "adaptive" &&
    (!Number.isSafeInteger(config.contextBudget) || config.contextBudget < 0)
  ) {
    throw new Error(
      'Context budget must be a nonnegative safe integer or "adaptive"',
    );
  }
  if (
    config.repackIterations !== undefined &&
    (!Number.isSafeInteger(config.repackIterations) ||
      config.repackIterations < 1 ||
      !config.repackAfterPlan)
  )
    throw new Error(
      "repackIterations must be positive and requires repackAfterPlan",
    );
  if (
    (config.repackAfterPlan || config.repackIterations !== undefined) &&
    !isRoutedAgent(config.agent)
  )
    throw new Error("Plan repacking requires team or single");
  if (config.packLayout !== undefined) parsePackLayout(config.packLayout);
  if (
    config.packSize !== undefined &&
    !(PACK_SIZES as readonly string[]).includes(config.packSize)
  )
    throw new Error(`packSize must be one of: ${PACK_SIZES.join(", ")}`);
  if (
    (config.reuseSession !== undefined || config.promptOrder !== undefined) &&
    !isRoutedAgent(config.agent)
  )
    throw new Error(
      "reuseSession and promptOrder apply only to team or single",
    );
  if (
    config.promptOrder !== undefined &&
    config.promptOrder !== "stable" &&
    config.promptOrder !== "legacy"
  )
    throw new Error("promptOrder must be stable or legacy");
  if (
    (config.packRoles !== undefined ||
      config.verifierSandbox !== undefined ||
      config.implementerBash !== undefined ||
      config.bashAllow !== undefined) &&
    !isRoutedAgent(config.agent)
  )
    throw new Error(
      "packRoles and verifierSandbox apply only to team or single",
    );
  if (config.localize !== undefined && config.localize !== "graph")
    throw new Error('localize must be "graph"');
  const arms = config.configurations ?? configurations;
  if (
    arms.length === 0 ||
    arms.some((arm) => !configurations.includes(arm)) ||
    new Set(arms).size !== arms.length
  )
    throw new Error("configurations must be baseline, agenthead or both");
  if (config.agent === "codex" || isRoutedAgent(config.agent)) {
    if (isRoutedAgent(config.agent)) validateRoutedConfig(config);
    else validateCodexConfig(config);
    const cap = config.maxAttempts ?? CODEX_MAX_ATTEMPTS;
    if (tasks.length * config.repeats * arms.length > cap)
      throw new Error(
        `Native agent run exceeds the hard cap of ${cap} attempts (every configuration included)`,
      );
  }
  const fixed = Object.freeze({
    ...withRunDefaults(config),
    rates: Object.freeze({ ...config.rates }),
    ...(config.routing
      ? {
          routing: Object.freeze(
            Object.fromEntries(
              Object.entries(config.routing).map(([role, target]) => [
                role,
                Object.freeze({ ...target }),
              ]),
            ),
          ) as BenchRouting,
        }
      : {}),
    ...(config.pricing
      ? {
          pricing: Object.freeze(
            Object.fromEntries(
              Object.entries(config.pricing).map(([model, rates]) => [
                model,
                Object.freeze({ ...rates }),
              ]),
            ),
          ),
        }
      : {}),
  });
  const sandbox = fixed.runCommand ? await detectCommandSandbox() : undefined;
  if (
    fixed.runCommand &&
    tasks.some((task) => task.repo) &&
    !sandbox &&
    !fixed.allowUnsandboxedRunCommand
  )
    throw new Error(
      "--run-command for repo tasks requires an available platform sandbox (sandbox-exec on macOS or bwrap on Linux). To accept host filesystem and network access, pass --allow-unsandboxed-run-command.",
    );
  const cache = tasks.some((task) => task.repo)
    ? await RepoCache.create(fixed.cacheDir)
    : undefined;
  let workspaceParent: string | undefined;
  try {
    const workspaceRoot = fixed.workspaceRoot ?? tmpdir();
    await mkdir(workspaceRoot, { recursive: true });
    workspaceParent = await mkdtemp(
      join(workspaceRoot, "agenthead-workspaces-"),
    );
    activeWorkspaces.add(workspaceParent);
    const resolved: Task[] = [];
    for (const task of tasks)
      resolved.push(
        task.repo
          ? { ...task, materialized: await materializeRepo(task, cache!) }
          : task,
      );
    const toolchains = new Map<
      Task,
      Awaited<ReturnType<typeof pythonToolchain>>
    >();
    if (isRoutedAgent(fixed.agent)) {
      for (const [index, task] of resolved.entries()) {
        try {
          toolchains.set(
            task,
            await pythonToolchain(
              task,
              workspaceParent,
              join(workspaceParent, `toolchain-${index}`),
            ),
          );
        } catch (cause) {
          const error = new StopRunError(
            cause instanceof Error ? cause.message : String(cause),
          );
          fixed.onStop?.(error.message);
          throw error;
        }
      }
    }
    const attempts: Attempt[] = [];
    const runBudget = fixed.runBudget ?? Infinity;
    let spent = 0;
    const roots = taskRoots(resolved);
    const digests = await Promise.all(roots.map(digestTree));
    async function verifyTaskFiles(): Promise<void> {
      for (const task of resolved) {
        if (!task.materialized) continue;
        const current = await repoIdentity(task.materialized.pristine);
        if (
          current.commit !== task.materialized.commit ||
          current.tree !== task.materialized.tree
        )
          throw new TaskFilesChangedError(
            `Repo identity changed for ${task.id}`,
          );
      }
      for (const [index, root] of roots.entries()) {
        if ((await digestTree(root)) !== digests[index])
          throw new TaskFilesChangedError(
            `Task files under ${root} changed during the run; restore them before running again`,
          );
      }
    }
    const fingerprints = new Map(
      resolved.map((task) => [
        task,
        createHash("sha256")
          .update(
            JSON.stringify({
              id: task.id,
              group: task.group,
              prompt: task.prompt,
              check: task.check,
              checkTimeoutMs: task.checkTimeoutMs,
              checkModules: task.checkModules,
              repo: task.repo,
              tree: task.materialized?.tree,
              content: [...digests].sort(),
            }),
          )
          .digest("hex"),
      ]),
    );
    run: for (const task of resolved) {
      for (let repeat = 1; repeat <= fixed.repeats; repeat++) {
        for (const configuration of arms) {
          if (spent >= runBudget) {
            fixed.onStop?.("The run budget was spent.");
            break run;
          }
          const { attempt, stopRun } = await runAttempt(
            toolchains.get(task)?.task ?? task,
            repeat,
            configuration,
            fixed,
            agent,
            runBudget - spent,
            workspaceParent,
            sandbox,
            isRoutedAgent(fixed.agent) ? fingerprints.get(task) : undefined,
            toolchains.get(task)?.agentEnv,
          );
          await verifyTaskFiles();
          if (attempt) {
            attempts.push(attempt);
            spent += attempt.cost;
          }
          if (stopRun) break run;
        }
      }
    }
    return attempts;
  } finally {
    if (workspaceParent) {
      await rm(workspaceParent, {
        recursive: true,
        force: true,
        maxRetries: 10,
      });
      activeWorkspaces.delete(workspaceParent);
    }
    await cache?.close();
  }
}
