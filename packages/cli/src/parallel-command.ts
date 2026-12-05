import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import {
  createCommandAgent,
  runParallel,
  validateOwnership,
  type ParallelPart,
  type ParallelReport,
} from "@atelyohq/cortex-conductor";
import {
  CommandError,
  UsageError,
  emit,
  parse,
  type Context,
} from "./context.js";

interface ParallelPlan {
  parts: ParallelPart[];
  command: string[];
  model: string;
  effort?: string;
  concurrency?: number;
  timeoutMs?: number;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parsePlan(value: unknown): ParallelPlan {
  if (
    !record(value) ||
    !Array.isArray(value.parts) ||
    !Array.isArray(value.command) ||
    value.command.length === 0 ||
    value.command.some((arg) => typeof arg !== "string") ||
    !value.command[0] ||
    typeof value.model !== "string" ||
    !value.model.trim() ||
    (value.effort !== undefined && typeof value.effort !== "string")
  )
    throw new UsageError(
      "Parallel plan requires parts, command (an argv array), and model",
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
  for (const part of value.parts) {
    if (
      !record(part) ||
      typeof part.id !== "string" ||
      typeof part.prompt !== "string" ||
      !part.prompt.trim() ||
      !Array.isArray(part.ownedPaths) ||
      part.ownedPaths.some((path) => typeof path !== "string") ||
      part.route !== undefined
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
  const report = await runParallel(plan.parts, {
    cwd: ctx.cwd,
    agents: [createCommandAgent(plan.command)],
    route: {
      role: "implement",
      agent: "command",
      model: plan.model,
      effort: plan.effort,
      reason: "Explicit parallel plan",
    },
    concurrency: plan.concurrency,
    timeoutMs: plan.timeoutMs,
  });
  emit(ctx, values.json, report, describe(report));
  if (report.status !== "merged")
    throw new CommandError(
      `Parallel run ${report.status}; see the part report`,
    );
}
