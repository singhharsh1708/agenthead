import { SecretFilter } from "@agenthead/core";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import {
  copyFixWorkspace,
  copyTaskWorkspace,
  materializeRepo,
  RepoCache,
  scoringDirectory,
} from "./repo.js";
import {
  checkWorkspaceReport,
  renderCheckLogs,
  type CheckReport,
  DEFAULT_CHECK_TIMEOUT_MS,
  type CheckOutcome,
  type Task,
} from "./tasks.js";

export interface ValidationResult {
  taskId: string;
  base?: CheckOutcome;
  fix?: CheckOutcome;
  valid: boolean;
  baseCheck?: CheckReport;
  fixCheck?: CheckReport;
  checkWallTimeMs: number;
  error?: string;
}

/** Every repo task must fail on base+tests and pass on fix+the same tests. */
export async function validateTasks(
  tasks: readonly Task[],
  options: {
    cacheDir?: string;
    checkTimeoutMs?: number;
    onTaskComplete?: (result: ValidationResult) => void;
  } = {},
): Promise<ValidationResult[]> {
  const cache = await RepoCache.create(options.cacheDir);
  try {
    const results: ValidationResult[] = [];
    for (const task of tasks) {
      if (!task.repo) continue;
      const root = await scoringDirectory(cache.root);
      const result: ValidationResult = {
        taskId: task.id,
        valid: false,
        checkWallTimeMs: 0,
      };
      try {
        const resolved = {
          ...task,
          materialized: await materializeRepo(task, cache),
        };
        const base = join(root, "base");
        const fix = join(root, "fix");
        await copyTaskWorkspace(resolved, base);
        await copyFixWorkspace(resolved, cache, fix);
        const timeout =
          task.checkTimeoutMs ??
          options.checkTimeoutMs ??
          DEFAULT_CHECK_TIMEOUT_MS;
        result.baseCheck = await checkWorkspaceReport(resolved, base, timeout);
        result.base = result.baseCheck.outcome;
        result.checkWallTimeMs += result.baseCheck.wallTimeMs;
        result.fixCheck = await checkWorkspaceReport(resolved, fix, timeout);
        result.fix = result.fixCheck.outcome;
        result.checkWallTimeMs += result.fixCheck.wallTimeMs;
        result.valid = result.base === "failed" && result.fix === "passed";
      } catch (error) {
        result.error = new SecretFilter().redact(
          error instanceof Error ? error.message : String(error),
        );
      } finally {
        await rm(root, { recursive: true, force: true, maxRetries: 10 });
      }
      results.push(result);
      options.onTaskComplete?.(result);
    }
    return results;
  } finally {
    await cache.close();
  }
}

export function renderValidation(results: readonly ValidationResult[]): string {
  const cell = (text: string) =>
    text.replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
  return [
    "| Task | Base + tests | Fix + tests | Valid | Check ms | Error |",
    "| --- | --- | --- | --- | ---: | --- |",
    ...results.map(
      (r) =>
        `| ${cell(r.taskId)} | ${r.base ?? "n/a"} | ${r.fix ?? "n/a"} | ${r.valid ? "yes" : "no"} | ${Math.round(r.checkWallTimeMs)} | ${cell(r.error ?? "")} |`,
    ),
    "",
    ...results.flatMap((r) => [
      ...(r.baseCheck
        ? renderCheckLogs(`Task ${cell(r.taskId)} — base`, r.baseCheck)
        : []),
      ...(r.fixCheck
        ? renderCheckLogs(`Task ${cell(r.taskId)} — fix`, r.fixCheck)
        : []),
    ]),
  ].join("\n");
}
