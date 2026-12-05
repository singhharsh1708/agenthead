import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  copyFixWorkspace,
  copyTaskWorkspace,
  materializeRepo,
  RepoCache,
} from "./repo.js";
import {
  checkWorkspace,
  DEFAULT_CHECK_TIMEOUT_MS,
  type CheckOutcome,
  type Task,
} from "./tasks.js";

export interface ValidationResult {
  taskId: string;
  base?: CheckOutcome;
  fix?: CheckOutcome;
  valid: boolean;
  error?: string;
}

/** Every repo task must fail on base+tests and pass on fix+the same tests. */
export async function validateTasks(
  tasks: readonly Task[],
  options: { cacheDir?: string; checkTimeoutMs?: number } = {},
): Promise<ValidationResult[]> {
  const cache = await RepoCache.create(options.cacheDir);
  try {
    const results: ValidationResult[] = [];
    for (const task of tasks) {
      if (!task.repo) continue;
      const root = await mkdtemp(join(tmpdir(), "agenthead-validate-"));
      const result: ValidationResult = { taskId: task.id, valid: false };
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
        result.base = await checkWorkspace(resolved, base, timeout);
        result.fix = await checkWorkspace(resolved, fix, timeout);
        result.valid = result.base === "failed" && result.fix === "passed";
      } catch (error) {
        result.error = error instanceof Error ? error.message : String(error);
      } finally {
        await rm(root, { recursive: true, force: true });
      }
      results.push(result);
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
    "| Task | Base + tests | Fix + tests | Valid | Error |",
    "| --- | --- | --- | --- | --- |",
    ...results.map(
      (r) =>
        `| ${cell(r.taskId)} | ${r.base ?? "n/a"} | ${r.fix ?? "n/a"} | ${r.valid ? "yes" : "no"} | ${cell(r.error ?? "")} |`,
    ),
    "",
  ].join("\n");
}
