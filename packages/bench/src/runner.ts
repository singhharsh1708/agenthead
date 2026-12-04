import { rmSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  EvidenceStore,
  type ContextPack,
  type RecoveryHandle,
} from "@atelyohq/cortex-core";
import { prepareContext } from "./context.js";
import { calculateCost, type Rates, type Usage } from "./pricing.js";
import { checkWorkspace, killActiveChecks, type Task } from "./tasks.js";

export interface RunConfig {
  readonly agent: string;
  readonly model: string;
  /** Maximum USD a trusted adapter may spend on one attempt. */
  readonly budget: number;
  readonly permissions: "read-only" | "workspace-write";
  readonly repeats: number;
  readonly rates: Readonly<Rates>;
  /** Default time a check may run before it is killed; a task can override it. */
  readonly checkTimeoutMs: number;
  /** Token budget for Cortex evidence text, excluding prompt and metadata. */
  readonly contextBudget: number;
  /** Let the fake agent recover the views and omissions of files its task names. */
  readonly fakeRecover?: boolean;
}

export const configurations = ["baseline", "cortex"] as const;
export type Configuration = (typeof configurations)[number];

export type AttemptResult = Required<Usage> & {
  cost: number;
  wallTimeMs: number;
  passed: boolean;
};

/** Why an attempt failed, when the cause is not simply a failing check. */
export type FailureReason = "timeout" | "agent_error";

export interface Attempt extends AttemptResult {
  configuration: Configuration;
  /** Core recovery calls, including failed reads, during this attempt. */
  recoveries: number;
  reason?: FailureReason;
  /** Adapter failure details, retained alongside the machine-readable reason. */
  error?: string;
  taskId: string;
  group: string;
  repeat: number;
}

export interface AttemptContext {
  readonly workspace: string;
  readonly repeat: number;
  readonly config: RunConfig;
  readonly configuration: Configuration;
  /** Complete initial input: task prompt and raw or packed fixture evidence. */
  readonly input: string;
  /** Present for Cortex; view and omitted items expose recoverable handles. */
  readonly pack?: ContextPack;
  /** Read archived context through core and log the recovery for this attempt. */
  recover(handle: RecoveryHandle): Buffer;
  /** Return this after all agent work to obtain checked, priced telemetry. */
  finish(usage: Usage): Promise<AttemptResult>;
}

/** Integrate a coding agent; the runner owns pricing, checks and recoveries. */
export interface AgentAdapter {
  readonly name: string;
  run(
    task: Readonly<Pick<Task, "id" | "group" | "prompt">>,
    context: AttemptContext,
  ): Promise<Usage>;
}

/** Backwards-compatible name for adapters using context.finish(). */
export type Agent = AgentAdapter;

const activeWorkspaces = new Set<string>();

/**
 * Kill running checks and delete the temp workspaces of attempts in flight.
 * Synchronous, so it is safe to call from a signal handler before exiting.
 */
export function cleanupActive(): void {
  killActiveChecks();
  for (const workspace of activeWorkspaces) {
    rmSync(workspace, { recursive: true, force: true });
  }
  activeWorkspaces.clear();
}

async function runAttempt(
  task: Task,
  repeat: number,
  configuration: Configuration,
  config: RunConfig,
  agent: AgentAdapter,
): Promise<Attempt> {
  const directory = await mkdtemp(join(tmpdir(), "cortex-bench-"));
  const workspace = join(directory, "workspace");
  activeWorkspaces.add(directory);
  let store: EvidenceStore | undefined;
  try {
    await cp(task.fixture, workspace, { recursive: true, dereference: true });
    store = new EvidenceStore(directory);
    const evidenceStore = store;
    const prepared = await prepareContext(
      store,
      workspace,
      task,
      configuration,
      config.contextBudget,
    );
    const recoveries = () =>
      evidenceStore
        .recoveryStats()
        .byTask.reduce((sum, row) => sum + row.count, 0);
    const start = performance.now();
    let timedOut = false;
    let check: ReturnType<typeof checkWorkspace> | undefined;
    // The usage most recently reported to finish(), kept in case the agent throws.
    let known: Required<Usage> = {
      inputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
    };
    async function finish(usage: Usage): Promise<AttemptResult> {
      const { inputTokens, cachedTokens, outputTokens } = usage;
      const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
      const cost = calculateCost(usage, config.rates);
      known = { inputTokens, cachedTokens, cacheWriteTokens, outputTokens };
      check ??= checkWorkspace(
        task,
        workspace,
        task.checkTimeoutMs ?? config.checkTimeoutMs,
      );
      const outcome = await check;
      timedOut = outcome === "timeout";
      return {
        inputTokens,
        cachedTokens,
        cacheWriteTokens,
        outputTokens,
        cost,
        wallTimeMs: performance.now() - start,
        passed: outcome === "passed" && cost <= config.budget,
      };
    }
    const { id, group, prompt } = task;
    let result: AttemptResult;
    try {
      const usage = await agent.run(
        { id, group, prompt },
        {
          workspace,
          repeat,
          config,
          configuration,
          ...prepared,
          recover: (handle) => evidenceStore.recover(handle, { taskId: id }),
          finish,
        },
      );
      result = await finish(usage);
    } catch (error) {
      // A broken agent fails its own attempt; the rest of the run carries on.
      await check?.catch(() => undefined);
      return {
        taskId: id,
        group,
        repeat,
        configuration,
        recoveries: recoveries(),
        ...known,
        cost: calculateCost(known, config.rates),
        wallTimeMs: performance.now() - start,
        passed: false,
        reason: "agent_error",
        error: error instanceof Error ? error.message : String(error),
      };
    }
    return {
      taskId: id,
      group,
      repeat,
      configuration,
      recoveries: recoveries(),
      ...result,
      ...(timedOut ? { reason: "timeout" as const } : {}),
    };
  } finally {
    store?.close();
    await rm(directory, { recursive: true, force: true });
    activeWorkspaces.delete(directory);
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
  if (!Number.isSafeInteger(config.repeats) || config.repeats < 1) {
    throw new Error("Repeats must be a positive integer");
  }
  if (!Number.isFinite(config.budget) || config.budget < 0) {
    throw new Error("Budget must be a finite non-negative USD amount");
  }
  if (!["read-only", "workspace-write"].includes(config.permissions)) {
    throw new Error("Permissions must be read-only or workspace-write");
  }
  if (!Number.isFinite(config.checkTimeoutMs) || config.checkTimeoutMs <= 0) {
    throw new Error("Check timeout must be a positive number of milliseconds");
  }
  if (!Number.isSafeInteger(config.contextBudget) || config.contextBudget < 0) {
    throw new Error("Context budget must be a nonnegative safe integer");
  }
  const fixed = Object.freeze({
    ...config,
    rates: Object.freeze({ ...config.rates }),
  });
  const attempts: Attempt[] = [];
  for (const task of tasks) {
    for (let repeat = 1; repeat <= fixed.repeats; repeat++) {
      for (const configuration of configurations) {
        attempts.push(
          await runAttempt(task, repeat, configuration, fixed, agent),
        );
      }
    }
  }
  return attempts;
}
