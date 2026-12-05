import { readFile } from "node:fs/promises";
import { constants } from "node:os";
import { resolve } from "node:path";
import {
  CommandAgentAdapter,
  killActiveAgents,
  runParallel,
  validateOwnership,
  type ParallelPart,
  type ParallelReport,
} from "@singhharsh1708/cortex-conductor";
import type { RoutingEffort } from "@singhharsh1708/cortex-core";
import {
  CommandError,
  UsageError,
  emit,
  parse,
  type Context,
} from "./context.js";

interface ParallelPlan {
  parts: ParallelPart[];
  command: [string, ...string[]];
  model: string;
  effort?: RoutingEffort;
  concurrency?: number;
  timeoutMs?: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function rejectUnknownKeys(
  value: Record<string, unknown>,
  allowed: string[],
  label: string,
): void {
  const unknown = Object.keys(value).filter((key) => !allowed.includes(key));
  if (unknown.length)
    throw new UsageError(`Unknown ${label} keys: ${unknown.join(", ")}`);
}

function parsePlan(value: unknown): ParallelPlan {
  if (record(value))
    rejectUnknownKeys(
      value,
      ["parts", "command", "model", "effort", "concurrency", "timeoutMs"],
      "parallel plan",
    );
  if (
    !record(value) ||
    !Array.isArray(value.parts) ||
    !Array.isArray(value.command) ||
    value.command.length === 0 ||
    value.command.some((arg) => typeof arg !== "string") ||
    !value.command[0] ||
    typeof value.model !== "string" ||
    !value.model.trim() ||
    (value.effort !== undefined &&
      (typeof value.effort !== "string" ||
        !["low", "medium", "high", "xhigh"].includes(value.effort)))
  )
    throw new UsageError(
      "Parallel plan requires parts, command (an argv array), and model; effort must be low, medium, high or xhigh",
    );
  for (const key of ["concurrency", "timeoutMs"] as const) {
    if (
      value[key] !== undefined &&
      (typeof value[key] !== "number" ||
        !Number.isSafeInteger(value[key]) ||
        value[key] < 1)
    )
      throw new UsageError(`${key} must be a positive integer`);
  }
  if (typeof value.timeoutMs === "number" && value.timeoutMs > 2 ** 31 - 1)
    throw new UsageError("timeoutMs must be below 2^31");
  for (const part of value.parts) {
    if (record(part))
      rejectUnknownKeys(part, ["id", "prompt", "ownedPaths"], "parallel part");
    if (
      !record(part) ||
      typeof part.id !== "string" ||
      typeof part.prompt !== "string" ||
      !part.prompt.trim() ||
      !Array.isArray(part.ownedPaths) ||
      part.ownedPaths.some((path) => typeof path !== "string")
    )
      throw new UsageError(
        "Each CLI part requires id, prompt and ownedPaths; the plan selects the command and model",
      );
  }
  const plan = value as unknown as ParallelPlan;
  try {
    validateOwnership(plan.parts);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  return plan;
}

function describe(report: ParallelReport): string {
  const lines = report.parts.map(
    (part) =>
      `${part.id}: ${part.status}${part.error ? ` — ${part.error}` : ""}`,
  );
  if (report.conflict)
    lines.push(
      `Merge conflict in ${report.conflict.partId}: ${report.conflict.files.join(", ")}`,
    );
  if (report.error) lines.push(report.error);
  lines.push(...report.cleanupErrors);
  return lines.join("\n");
}

export async function parallel(args: string[], ctx: Context): Promise<void> {
  const { positionals, values } = parse(args, {});
  if (positionals.length !== 1)
    throw new UsageError("cortex parallel takes one plan: <plan.json>");
  const text = await readFile(resolve(ctx.cwd, positionals[0]!), "utf8");
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new UsageError("Parallel plan must be valid JSON");
  }
  const plan = parsePlan(value);
  const effort = plan.effort ?? "high";
  const controller = new AbortController();
  const signals = ["SIGINT", "SIGTERM"] as const;
  let running: ReturnType<typeof runParallel> | undefined;
  let stopping = false;
  const handlers = signals.map((signal) => {
    const handler = async () => {
      if (stopping) return;
      stopping = true;
      controller.abort();
      killActiveAgents();
      await running?.catch(() => undefined);
      process.exit(128 + constants.signals[signal]);
    };
    process.on(signal, handler);
    return handler;
  });
  let report: ParallelReport;
  try {
    running = runParallel(plan.parts, {
      cwd: ctx.cwd,
      agents: [new CommandAgentAdapter({ command: plan.command })],
      route: {
        role: "implement",
        agent: "command",
        model: plan.model,
        effort,
        reason: "Explicit parallel plan",
        fallbacks: [],
      },
      env: { CORTEX_MODEL: plan.model, CORTEX_EFFORT: effort },
      concurrency: plan.concurrency,
      timeoutMs: plan.timeoutMs,
      signal: controller.signal,
    });
    report = await running;
    for (const error of report.cleanupErrors)
      ctx.stderr.write(`Cleanup: ${error}\n`);
    if (controller.signal.aborted) return;
  } finally {
    signals.forEach((signal, i) => process.off(signal, handlers[i]!));
  }
  emit(ctx, values.json, report, describe(report));
  if (report.status !== "merged")
    throw new CommandError(
      `Parallel run ${report.status}; see the part report`,
    );
}
