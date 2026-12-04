import { rmSync } from "node:fs";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
}

export type AttemptResult = Usage & {
  cost: number;
  wallTimeMs: number;
  passed: boolean;
};

/** Why an attempt failed, when the cause is not simply a failing check. */
export type FailureReason = "timeout" | "agent_error";

export interface Attempt extends AttemptResult {
  reason?: FailureReason;
  taskId: string;
  group: string;
  repeat: number;
}

export interface AttemptContext {
  readonly workspace: string;
  readonly repeat: number;
  readonly config: RunConfig;
  /** Return this after all agent work to obtain checked, priced telemetry. */
  finish(usage: Usage): Promise<AttemptResult>;
}

export interface Agent {
  readonly name: string;
  run(
    task: Readonly<Pick<Task, "id" | "group" | "prompt">>,
    context: AttemptContext,
  ): Promise<AttemptResult>;
}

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
  config: RunConfig,
  agent: Agent,
): Promise<Attempt> {
  const workspace = await mkdtemp(join(tmpdir(), "cortex-bench-"));
  activeWorkspaces.add(workspace);
  try {
    await cp(task.fixture, workspace, { recursive: true, dereference: true });
    const start = performance.now();
    let timedOut = false;
    let check: ReturnType<typeof checkWorkspace> | undefined;
    // The usage most recently reported to finish(), kept in case the agent throws.
    let known: Usage = { inputTokens: 0, cachedTokens: 0, outputTokens: 0 };
    async function finish(usage: Usage): Promise<AttemptResult> {
      const { inputTokens, cachedTokens, outputTokens } = usage;
      const cost = calculateCost(usage, config.rates);
      known = { inputTokens, cachedTokens, outputTokens };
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
        outputTokens,
        cost,
        wallTimeMs: performance.now() - start,
        passed: outcome === "passed" && cost <= config.budget,
      };
    }
    const { id, group, prompt } = task;
    let result: AttemptResult;
    try {
      result = await agent.run(
        { id, group, prompt },
        { workspace, repeat, config, finish },
      );
    } catch {
      // A broken agent fails its own attempt; the rest of the run carries on.
      await check?.catch(() => undefined);
      return {
        taskId: id,
        group,
        repeat,
        ...known,
        cost: calculateCost(known, config.rates),
        wallTimeMs: performance.now() - start,
        passed: false,
        reason: "agent_error",
      };
    }
    const finished = await finish(result);
    return {
      taskId: id,
      group,
      repeat,
      ...finished,
      ...(timedOut ? { reason: "timeout" as const } : {}),
    };
  } finally {
    await rm(workspace, { recursive: true, force: true });
    activeWorkspaces.delete(workspace);
  }
}

export async function runTasks(
  tasks: readonly Task[],
  agent: Agent,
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
  const fixed = Object.freeze({
    ...config,
    rates: Object.freeze({ ...config.rates }),
  });
  const attempts: Attempt[] = [];
  for (const task of tasks) {
    for (let repeat = 1; repeat <= fixed.repeats; repeat++) {
      attempts.push(await runAttempt(task, repeat, fixed, agent));
    }
  }
  return attempts;
}
