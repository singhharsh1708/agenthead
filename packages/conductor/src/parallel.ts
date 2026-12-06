import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, open, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { RoutingDecision } from "@agenthead/core";
import type { AgentAdapter, RunResult } from "./adapters.js";
import { owns, validateOwnership } from "./ownership.js";

export interface ParallelPart {
  id: string;
  prompt: string;
  ownedPaths: string[];
  /** An explicit per-part route, otherwise the run's default route is used. */
  route?: RoutingDecision;
}

export interface ParallelOptions {
  cwd: string;
  agents: readonly AgentAdapter[];
  route: RoutingDecision;
  concurrency?: number;
  timeoutMs?: number;
  env?: Readonly<NodeJS.ProcessEnv>;
  signal?: AbortSignal;
}

export interface ParallelPartResult {
  id: string;
  branch: string;
  /** The audited worker commit used for merging, independent of branch moves. */
  commit?: string;
  status: "pending" | "ready" | "failed" | "merged" | "conflict";
  changedFiles: string[];
  agentResult?: RunResult;
  error?: string;
}

export interface ParallelReport {
  status: "merged" | "failed" | "conflict";
  baseBranch: string;
  baseCommit: string;
  parts: ParallelPartResult[];
  merged: string[];
  conflict?: {
    partId: string;
    branch: string;
    files: string[];
    detail: string;
  };
  error?: string;
  cleanupErrors: string[];
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Git, rather than an adapter's self-report, is the authority on changed paths. */
async function git(cwd: string, ...args: string[]): Promise<string> {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")),
  );
  const child = spawn(
    "git",
    [
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "user.name=AgentHead Conductor",
      "-c",
      "user.email=conductor@agenthead.local",
      ...args,
    ],
    {
      cwd,
      env: { ...env, GIT_TERMINAL_PROMPT: "0" },
      // In particular, cleanup must survive a second terminal/process-group
      // signal while the CLI waits for Git to remove its worktrees and refs.
      // Windows children remain attached; tree termination uses taskkill /T.
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  return new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let failure: Error | undefined;
    for (const [stream, append] of [
      [child.stdout, (text: string) => (stdout += text)],
      [child.stderr, (text: string) => (stderr += text)],
    ] as const) {
      stream.setEncoding("utf8");
      stream.on("data", (text: string) => {
        if (failure) return;
        append(text);
        if (
          Buffer.byteLength(stdout) + Buffer.byteLength(stderr) >
          16 * 1024 * 1024
        ) {
          failure = new Error("Git output exceeded 16 MiB");
          child.kill();
        }
      });
    }
    child.once("error", (error) => (failure = error));
    child.once("close", (code, signal) => {
      if (failure) reject(failure);
      else if (code !== 0)
        reject(
          Object.assign(
            new Error(
              `git ${args.join(" ")} failed (${signal ?? code}): ${stderr.trim()}`,
            ),
            { code },
          ),
        );
      else resolve(stdout);
    });
  });
}

const paths = (output: string) => output.split("\0").filter(Boolean);

async function assertClean(cwd: string): Promise<void> {
  const gitDirectory = (
    await git(cwd, "rev-parse", "--absolute-git-dir")
  ).trim();
  if (
    [
      "MERGE_HEAD",
      "CHERRY_PICK_HEAD",
      "REVERT_HEAD",
      "rebase-merge",
      "rebase-apply",
      "sequencer",
    ].some((name) => existsSync(join(gitDirectory, name)))
  )
    throw new Error(
      "Parallel runs refuse an in-progress Git operation on the base",
    );
  if (
    (await git(cwd, "status", "--porcelain=v1", "--untracked-files=all")).trim()
  )
    throw new Error(
      "Parallel runs require a clean base worktree (including untracked files)",
    );
}

async function audit(
  cwd: string,
  base: string,
  branch: string,
): Promise<string[]> {
  if ((await git(cwd, "symbolic-ref", "--short", "HEAD")).trim() !== branch)
    throw new Error("Agent switched its worktree branch");
  await git(cwd, "merge-base", "--is-ancestor", base, "HEAD");
  const changed = new Set<string>();
  // Inspect every worker commit too, so a reverted out-of-scope edit is rejected.
  const commits = (await git(cwd, "rev-list", `${base}..HEAD`))
    .trim()
    .split("\n")
    .filter(Boolean);
  for (const commit of commits)
    for (const path of paths(
      await git(
        cwd,
        "diff-tree",
        "--root",
        "--no-commit-id",
        "--name-only",
        "--no-renames",
        "-r",
        "-m",
        "-z",
        commit,
      ),
    ))
      changed.add(path);
  for (const args of [
    ["diff", "--name-only", "--no-renames", "-z", "HEAD"],
    ["diff", "--cached", "--name-only", "--no-renames", "-z"],
    ["ls-files", "--others", "--exclude-standard", "-z"],
    ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"],
  ])
    for (const path of paths(await git(cwd, ...args))) changed.add(path);
  return [...changed].sort();
}

/**
 * Run independent workers from one snapshot; merge in plan order only after all
 * workers pass ownership checks. Adapter.run must settle after its process stops.
 * A worktree isolates Git state, not the agent's filesystem or process access.
 */
export async function runParallel(
  parts: readonly ParallelPart[],
  options: ParallelOptions,
): Promise<ParallelReport> {
  validateOwnership(parts);
  const concurrency = options.concurrency ?? 3;
  if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new Error("concurrency must be a positive integer");
  if (
    options.timeoutMs !== undefined &&
    (!Number.isSafeInteger(options.timeoutMs) ||
      options.timeoutMs < 1 ||
      options.timeoutMs > 2 ** 31 - 1)
  )
    throw new Error("timeoutMs must be a positive integer below 2^31");
  const adapters = new Map(
    options.agents.map((agent) => [agent.name.toLowerCase(), agent]),
  );
  if (adapters.size !== options.agents.length)
    throw new Error("Duplicate agent names");
  // Routing calls Claude Code "claude-code"; the native registry uses "claude".
  const adapterFor = (name: string) =>
    adapters.get(name.toLowerCase()) ??
    (name.toLowerCase() === "claude-code" ? adapters.get("claude") : undefined);
  for (const part of parts) {
    if (typeof part.prompt !== "string" || !part.prompt.trim())
      throw new Error(`Part ${part.id} needs a prompt`);
    const route = part.route ?? options.route;
    if (
      !route?.model?.trim() ||
      route.role !== "implement" ||
      !adapterFor(route.agent)
    )
      throw new Error(
        `Part ${part.id} needs an implement route with a model and a configured agent`,
      );
  }
  const cwd = (await git(options.cwd, "rev-parse", "--show-toplevel")).trim();
  const common = resolve(
    cwd,
    (await git(cwd, "rev-parse", "--git-common-dir")).trim(),
  );
  const lockPath = join(common, "agenthead-parallel.lock");
  const lock = await open(lockPath, "wx").catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST")
        throw new Error("Another parallel run holds the repository lock");
      throw error;
    },
  );
  let directory: string | undefined;
  let report: ParallelReport | undefined;
  const worktrees: string[] = [];
  try {
    await assertClean(cwd);
    const baseBranch = (
      await git(cwd, "symbolic-ref", "--short", "HEAD")
    ).trim();
    const baseCommit = (await git(cwd, "rev-parse", "HEAD")).trim();
    directory = await mkdtemp(join(tmpdir(), "agenthead-parallel-"));
    const runId = randomUUID();
    report = {
      status: "failed",
      baseBranch,
      baseCommit,
      parts: parts.map((part) => ({
        id: part.id,
        branch: `agenthead/parallel-${runId}/${part.id}`,
        status: "pending",
        changedFiles: [],
      })),
      merged: [],
      cleanupErrors: [],
    };
    const result = report;
    try {
      // Serialize Git's worktree administration; only agent execution is parallel.
      for (let i = 0; i < parts.length; i++) {
        options.signal?.throwIfAborted();
        const worktree = join(directory, parts[i]!.id);
        worktrees.push(worktree);
        await git(
          cwd,
          "worktree",
          "add",
          "-b",
          result.parts[i]!.branch,
          worktree,
          baseCommit,
        );
      }
      let next = 0;
      async function worker(): Promise<void> {
        while (next < parts.length) {
          const index = next++;
          const part = parts[index]!;
          const outcome = result.parts[index]!;
          const worktree = worktrees[index]!;
          const route = part.route ?? options.route;
          try {
            options.signal?.throwIfAborted();
            outcome.agentResult = await adapterFor(route.agent)!.run({
              role: "implement",
              cwd: worktree,
              prompt: `${part.prompt}\n\nFile ownership: only change these repository-relative paths:\n${part.ownedPaths.join("\n")}\nDo not switch branches or edit the base worktree.`,
              model: route.model,
              effort: route.effort,
              permissions: "workspace-write",
              timeoutMs: options.timeoutMs,
              env: options.env,
              signal: options.signal,
            });
            options.signal?.throwIfAborted();
            outcome.changedFiles = await audit(
              worktree,
              baseCommit,
              outcome.branch,
            );
            const outside = [
              ...new Set([
                ...outcome.changedFiles,
                ...outcome.agentResult.changedFiles,
              ]),
            ].filter((file) => !owns(part.ownedPaths, file));
            if (outside.length)
              throw new Error(
                `Part ${part.id} changed paths outside its ownership: ${outside.join(", ")}`,
              );
            if (outcome.agentResult.timedOut)
              throw new Error(
                `Agent for ${part.id} timed out: ${outcome.agentResult.stderrTail}`,
              );
            if (outcome.agentResult.exitCode !== 0)
              throw new Error(
                `Agent for ${part.id} ${outcome.agentResult.exitCode === null ? "could not start or was terminated" : `exited ${outcome.agentResult.exitCode}`}: ${outcome.agentResult.stderrTail}`,
              );
            await git(worktree, "add", "--all", "--force", "--", ".");
            if (await git(worktree, "diff", "--cached", "--name-only", "-z"))
              await git(worktree, "commit", "-m", `Conductor: ${part.id}`);
            outcome.commit = (await git(worktree, "rev-parse", "HEAD")).trim();
            outcome.status = "ready";
          } catch (error) {
            outcome.status = "failed";
            outcome.error = message(error);
          }
        }
      }
      await Promise.all(
        Array.from({ length: Math.min(concurrency, parts.length) }, () =>
          worker(),
        ),
      );
      if (result.parts.some((part) => part.status === "failed")) {
        result.error = "Worker failure; no branches were merged";
      } else {
        for (const part of result.parts) {
          options.signal?.throwIfAborted();
          await assertClean(cwd);
          if (
            (await git(cwd, "symbolic-ref", "--short", "HEAD")).trim() !==
            baseBranch
          )
            throw new Error("Base branch changed while workers ran");
          // Allow forward base commits made during execution; never merge into a reset base.
          await git(cwd, "merge-base", "--is-ancestor", baseCommit, "HEAD");
          try {
            await git(
              cwd,
              "merge",
              "--no-ff",
              "-m",
              `Merge ${part.branch}`,
              part.commit!,
            );
          } catch (error) {
            const files = paths(
              await git(cwd, "diff", "--name-only", "--diff-filter=U", "-z"),
            );
            // A conflict must leave the base usable, with earlier successful merges intact.
            part.status = files.length ? "conflict" : "failed";
            part.error = message(error);
            if (files.length) {
              result.status = "conflict";
              result.conflict = {
                partId: part.id,
                branch: part.branch,
                files,
                detail: message(error),
              };
            } else
              result.error = `Merge failed for ${part.id}: ${message(error)}`;
            if (
              files.length ||
              existsSync(
                join(
                  (await git(cwd, "rev-parse", "--absolute-git-dir")).trim(),
                  "MERGE_HEAD",
                ),
              )
            ) {
              await git(cwd, "merge", "--abort").catch((abortError) => {
                result.error = `Could not abort merge for ${part.id}: ${message(abortError)}`;
                result.status = "failed";
              });
            }
            break;
          }
          part.status = "merged";
          result.merged.push(part.id);
        }
        if (result.merged.length === parts.length) result.status = "merged";
      }
    } catch (error) {
      result.error = message(error);
    }
  } finally {
    const cleanupErrors: string[] = [];
    for (const worktree of worktrees) {
      try {
        await git(cwd, "worktree", "remove", "--force", "--force", worktree);
      } catch {
        try {
          await git(cwd, "worktree", "prune", "--expire", "now");
          await git(cwd, "worktree", "remove", "--force", "--force", worktree);
        } catch (error) {
          cleanupErrors.push(`Remove ${worktree}: ${message(error)}`);
        }
      }
    }
    if (directory)
      await rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 10,
      }).catch((error) => cleanupErrors.push(message(error)));
    await git(cwd, "worktree", "prune", "--expire", "now").catch((error) =>
      cleanupErrors.push(`Prune worktrees: ${message(error)}`),
    );
    // Retain only commits needing recovery, including when a later merge failed.
    if (report)
      for (const part of report.parts) {
        try {
          const tip = (
            await git(
              cwd,
              "for-each-ref",
              "--format=%(objectname)",
              `refs/heads/${part.branch}`,
            )
          ).trim();
          if (tip) {
            const merged =
              report.status === "merged" ||
              tip === report.baseCommit ||
              (await git(cwd, "merge-base", "--is-ancestor", tip, "HEAD").then(
                () => true,
                (error: unknown) => {
                  if ((error as { code?: number }).code === 1) return false;
                  throw error;
                },
              ));
            if (merged) await git(cwd, "branch", "-D", part.branch);
          }
        } catch (error) {
          cleanupErrors.push(message(error));
        }
      }
    await lock.close().catch((error) => cleanupErrors.push(message(error)));
    await rm(lockPath, { force: true }).catch((error) =>
      cleanupErrors.push(message(error)),
    );
    if (report) {
      report.cleanupErrors = cleanupErrors;
      if (cleanupErrors.length) {
        report.status = "failed";
        report.error = "Cleanup failed; see cleanupErrors";
      }
    }
  }
  return report!;
}
