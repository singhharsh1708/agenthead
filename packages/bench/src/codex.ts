import { spawn } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { renderTaskPrompt } from "./agent-context.js";
import {
  CODEX_DEFAULT_TIMEOUT_MS,
  validateCodexConfig,
} from "./codex-config.js";
import { calculateCost, type CompleteUsage, type Usage } from "./pricing.js";
import { activeAgents, killProcessGroup } from "./processes.js";
import {
  AgentTimeoutError,
  StopRunError,
  type AgentAdapter,
  type AttemptContext,
} from "./runner.js";

export {
  CODEX_MAX_ATTEMPTS,
  CODEX_DEFAULT_TIMEOUT_MS,
  CODEX_MAX_TIMEOUT_MS,
} from "./codex-config.js";

export interface CodexAgentOptions {
  /** Defaults to process.env, including CORTEX_BENCH_CODEX_BIN and CODEX_HOME. */
  env?: Readonly<NodeJS.ProcessEnv>;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function tokens(
  usage: Record<string, unknown>,
  name: string,
  optional = false,
): number {
  const count = usage[name] ?? (optional ? 0 : undefined);
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    throw new Error("Codex reported invalid token usage");
  return count;
}

/** Codex's input includes cache subsets; reasoning is already part of output. */
function parseUsage(value: unknown): CompleteUsage {
  const usage = object(value);
  if (!usage) throw new Error("Codex turn.completed did not report usage");
  return {
    inputTokens: tokens(usage, "input_tokens"),
    cachedTokens: tokens(usage, "cached_input_tokens", true),
    cacheWriteTokens: tokens(usage, "cache_write_input_tokens", true),
    outputTokens: tokens(usage, "output_tokens"),
    reasoningTokens: tokens(usage, "reasoning_output_tokens", true),
    unreportedCost: 0,
  };
}

/** Resolve configured paths before changing cwd; bare commands use PATH. */
function executable(value: string): string {
  return /[/\\]/.test(value) ? resolve(value) : value;
}

/**
 * Runs a fresh Codex CLI session. No user config, skills, sessions or MCP
 * registrations are copied: only the file-backed login is reused.
 */
export class CodexAgentAdapter implements AgentAdapter {
  readonly name = "codex";
  readonly #env: Readonly<NodeJS.ProcessEnv>;

  constructor({ env = process.env }: CodexAgentOptions = {}) {
    this.#env = { ...env };
  }

  async run(
    task: Readonly<{ id: string; group: string; prompt: string }>,
    context: AttemptContext,
  ): Promise<Usage> {
    validateCodexConfig(context.config);
    if (context.config.runBudget !== undefined)
      throw new StopRunError(
        "Codex cannot enforce a hard USD budget; use maxAttempts and attemptTimeoutMs",
      );
    if (context.config.editTool || context.config.prefixCache)
      throw new StopRunError(
        "editTool and prefixCache apply only to the Claude loop",
      );
    // Project config could register additional MCP servers, defeating baseline.
    if (
      await access(join(context.workspace, ".codex")).then(
        () => true,
        () => false,
      )
    )
      throw new StopRunError(
        "Codex benchmark fixtures must not contain .codex configuration",
      );

    const home = join(dirname(context.workspace), "codex-home");
    await mkdir(home, { mode: 0o700 });
    const source = join(
      this.#env.CODEX_HOME || join(homedir(), ".codex"),
      "auth.json",
    );
    try {
      const auth = await readFile(source);
      await writeFile(join(home, "auth.json"), auth, {
        mode: 0o600,
        flag: "wx",
      });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT")
        throw new StopRunError(
          "Cannot copy Codex login into the isolated attempt; run codex login first",
        );
    }
    const env: NodeJS.ProcessEnv = { ...this.#env, CODEX_HOME: home };
    // Use the existing Codex login, never accidentally switch to API-key billing.
    for (const name of [
      "OPENAI_API_KEY",
      "CODEX_API_KEY",
      "ANTHROPIC_API_KEY",
      "PWD",
      "OLDPWD",
      "INIT_CWD",
      "_",
    ])
      delete env[name];
    const args = [
      "exec",
      "--json",
      "--ephemeral",
      "--skip-git-repo-check",
      "-s",
      context.config.permissions,
      "-m",
      context.config.model,
      "-c",
      `model_reasoning_effort=${context.config.effort}`,
    ];
    if (context.configuration === "cortex") {
      const command = executable(
        this.#env.CORTEX_BENCH_MCP_BIN || "cortex-mcp",
      );
      args.push(
        "-c",
        `mcp_servers.cortex.command=${JSON.stringify(command)}`,
        "-c",
        `mcp_servers.cortex.args=${JSON.stringify([context.workspace])}`,
      );
    }
    args.push(renderTaskPrompt(task.prompt, context));
    const child = spawn(
      executable(this.#env.CORTEX_BENCH_CODEX_BIN || "codex"),
      args,
      {
        cwd: context.workspace,
        env,
        stdio: ["ignore", "pipe", "ignore"],
        detached: true,
      },
    );
    activeAgents.add(child);
    const closed = new Promise<{ code: number | null; error?: Error }>(
      (done) => {
        child.once("error", (error) => done({ code: null, error }));
        child.once("close", (code) => done({ code }));
      },
    );
    let timedOut = false;
    const timeout = context.config.attemptTimeoutMs ?? CODEX_DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child);
    }, timeout);
    const usage: CompleteUsage = {
      inputTokens: 0,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      unreportedCost: 0,
    };
    let turn = 0;
    let pending = false;
    let completed = 0;
    let stoppedOnPass = false;
    let failure: unknown;
    const unknownRequest = () => {
      context.recordRequest({
        turn: turn || 1,
        usageReported: false,
        inputTokens: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 0,
        reasoningTokens: 0,
        unreportedCost: 0,
      });
      pending = false;
    };
    const lines = createInterface({
      input: child.stdout!,
      crlfDelay: Infinity,
    });
    try {
      for await (const line of lines) {
        let event: Record<string, unknown> | undefined;
        try {
          event = object(JSON.parse(line));
        } catch {
          continue;
        }
        if (!event) continue;
        if (event.type === "turn.started") {
          if (!pending) turn++;
          pending = true;
        } else if (event.type === "turn.completed") {
          if (!pending) turn++;
          pending = true;
          const request = parseUsage(event.usage);
          // Validates cache and reasoning subsets as well as numeric bounds.
          calculateCost(request, context.config.rates);
          context.recordRequest({ ...request, turn, usageReported: true });
          pending = false;
          completed++;
          usage.inputTokens += request.inputTokens;
          usage.cachedTokens += request.cachedTokens;
          usage.cacheWriteTokens += request.cacheWriteTokens;
          usage.outputTokens += request.outputTokens;
          usage.reasoningTokens! += request.reasoningTokens!;
          if (
            context.config.stopOnPass &&
            (await context.runCheck()) === "passed"
          ) {
            stoppedOnPass = true;
            killProcessGroup(child);
            break;
          }
        } else if (event.type === "turn.failed" || event.type === "error") {
          if (!pending) turn++;
          pending = true;
          // Provider errors can contain credentials or prompt text. Keep a fixed message.
          throw new Error(
            "Codex reported a failed turn; check the login and model configuration",
          );
        }
      }
      const result = await closed;
      if (timedOut)
        throw new AgentTimeoutError(
          `Codex attempt exceeded ${timeout} ms wall-time limit`,
        );
      if (result.error)
        throw new StopRunError(
          "Cannot start the Codex binary; check CORTEX_BENCH_CODEX_BIN",
        );
      if (!stoppedOnPass && result.code !== 0)
        throw new Error(
          `Codex exited unsuccessfully (code ${result.code ?? "signal"})`,
        );
      if (!completed)
        throw new Error("Codex exited without turn.completed usage");
      if (pending)
        throw new Error("Codex exited before its final turn completed");
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timer);
      lines.close();
      killProcessGroup(child);
      await closed;
      activeAgents.delete(child);
    }
    if (pending || !completed) unknownRequest();
    // Preserve every reported turn even on timeout, bad usage or a failed exit.
    const result = await context.finish(usage);
    if (failure) throw failure;
    return result;
  }
}
