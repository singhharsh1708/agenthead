import { access, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import {
  copyCodexAuth,
  executable,
  object,
  parseCodexUsage,
  startAgentProcess,
  scrubOutputTail,
} from "@agenthead/conductor";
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
  /** Defaults to process.env, including AGENTHEAD_BENCH_CODEX_BIN and CODEX_HOME. */
  env?: Readonly<NodeJS.ProcessEnv>;
}

function parseUsage(value: unknown): CompleteUsage {
  return { ...parseCodexUsage(value), unreportedCost: 0 };
}

const loginMessage =
  "Codex authentication failed; run 'codex login' with file-backed credentials before benchmarking";
const authError =
  /refresh token (?:was already used|has been used|expired|is invalid)|\b401\b|\bunauthori[sz]ed\b|not logged in|please (?:log|sign) in/i;
const stderrLimit = 4096;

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
    let auth: Awaited<ReturnType<typeof copyCodexAuth>>;
    try {
      auth = await copyCodexAuth(home, {
        ...this.#env,
        CODEX_HOME: this.#env.CODEX_HOME || join(homedir(), ".codex"),
      });
    } catch {
      throw new StopRunError(
        `Cannot copy file-backed Codex auth.json into the isolated attempt. ${loginMessage}`,
      );
    }
    const { env, secrets } = auth;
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
    if (
      context.configuration === "agenthead" &&
      context.config.mcpMode !== "prepended"
    ) {
      const command = executable(
        this.#env.AGENTHEAD_BENCH_MCP_BIN || "agenthead-mcp",
      );
      args.push(
        "-c",
        `mcp_servers.agenthead.command=${JSON.stringify(command)}`,
        "-c",
        `mcp_servers.agenthead.args=${JSON.stringify([dirname(context.workspace)])}`,
      );
    }
    args.push("-");
    const { child, closed, stdinError } = startAgentProcess(
      this.#env.AGENTHEAD_BENCH_CODEX_BIN || "codex",
      args,
      {
        cwd: context.workspace,
        env,
        prompt:
          context.configuration === "agenthead" &&
          context.config.mcpMode === "tools"
            ? renderTaskPrompt(
                `${task.prompt}\n\nUse AgentHead pack with the task above${context.config.contextBudget === "adaptive" ? "" : ` and budget ${context.config.contextBudget}`} to fetch context. Follow next_cursor pages and recover handles as needed.`,
                { ...context, pack: undefined },
              )
            : renderTaskPrompt(task.prompt, context),
      },
    );
    let stderr = Buffer.alloc(0);
    let truncated = false;
    let authenticationFailed = false;
    let authSuffix = "";
    child.stderr!.setEncoding("utf8");
    child.stderr!.on("data", (chunk: string) => {
      const text = authSuffix + chunk;
      authenticationFailed ||= authError.test(text);
      authSuffix = text.slice(-16);
      const bytes = Buffer.concat([stderr, Buffer.from(chunk)]);
      truncated ||= bytes.length > stderrLimit;
      stderr = bytes.subarray(-stderrLimit);
    });
    let timedOut = false;
    let termination: Promise<void> | undefined;
    const timeout = context.config.attemptTimeoutMs ?? CODEX_DEFAULT_TIMEOUT_MS;
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(child, "SIGTERM");
      termination = new Promise((done) => {
        setTimeout(() => {
          killProcessGroup(child);
          done();
        }, 2000);
      });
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
        const providerError = event.error ?? event.message;
        if (providerError !== undefined)
          authenticationFailed ||= authError.test(
            JSON.stringify(providerError),
          );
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
            if (!timedOut) killProcessGroup(child);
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
      if (result.error)
        throw new StopRunError(
          "Cannot start the Codex binary; check AGENTHEAD_BENCH_CODEX_BIN",
        );
      if (!stoppedOnPass && result.code !== 0)
        throw new Error(
          `Codex exited unsuccessfully (code ${result.code ?? "signal"})`,
        );
      if (!stoppedOnPass && stdinError())
        throw new Error("Cannot write the Codex prompt to stdin");
      if (!completed)
        throw new Error("Codex exited without turn.completed usage");
      if (pending)
        throw new Error("Codex exited before its final turn completed");
    } catch (error) {
      failure = error;
    } finally {
      clearTimeout(timer);
      lines.close();
      // A timeout gets its full grace period, even if Codex exits before another
      // process in the group. Other cleanup paths retain immediate termination.
      if (termination) await termination;
      else killProcessGroup(child);
      await closed;
      activeAgents.delete(child);
      try {
        await auth.preserve();
      } catch {
        failure = new StopRunError(
          `Cannot preserve refreshed Codex auth.json. ${loginMessage}`,
        );
      }
    }
    if (timedOut && !(failure instanceof StopRunError))
      failure = new AgentTimeoutError(
        `Codex attempt exceeded ${timeout} ms wall-time limit`,
      );
    if (pending || !completed) unknownRequest();
    // Preserve every reported turn even on timeout, bad usage or a failed exit.
    const result = await context.finish(usage);
    if (failure) {
      if (authenticationFailed && !(failure instanceof StopRunError))
        failure = new StopRunError(loginMessage);
      const tail = scrubOutputTail(stderr, truncated, this.#env, secrets);
      if (failure instanceof Error && tail.trim())
        failure.message += `\nCodex stderr (last ${stderrLimit} bytes, scrubbed):\n${tail.trim()}`;
      throw failure;
    }
    return result;
  }
}
