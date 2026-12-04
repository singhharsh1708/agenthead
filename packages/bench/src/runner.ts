import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { calculateCost, type Rates, type Usage } from "./pricing.js";
import { checkWorkspace, type Task } from "./tasks.js";

export interface RunConfig {
  readonly agent: string;
  readonly model: string;
  /** Maximum USD a trusted adapter may spend on one attempt. */
  readonly budget: number;
  readonly permissions: "read-only" | "workspace-write";
  readonly repeats: number;
  readonly rates: Readonly<Rates>;
}

export type AttemptResult = Usage & {
  cost: number;
  wallTimeMs: number;
  passed: boolean;
};

export interface Attempt extends AttemptResult {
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

async function runAttempt(
  task: Task,
  repeat: number,
  config: RunConfig,
  agent: Agent,
): Promise<Attempt> {
  const workspace = await mkdtemp(join(tmpdir(), "cortex-bench-"));
  try {
    await cp(task.fixture, workspace, { recursive: true, dereference: true });
    const start = performance.now();
    let check: Promise<boolean> | undefined;
    async function finish(usage: Usage): Promise<AttemptResult> {
      const { inputTokens, cachedTokens, outputTokens } = usage;
      const cost = calculateCost(usage, config.rates);
      check ??= checkWorkspace(task, workspace);
      const passed = await check;
      return {
        inputTokens,
        cachedTokens,
        outputTokens,
        cost,
        wallTimeMs: performance.now() - start,
        passed: passed && cost <= config.budget,
      };
    }
    const { id, group, prompt } = task;
    const result = await agent.run(
      { id, group, prompt },
      { workspace, repeat, config, finish },
    );
    return { taskId: id, group, repeat, ...(await finish(result)) };
  } finally {
    await rm(workspace, { recursive: true, force: true });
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
