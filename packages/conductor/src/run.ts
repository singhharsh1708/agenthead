import { randomUUID } from "node:crypto";
import {
  approximateTokenCounter,
  EvidenceStore,
  SecretFilter,
  type TaskStatus,
} from "@atelyohq/cortex-core";
import * as routing from "@atelyohq/cortex-core/routing";
import type { RouteStep } from "@atelyohq/cortex-core/routing";
import type { AgentAdapter, AgentRunResult } from "./agents.js";
import { changes, snapshot } from "./changes.js";
import { parseReview, type Review } from "./review.js";

export const DEFAULT_BUDGET_TOKENS = 100_000;
/** Fix rounds, after the initial implementation. Never more than two. */
export const DEFAULT_MAX_ROUNDS = 2;
export const DEFAULT_TIMEOUT_MS = 600_000;

export interface RunOptions {
  task: string;
  cwd: string;
  taskId?: string;
  budgetTokens?: number;
  maxRounds?: number;
  timeoutMs?: number;
}

export interface RunDependencies {
  adapters: readonly AgentAdapter[];
  routeTask?: typeof routing.routeTask;
  /** The caller retains ownership. Otherwise runTask opens and closes a store. */
  store?: EvidenceStore;
}

export interface RunAttempt {
  role: RouteStep["role"];
  agent: string;
  model: string;
  round: number;
  exitCode: number | null;
  tokens: number;
  estimated: boolean;
  changedFiles: string[];
  error?: string;
}

export interface RunSummary {
  taskId: string;
  status: "ship" | "block" | "budget" | "failed";
  reason: string;
  plan: string;
  findings: string;
  fixRounds: number;
  tokensUsed: number;
  budgetTokens: number;
  estimatedUsage: boolean;
  changedFiles: string[];
  attempts: RunAttempt[];
  ledger: TaskStatus;
}

class BudgetStop extends Error {}

function whole(value: number, minimum: number, name: string): void {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new TypeError(`${name} must be a whole number >= ${minimum}`);
  }
}

const message = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

async function available(adapter: AgentAdapter): Promise<boolean> {
  try {
    return await adapter.available();
  } catch {
    return false;
  }
}

/** Run agents sequentially. Each review is a new invocation with no session state. */
export async function runTask(
  options: RunOptions,
  dependencies: RunDependencies,
): Promise<RunSummary> {
  const { task, cwd } = options;
  if (!task.trim()) throw new TypeError("A non-empty task is required");
  const budgetTokens = options.budgetTokens ?? DEFAULT_BUDGET_TOKENS;
  const maxRounds = options.maxRounds ?? DEFAULT_MAX_ROUNDS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  whole(budgetTokens, 1, "budgetTokens");
  whole(maxRounds, 0, "maxRounds");
  whole(timeoutMs, 1, "timeoutMs");
  if (maxRounds > 2)
    throw new TypeError("maxRounds cannot exceed two fix rounds");
  const routeTask =
    dependencies.routeTask ?? (routing as Partial<typeof routing>).routeTask;
  if (typeof routeTask !== "function") {
    throw new Error(
      "routeTask is not installed yet (#92); supply routeTask through the agent module",
    );
  }
  const adapters = new Map(
    dependencies.adapters.map((adapter) => [adapter.name, adapter]),
  );
  if (adapters.size !== dependencies.adapters.length)
    throw new TypeError("Agent names must be unique");
  const names = [...adapters.keys()];
  const availability = await Promise.all([...adapters.values()].map(available));
  const live = new Set(names.filter((_, index) => availability[index]));
  const route = routeTask({ task, available: [...live] });
  const candidates = (role: RouteStep["role"]): RouteStep[] => {
    const seen = new Set<string>();
    return [...route.steps, ...route.fallbacks].filter((step) => {
      if (step.role !== role || seen.has(step.agent)) return false;
      seen.add(step.agent);
      return true;
    });
  };
  // Require a Git worktree before dispatching any potentially mutating agent.
  snapshot(cwd);
  const store = dependencies.store ?? new EvidenceStore(cwd);
  const taskId = options.taskId ?? `run-${randomUUID()}`;
  const filter = new SecretFilter();
  const clean = (text: string) => filter.redact(text);
  const attempts: RunAttempt[] = [];
  const changedFiles = new Set<string>();
  // Include failed implementers: a partial implementation cannot verify itself.
  const implementers = new Set<string>();
  const writers = new Set<string>();
  let tokensUsed = 0;
  let fixRounds = 0;
  let plan = "";
  let findings = "";
  let implementer: RouteStep | undefined;

  function finish(status: RunSummary["status"], reason: string): RunSummary {
    store.ledgerAdd({
      kind: "inference",
      task_id: taskId,
      produced_by: "cortex-conductor",
      text: `${status}: ${reason}`,
    });
    return {
      taskId,
      status,
      reason: clean(reason),
      plan,
      findings,
      fixRounds,
      tokensUsed,
      budgetTokens,
      estimatedUsage: attempts.some((a) => a.estimated),
      changedFiles: [...changedFiles],
      attempts,
      ledger: store.taskStatus(taskId),
    };
  }

  function canVerify(exclude?: string): boolean {
    return candidates("verify").some(
      (step) =>
        live.has(step.agent) &&
        step.agent !== exclude &&
        !implementers.has(step.agent) &&
        !writers.has(step.agent),
    );
  }

  async function dispatch(
    step: RouteStep,
    prompt: string,
  ): Promise<{ result: AgentRunResult; attempt: RunAttempt }> {
    const inputEstimate = approximateTokenCounter.count(prompt);
    if (tokensUsed + inputEstimate >= budgetTokens)
      throw new BudgetStop("Token budget reached before the next agent run");
    const adapter = adapters.get(step.agent)!;
    const before = snapshot(cwd);
    const attempt: RunAttempt = {
      role: step.role,
      agent: step.agent,
      model: step.model,
      round: fixRounds,
      exitCode: null,
      tokens: inputEstimate,
      estimated: true,
      changedFiles: [],
    };
    attempts.push(attempt);
    let result: AgentRunResult | undefined;
    try {
      result = await adapter.run({
        prompt,
        cwd,
        model: step.model,
        effort: step.effort,
        timeoutMs,
        env: { CORTEX_TASK: taskId },
      });
      attempt.exitCode = result.exitCode;
      const usage = result.usage;
      if (
        usage &&
        [usage.inputTokens, usage.outputTokens].every(
          (n) => Number.isSafeInteger(n) && n >= 0,
        ) &&
        Number.isSafeInteger(usage.inputTokens + usage.outputTokens)
      ) {
        attempt.tokens = usage.inputTokens + usage.outputTokens;
        attempt.estimated = false;
      } else {
        attempt.tokens += approximateTokenCounter.count(
          result.stdoutTail + result.stderrTail,
        );
      }
      if (result.exitCode !== 0)
        throw new Error(
          `Agent exited ${result.exitCode}: ${result.stderrTail}`,
        );
      return { result, attempt };
    } catch (error) {
      attempt.error = clean(message(error));
      throw error;
    } finally {
      tokensUsed += attempt.tokens;
      const delta = changes(before, snapshot(cwd));
      attempt.changedFiles = delta.files.map(clean);
      if (delta.files.length) {
        writers.add(step.agent);
        delta.files.forEach((file) => changedFiles.add(clean(file)));
        store.ledgerAdd({
          kind: "change",
          task_id: taskId,
          produced_by: step.agent,
          text: `${step.role}, round ${fixRounds}: ${delta.files.join(", ")}`,
          diff: delta.diff,
        });
      }
      store.ledgerAdd({
        kind: "inference",
        task_id: taskId,
        produced_by: step.agent,
        text: JSON.stringify({
          ...attempt,
          reason: step.reason,
          stdout: result?.stdoutTail,
          stderr: result?.stderrTail,
        }),
      });
    }
  }

  /** A failed call never reuses its session; fallbacks retain the routed model. */
  async function execute(
    role: RouteStep["role"],
    prompt: string,
  ): Promise<{ step: RouteStep; result: AgentRunResult; review?: Review }> {
    const choices = candidates(role);
    if (role === "implement" && implementer)
      choices.sort(
        (a, b) =>
          Number(b.agent === implementer!.agent) -
          Number(a.agent === implementer!.agent),
      );
    const failures: string[] = [];
    for (const step of choices) {
      const adapter = adapters.get(step.agent);
      if (
        role === "verify" &&
        (implementers.has(step.agent) || writers.has(step.agent))
      )
        continue;
      if (!adapter || !(await available(adapter))) {
        live.delete(step.agent);
        failures.push(`${step.agent} unavailable`);
        store.ledgerAdd({
          kind: "inference",
          task_id: taskId,
          produced_by: "cortex-conductor",
          text: `${role} fallback: ${step.agent} unavailable`,
        });
        continue;
      }
      live.add(step.agent);
      if (role === "implement" && !canVerify(step.agent)) {
        failures.push(`${step.agent} has no independent verifier`);
        continue;
      }
      if (role === "implement") implementers.add(step.agent);
      try {
        const { result, attempt } = await dispatch(step, prompt);
        if (role !== "implement" && attempt.changedFiles.length)
          throw new Error(
            `${role} agent modified files; an independent review is required`,
          );
        if (role === "verify") {
          const review = parseReview(result.stdoutTail);
          for (const check of review.checks) {
            store.ledgerAdd({
              kind: "check",
              task_id: taskId,
              produced_by: step.agent,
              command: check.command,
              exit_code: check.exitCode,
              output: check.output,
              text: "Verifier-reported command result",
            });
          }
          if (
            review.verdict === "SHIP" &&
            (!review.checks.length ||
              review.checks.some((check) => check.exitCode !== 0))
          ) {
            review.verdict = "BLOCK";
            review.findings +=
              "\nSHIP requires at least one reported check and all reported checks must pass.";
          }
          // This is the conductor's actual protocol check, separate from the
          // verifier's command attestations. A BLOCK must keep the ledger red.
          store.ledgerAdd({
            kind: "check",
            task_id: taskId,
            produced_by: "cortex-conductor",
            command: "cortex run review",
            exit_code: review.verdict === "SHIP" ? 0 : 1,
            output: result.stdoutTail,
          });
          const status = store.taskStatus(taskId);
          if (review.verdict === "SHIP" && !status.verified) {
            review.verdict = "BLOCK";
            review.findings += `\nLedger is unverified: ${status.reasons.join("; ")}`;
            store.ledgerAdd({
              kind: "check",
              task_id: taskId,
              produced_by: "cortex-conductor",
              command: "cortex run review",
              exit_code: 1,
              output: review.findings,
            });
          }
          store.ledgerAdd({
            kind: "inference",
            task_id: taskId,
            produced_by: step.agent,
            text: `${review.verdict}: ${review.findings}`,
          });
          if (tokensUsed > budgetTokens)
            throw new BudgetStop("Token budget exceeded by the last agent run");
          return { step, result, review };
        }
        if (tokensUsed > budgetTokens)
          throw new BudgetStop("Token budget exceeded by the last agent run");
        if (role === "plan" && !result.stdoutTail.trim())
          throw new Error("Planner returned an empty plan");
        return { step, result };
      } catch (error) {
        if (error instanceof BudgetStop) throw error;
        const attempt = attempts.at(-1);
        if (attempt?.agent === step.agent && attempt.role === role)
          attempt.error = clean(message(error));
        failures.push(`${step.agent}: ${message(error)}`);
        store.ledgerAdd({
          kind: "inference",
          task_id: taskId,
          produced_by: "cortex-conductor",
          text: `${role} fallback: ${failures.at(-1)}`,
        });
      }
    }
    throw new Error(
      `No ${role} agent succeeded${failures.length ? `: ${failures.join("; ")}` : "; no eligible routed agent"}`,
    );
  }

  try {
    if (
      !candidates("implement").some(
        (step) => live.has(step.agent) && canVerify(step.agent),
      )
    ) {
      return finish(
        "failed",
        "No available implementer with a different verifier",
      );
    }
    plan = clean(
      (
        await execute(
          "plan",
          `Plan this task in the current project. Inspect files as needed; do not modify any files. Return a concise implementation plan and checks to run.\n\nTask:\n${task}`,
        )
      ).result.stdoutTail,
    );
    const basePrompt = `Task:\n${task}\n\nPlan:\n${plan}`;
    let work = await execute(
      "implement",
      `Implement the task in the current project.\n\n${basePrompt}`,
    );
    implementer = work.step;
    for (;;) {
      const verified = await execute(
        "verify",
        `Independently review the current worktree for the task. This is a fresh review: inspect the actual code and changes, and rerun relevant checks. Do not modify files. Include concrete findings. Report each command you actually ran on a separate line as CHECK: {"command":"npm test","exitCode":0,"output":"actual result"}. Include failures. Do not claim checks you did not run. End your response with exactly one final line: VERDICT: SHIP or VERDICT: BLOCK. SHIP requires passing checks.\n\n${basePrompt}\n\nImplementer: ${implementer.agent}\nChanged files: ${[...changedFiles].join(", ")}\nImplementation report:\n${clean(work.result.stdoutTail)}`,
      );
      const review = verified.review!;
      findings = clean(review.findings);
      if (review.verdict === "SHIP")
        return finish("ship", "Independent verifier returned SHIP");
      if (fixRounds >= maxRounds)
        return finish(
          "block",
          "Verifier returned BLOCK; fix round limit reached",
        );
      fixRounds++;
      work = await execute(
        "implement",
        `Fix the review findings in the current project.\n\n${basePrompt}\n\nVerifier findings:\n${findings}`,
      );
      implementer = work.step;
    }
  } catch (error) {
    return finish(
      error instanceof BudgetStop ? "budget" : "failed",
      message(error),
    );
  } finally {
    if (!dependencies.store) store.close();
  }
}
