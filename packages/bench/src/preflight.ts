import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cp, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentAdapter, VerifierSandbox } from "@agenthead/conductor";
import { nativeClaude } from "./routed.js";

export interface PreflightOptions {
  sandbox: VerifierSandbox;
  /** Paths the real run denies; the preflight uses the same settings. */
  denyPaths?: readonly string[];
  /**
   * The run-in-image wrapper the agents will be given (`swebench exec-check
   * --out-dir` writes one). The call then runs `git rev-parse HEAD` through it,
   * with Bash limited to that wrapper as in the run, and must report the commit.
   * Needs the sandbox off.
   */
  execWrapper?: string;
  /**
   * With execWrapper: the kept instance's checkout (`exec-check --keep` records
   * it next to the wrapper). The call runs in a copy of it, because the wrapper
   * applies the diff between its working directory and the instance's base
   * export: any other directory yields a huge, invalid patch.
   */
  execWorkspace?: string;
  /** A cheap model: the call only runs `cat` or the wrapper. */
  model?: string;
  timeoutMs?: number;
  /** Replaces the Claude adapter, so tests need no CLI. */
  adapter?: AgentAdapter;
}

export interface PreflightOutcome {
  ok: boolean;
  message: string;
}

/**
 * One small paid call (a cheap model, a few turns) that makes the verifier run a
 * shell command with the verifier's exact settings, before a run spends real
 * money on verdicts a broken sandbox would turn into BLOCK. The command reads a
 * random token from a file, so a model that only claims to have run it fails too.
 */
export async function verifierPreflight(
  options: PreflightOptions,
): Promise<PreflightOutcome> {
  const directory = await mkdtemp(join(tmpdir(), "agenthead-preflight-"));
  try {
    const token = `preflight-${randomUUID()}`;
    if (options.execWrapper && !options.execWorkspace)
      throw new Error(
        "The exec wrapper preflight needs the kept instance's checkout (execWorkspace)",
      );
    if (options.execWorkspace)
      await cp(options.execWorkspace, directory, {
        recursive: true,
        verbatimSymlinks: true,
      });
    else await writeFile(join(directory, "probe.txt"), `${token}\n`);
    try {
      execFileSync("git", ["init", "--quiet", "--template="], {
        cwd: directory,
        stdio: "ignore",
      });
    } catch {
      /* the adapter copes with a non-Git directory */
    }
    if (options.execWrapper && options.sandbox !== "off")
      throw new Error(
        "The exec wrapper preflight needs the verifier sandbox off: Claude Code's sandbox cannot reach Docker",
      );
    const adapter =
      options.adapter ?? nativeClaude(() => options.denyPaths ?? []);
    const result = await adapter.run({
      role: "verify",
      allowBash: true,
      permissions: "workspace-write",
      verifierSandbox: options.sandbox,
      ...(options.execWrapper
        ? { bashAllow: [`${options.execWrapper} *`] }
        : {}),
      cwd: directory,
      model: options.model ?? "claude-haiku-5-5",
      effort: "low",
      timeoutMs: options.timeoutMs ?? 120_000,
      env: {
        AGENTHEAD_BENCH_STORE: directory,
        AGENTHEAD_BENCH_CONTEXT: "baseline",
      },
      prompt: options.execWrapper
        ? `Use the Bash tool to run exactly this command: ${options.execWrapper} git rev-parse HEAD\nThen reply with the command's output and nothing else. If the command fails, reply with its exact error text.`
        : `Use the Bash tool to run exactly this command: cat probe.txt\nThen reply with the command's output and nothing else. If the command fails, reply with its exact error text.`,
    });
    const label = `verifier sandbox ${options.sandbox}${options.execWrapper ? ", Bash limited to the exec wrapper" : ""}`;
    // The wrapper's reply is a commit hash no model can guess.
    if (
      result.exitCode === 0 &&
      (options.execWrapper
        ? /\b[0-9a-f]{40}\b/.test(result.finalMessage)
        : result.finalMessage.includes(token))
    )
      return { ok: true, message: `Verifier preflight passed (${label}).` };
    const detail = [result.finalMessage, result.stderrTail]
      .map((text) => text.trim().replace(/\s+/g, " ").slice(0, 400))
      .filter(Boolean)
      .join(" | ");
    return {
      ok: false,
      message: `Verifier preflight failed (${label}): the verifier could not run a shell command${result.timedOut ? " (timed out)" : ""}. ${detail}`,
    };
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
}
