import { execFile } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { copyCodexAuth } from "./codex-auth.js";
import { OutputTail } from "./output.js";
import {
  activeAgents,
  killProcessGroup,
  startAgentProcess,
} from "./processes.js";
import {
  object,
  parseClaudeUsage,
  parseCodexUsage,
  type TokenUsage,
} from "./usage.js";

export interface RunOptions {
  prompt: string;
  cwd: string;
  model?: string;
  effort?: string;
  timeoutMs?: number;
  /** Overrides the adapter's environment (process.env by default). */
  env?: Readonly<NodeJS.ProcessEnv>;
}

export interface RunResult {
  /** Null for a signal, launch failure or an auth preparation failure. */
  exitCode: number | null;
  /** Absent when no valid token usage was reported. */
  usage?: TokenUsage;
  /** Tracked staged and unstaged paths under cwd, relative to cwd. */
  changedFiles: string[];
  stdoutTail: string;
  stderrTail: string;
  timedOut: boolean;
}

export interface AgentAdapter {
  readonly name: string;
  run(options: RunOptions): Promise<RunResult>;
}

export interface AdapterOptions {
  /** Override the binary, including absolute paths with spaces (useful in tests). */
  binary?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
}

const exec = promisify(execFile);
export const DEFAULT_TIMEOUT_MS = 300_000;

async function changedFiles(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<string[]> {
  try {
    const { stdout } = await exec(
      "git",
      ["diff", "--name-only", "-z", "--relative", "HEAD", "--", "."],
      {
        cwd,
        env,
        encoding: "utf8",
        timeout: 5000,
        maxBuffer: 4 * 1024 * 1024,
      },
    );
    return stdout.split("\0").filter(Boolean);
  } catch {
    // Also support an unborn repository. Outside Git there are no diff paths.
    const paths: string[] = [];
    for (const extra of [[], ["--cached"]]) {
      try {
        const { stdout } = await exec(
          "git",
          ["diff", ...extra, "--name-only", "-z", "--relative", "--", "."],
          {
            cwd,
            env,
            encoding: "utf8",
            timeout: 5000,
            maxBuffer: 4 * 1024 * 1024,
          },
        );
        paths.push(...stdout.split("\0").filter(Boolean));
      } catch {
        /* Not a Git workspace. */
      }
    }
    return [...new Set(paths)].sort();
  }
}

/** Bounded JSON records, separate from diagnostic tails, so early usage survives. */
class UsageReader {
  #pending = "";
  #document = "";
  #documentTooLarge = false;
  #discard = false;
  #usage?: TokenUsage;
  constructor(readonly kind: string) {}

  append(chunk: string): void {
    if (this.kind !== "codex" && !this.#documentTooLarge) {
      this.#document += chunk;
      if (this.#document.length > 4 * 1024 * 1024) {
        this.#document = "";
        this.#documentTooLarge = true;
      }
    }
    const pieces = chunk.split("\n");
    for (let i = 0; i < pieces.length; i++) {
      if (!this.#discard) {
        this.#pending += pieces[i];
        if (this.#pending.length > 4 * 1024 * 1024) {
          this.#pending = "";
          this.#discard = true;
        }
      }
      if (i < pieces.length - 1) {
        if (!this.#discard) this.#record(this.#pending);
        this.#pending = "";
        this.#discard = false;
      }
    }
  }

  #record(text: string): void {
    try {
      const event = object(JSON.parse(text));
      if (!event) return;
      let usage: TokenUsage;
      if (this.kind === "codex") {
        if (event.type !== "turn.completed") return;
        usage = parseCodexUsage(event.usage);
        if (
          usage.cachedTokens + usage.cacheWriteTokens > usage.inputTokens ||
          (usage.reasoningTokens ?? 0) > usage.outputTokens
        )
          return;
      } else {
        // Claude JSON is a result object; Cursor's JSON result can omit usage.
        if (event.type !== "result") return;
        usage = parseClaudeUsage(event.usage);
      }
      if (this.kind === "codex" && this.#usage) {
        for (const key of [
          "inputTokens",
          "outputTokens",
          "cachedTokens",
          "cacheWriteTokens",
          "reasoningTokens",
        ] as const)
          this.#usage[key] = (this.#usage[key] ?? 0) + (usage[key] ?? 0);
      } else this.#usage = usage;
    } catch {
      /* Ignore malformed or unreported records, never invent usage. */
    }
  }

  finish(): TokenUsage | undefined {
    if (!this.#discard) this.#record(this.#pending);
    if (this.#document) this.#record(this.#document);
    return this.#usage;
  }
}

class NativeAdapter implements AgentAdapter {
  readonly #env: Readonly<NodeJS.ProcessEnv>;
  constructor(
    readonly name: string,
    readonly binary: string,
    options: AdapterOptions,
    readonly kind = name,
  ) {
    this.#env = { ...(options.env ?? process.env) };
  }

  args(options: RunOptions): string[] {
    if (this.kind === "codex")
      return [
        "exec",
        "--json",
        "--ephemeral",
        ...(options.model ? ["-m", options.model] : []),
        ...(options.effort
          ? ["-c", `model_reasoning_effort=${options.effort}`]
          : []),
        "-",
      ];
    return [
      "-p",
      ...(options.model ? ["--model", options.model] : []),
      "--output-format",
      "json",
      ...(this.kind === "claude" && options.effort
        ? ["--effort", options.effort]
        : []),
    ];
  }

  async run(options: RunOptions): Promise<RunResult> {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    if (
      !Number.isSafeInteger(timeoutMs) ||
      timeoutMs < 1 ||
      timeoutMs > 2 ** 31 - 1
    )
      throw new RangeError("timeoutMs must be a positive integer below 2^31");
    const env = { ...this.#env, ...options.env };
    const stdout = new OutputTail();
    const stderr = new OutputTail();
    const reader = new UsageReader(this.kind);
    let home: string | undefined;
    let auth: Awaited<ReturnType<typeof copyCodexAuth>> | undefined;
    let exitCode: number | null = null;
    let timedOut = false;
    try {
      if (this.kind === "codex") {
        home = await mkdtemp(join(tmpdir(), "cortex-conductor-"));
        try {
          auth = await copyCodexAuth(home, env);
        } catch {
          throw new Error(
            "Cannot copy Codex auth.json; run 'codex login' with file-backed credentials",
          );
        }
      }
      const { child, closed, stdinError } = startAgentProcess(
        this.binary,
        this.args(options),
        {
          cwd: options.cwd,
          env: auth?.env ?? env,
          prompt: options.prompt,
        },
      );
      let termination: Promise<void> | undefined;
      const timer = setTimeout(() => {
        timedOut = true;
        killProcessGroup(child, "SIGTERM");
        // Descendants get the full grace period even if the parent exits first.
        termination = new Promise((done) =>
          setTimeout(() => {
            killProcessGroup(child);
            done();
          }, 2000),
        );
      }, timeoutMs);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        stdout.append(chunk);
        reader.append(chunk);
      });
      child.stderr.on("data", (chunk: Buffer) => stderr.append(chunk));
      try {
        const result = await closed;
        exitCode = result.error ? null : result.code;
        if (result.error) stderr.append("\nCannot start agent binary\n");
        else if (stdinError())
          stderr.append("\nCannot write prompt to agent stdin\n");
      } finally {
        clearTimeout(timer);
        if (termination) await termination;
        else killProcessGroup(child);
        activeAgents.delete(child);
      }
    } catch (error) {
      stderr.append(
        `\n${error instanceof Error ? error.message : "Cannot run agent"}\n`,
      );
    } finally {
      try {
        await auth?.preserve();
      } catch {
        stderr.append("\nCannot preserve refreshed Codex auth.json\n");
      }
      if (home) await rm(home, { recursive: true, force: true });
    }
    return {
      exitCode,
      usage: reader.finish(),
      changedFiles: await changedFiles(options.cwd, env),
      timedOut,
      stdoutTail: stdout.scrub(env, auth?.secrets),
      stderrTail: stderr.scrub(env, auth?.secrets),
    };
  }
}

export class ClaudeAgentAdapter extends NativeAdapter {
  constructor(options: AdapterOptions = {}) {
    super("claude", options.binary ?? "claude", options);
  }
}
export class CodexAgentAdapter extends NativeAdapter {
  constructor(options: AdapterOptions = {}) {
    super("codex", options.binary ?? "codex", options);
  }
}
export class CursorAgentAdapter extends NativeAdapter {
  constructor(options: AdapterOptions = {}) {
    super("cursor", options.binary ?? "cursor-agent", options);
  }
}

export interface CommandAdapterOptions extends Omit<AdapterOptions, "binary"> {
  /** Executable and argument template. Never interpreted by a shell. */
  command: readonly [string, ...string[]];
  name?: string;
}
export class CommandAgentAdapter extends NativeAdapter {
  readonly #template: readonly string[];
  constructor(options: CommandAdapterOptions) {
    const [binary, ...args] = options.command;
    if (!binary) throw new Error("A command executable is required");
    super(options.name ?? "command", binary, options, "command");
    this.#template = args;
  }
  override args(options: RunOptions): string[] {
    return this.#template.map((arg) =>
      arg.replace(
        /\{(prompt|cwd|model|effort)\}/g,
        (_, key: "prompt" | "cwd" | "model" | "effort") => options[key] ?? "",
      ),
    );
  }
}
