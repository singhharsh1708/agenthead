import type { RoutingRole } from "@agenthead/core";
import { agentLaunch } from "./windows-launch.js";
import { execFile } from "node:child_process";
import { open, readdir, stat } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { readCodexCredentials } from "./codex-auth.js";
import {
  FINAL_MESSAGE_BYTES,
  messagePrefix,
  OutputTail,
  scrubFinalMessage,
} from "./output.js";
import {
  activeAgents,
  killProcessGroup,
  startAgentProcess,
} from "./processes.js";
import {
  differenceUsage,
  object,
  parseClaudeUsage,
  parseCodexUsage,
  type SessionReport,
  type TokenUsage,
} from "./usage.js";

export interface AgentProcessEvent {
  phase: "started" | "finished";
  binary: string;
  argv: readonly string[];
  exitCode?: number | null;
}

export type VerifierSandbox = "on" | "off";

/**
 * A CLI session a later call can resume: its id, and what the CLI reported for
 * it so far, so the next call's usage can be told apart from the earlier ones.
 */
export interface SessionHandle extends Partial<SessionReport> {
  id: string;
}

/** Session ids go onto a command line: letters, digits, dot, dash, underscore only, never starting with a dash. */
const RESUME_EVENT_KEYS = [
  "type",
  "subtype",
  "is_error",
  "stop_reason",
  "num_turns",
  "duration_ms",
  "duration_api_ms",
  "session_id",
  "total_cost_usd",
  "usage",
  "modelUsage",
  "subagent_stats",
] as const;

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export interface RunOptions {
  prompt: string;
  role?: RoutingRole;
  cwd: string;
  /** Optional audit hook for the actual native executable and argv. */
  onProcess?: (event: AgentProcessEvent) => void;
  model?: string;
  effort?: string;
  /** CLI-specific controls; Bash approval is separate for Claude verification. */
  permissions?: "read-only" | "workspace-write";
  /** Request sandboxed Bash in a disposable verification workspace; fail closed. */
  allowBash?: boolean;
  /**
   * Claude only, with allowBash. "on" (the default) runs the verifier's Bash in
   * Claude Code's sandbox and fails closed. "off" runs it unsandboxed with Bash
   * pre-approved: only for a disposable machine (an ephemeral CI runner) where
   * the sandbox cannot start. Permission deny rules still apply either way.
   */
  verifierSandbox?: VerifierSandbox;
  /**
   * With verifierSandbox "off": Claude Code Bash rule patterns (what goes inside
   * `Bash(...)`, for example `/path/to/helper *`) that are the only commands
   * pre-approved. Other commands are refused, except Claude Code's built-in
   * read-only ones (ls, cat, grep, git diff, ...), which need no approval.
   * Absent: every Bash command is approved. Rules match command text; they are
   * not a sandbox.
   */
  bashAllow?: readonly string[];
  timeoutMs?: number;
  /**
   * Codex only: keep the CLI's session log (drops --ephemeral), so a call that
   * ends before it reports usage can still be read from the log. The log goes
   * under env.CODEX_HOME; the caller must give it a home of its own and delete it.
   */
  recordSession?: boolean;
  /** Overrides the adapter's environment (process.env by default). */
  env?: Readonly<NodeJS.ProcessEnv>;
  signal?: AbortSignal;
  /**
   * Claude only: keep the CLI's session on disk (drops --no-session-persistence)
   * so a later call can resume it. The result carries its handle.
   */
  keepSession?: boolean;
  /**
   * Claude only: continue this session by id (`--resume <id>`, never `--last`),
   * with the prompt as the next message. The result's usage is this call's own,
   * differenced against the handle's last report. The caller must run it in the
   * session's own cwd, with the same adapter, model and permissions.
   */
  resume?: SessionHandle;
}

export interface RunResult {
  /** Null for a signal or launch failure. */
  exitCode: number | null;
  /** Absent when no valid token usage was reported. */
  usage?: TokenUsage;
  /** "session-log" when usage was read from the CLI's log; absent means the CLI reported it. */
  usageSource?: "session-log";
  /** Model turns, when the CLI reports them (Claude's num_turns). */
  turns?: number;
  /**
   * The session after this call, when the CLI reported its id and usage and
   * keepSession or resume was asked: what a later call resumes.
   */
  session?: SessionHandle;
  /** A resume was asked and the CLI continued that same session. */
  resumed?: boolean;
  /** `usage` is a resumed call's report minus the session's earlier one. */
  usageDifferenced?: true;
  /** This call's USD, the session's `total_cost_usd` now minus the previous one. */
  costUsd?: number;
  /**
   * A resumed call's result event as the CLI printed it, without the reply
   * text, so a run can keep one and show its shape (usage, modelUsage, cost).
   */
  resumeEvent?: Record<string, unknown>;
  /** `usage` may understate what the call used (see differenceUsage). */
  usageLowerBound?: true;
  /** Paths whose Git status changed during the run, relative to cwd. */
  changedFiles: string[];
  /** Final assistant text (stdout fallback), capped at 256 KiB with a marker. */
  finalMessage: string;
  stdoutTail: string;
  stderrTail: string;
  timedOut: boolean;
}

export interface AgentAdapter {
  readonly name: string;
  readonly roles?: readonly RoutingRole[];
  /**
   * The adapter can resume a session: it takes RunOptions.resume and
   * keepSession and returns RunResult.session. Absent means it cannot, and a
   * caller asking for reuse starts a fresh call and says so.
   */
  readonly resumable?: boolean;
  run(options: RunOptions): Promise<RunResult>;
}

export interface AdapterOptions {
  /** Override the binary, including absolute paths with spaces (useful in tests). */
  binary?: string;
  env?: Readonly<NodeJS.ProcessEnv>;
}

const exec = promisify(execFile);
export const DEFAULT_TIMEOUT_MS = 300_000;

// Confirmed against Claude Code 2.1.328's installed settings schema and
// https://code.claude.com/docs/en/settings-reference#sandbox.
// Exclude user/project/local settings: their arrays otherwise merge, potentially
// adding writable directories, excluded commands, or network destinations.
const claudeVerifySettings = JSON.stringify({
  sandbox: {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: { disabled: false },
    network: { allowedDomains: [], strictAllowlist: true },
  },
});
const claudeVerifySettingsArgs = [
  "--setting-sources",
  "",
  "--settings",
  claudeVerifySettings,
];
/**
 * Commands that reach out over the network or start containers, denied when the
 * sandbox is off. With a bashAllow list the allow list is what limits Bash and
 * these only say so explicitly; without one they are all that does. A deny rule
 * matches the command text, so it misses `/usr/bin/curl` and `sh -c 'curl ...'`.
 */
export const UNSANDBOXED_BASH_DENY = [
  "curl",
  "wget",
  "pip",
  "pip3",
  "uv",
  "docker",
  "podman",
  "nc",
  "ssh",
  "scp",
  "git fetch",
  "git pull",
  "git clone",
  "git push",
  "git ls-remote",
].map((command) => `Bash(${command} *)`);

// Disposable runners only: no sandbox, so Bash is approved by allow rules
// instead of autoAllowBashIfSandboxed. Deny rules (these, and the caller's leak
// guard) win over allow rules.
function claudeVerifyUnsandboxedArgs(bashAllow?: readonly string[]): string[] {
  return [
    "--setting-sources",
    "",
    "--settings",
    JSON.stringify({
      sandbox: { enabled: false },
      permissions: { deny: UNSANDBOXED_BASH_DENY },
    }),
    // An empty list approves nothing: only the built-in read-only commands run.
    ...(bashAllow?.length === 0
      ? []
      : [
          "--allowedTools",
          ...(bashAllow ? bashAllow.map((rule) => `Bash(${rule})`) : ["Bash"]),
        ]),
  ];
}

async function claudeSandboxConfirmed(
  binary: string,
  cwd: string,
  env: NodeJS.ProcessEnv,
  signal?: AbortSignal,
): Promise<boolean> {
  try {
    // This local, model-free CLI command reports the effective policy, including
    // managed overrides. Unknown commands, old schemas and missing backends fail
    // closed. failIfUnavailable also gates startup of the actual verifier.
    const launch = agentLaunch(
      binary,
      [...claudeVerifySettingsArgs, "sandbox", "status"],
      env,
      cwd,
    );
    const probe = exec(launch.command, launch.args, {
      ...launch.options,
      cwd,
      env,
      signal,
      timeout: 5000,
      maxBuffer: 64 * 1024,
    });
    probe.child.stdin?.end();
    const { stdout } = await probe;
    const status = object(JSON.parse(stdout));
    return (
      status?.statusVersion === 3 &&
      status.supported === true &&
      status.enabled === true &&
      status.unavailableReason === null &&
      status.strictMode === true &&
      status.filesystemPolicy === "strict" &&
      status.autoAllowBashIfSandboxed === true
    );
  } catch {
    return false;
  }
}

async function gitStatus(
  cwd: string,
  env: NodeJS.ProcessEnv,
): Promise<Map<string, string> | undefined> {
  try {
    const options = {
      cwd,
      env,
      encoding: "utf8" as const,
      timeout: 5000,
      maxBuffer: 4 * 1024 * 1024,
    };
    const [{ stdout }, { stdout: prefixLine }] = await Promise.all([
      exec(
        "git",
        ["status", "--porcelain", "-z", "--untracked-files=all", "--", "."],
        options,
      ),
      exec("git", ["rev-parse", "--show-prefix"], options),
    ]);
    // Porcelain v1 paths are repository-relative, even from a subdirectory.
    const prefix = prefixLine.slice(0, -1);
    const files = new Map<string, string>();
    const records = stdout.split("\0");
    for (let i = 0; i < records.length; i++) {
      const record = records[i]!;
      if (!record) continue;
      const status = record.slice(0, 2);
      const path = record.slice(3);
      // In -z output a rename/copy destination precedes its source path.
      const source = /[RC]/.test(status) ? records[++i] : "";
      if (path.startsWith(prefix))
        files.set(path.slice(prefix.length), `${status}\0${source}`);
      if (/[R]/.test(status) && source?.startsWith(prefix))
        files.set(source.slice(prefix.length), "D ");
    }
    return files;
  } catch {
    return undefined;
  }
}

const SESSION_LOG_BYTES = 16 * 1024 * 1024;

async function rolloutFiles(directory: string): Promise<string[]> {
  const found: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true }).catch(
    () => [],
  );
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await rolloutFiles(path)));
    else if (/^rollout-.*\.jsonl$/.test(entry.name)) found.push(path);
  }
  return found;
}

/**
 * Usage from the session logs Codex writes under CODEX_HOME/sessions: each
 * file's last token_count event holds the running total. It covers every model
 * response that finished, so for a call that timed out it is a lower bound.
 */
export async function readCodexSessionUsage(
  home: string,
): Promise<TokenUsage | undefined> {
  let total: TokenUsage | undefined;
  for (const file of await rolloutFiles(join(home, "sessions"))) {
    try {
      const size = (await stat(file)).size;
      const length = Math.min(size, SESSION_LOG_BYTES);
      const handle = await open(file, "r");
      let text: string;
      try {
        const buffer = Buffer.alloc(length);
        await handle.read(buffer, 0, length, size - length);
        text = buffer.toString("utf8");
      } finally {
        await handle.close();
      }
      let last: TokenUsage | undefined;
      for (const line of text.split("\n")) {
        if (!line.includes('"total_token_usage"')) continue;
        try {
          const event = object(JSON.parse(line));
          const payload = object(event?.payload);
          if (payload?.type !== "token_count") continue;
          const info = object(payload.info);
          const usage = parseCodexUsage(info?.total_token_usage);
          if (
            usage.cachedTokens + usage.cacheWriteTokens <= usage.inputTokens &&
            (usage.reasoningTokens ?? 0) <= usage.outputTokens
          )
            last = usage;
        } catch {
          /* A cut first line or a malformed record: skip it, never invent usage. */
        }
      }
      if (!last) continue;
      if (!total) total = last;
      else
        for (const key of [
          "inputTokens",
          "outputTokens",
          "cachedTokens",
          "cacheWriteTokens",
          "reasoningTokens",
        ] as const)
          total[key] = (total[key] ?? 0) + (last[key] ?? 0);
    } catch {
      /* An unreadable log is no usage. */
    }
  }
  return total;
}

/** Bounded JSON records, separate from diagnostic tails, so early usage survives. */
class UsageReader {
  #pending = "";
  #document = "";
  #documentTooLarge = false;
  #discard = false;
  #usage?: TokenUsage;
  #stdout = "";
  #stdoutTruncated = false;
  #events = false;
  #finalMessage?: string;
  #turns?: number;
  #sessionId?: string;
  #costUsd?: number;
  #modelUsage?: TokenUsage;
  #raw?: Record<string, unknown>;
  constructor(readonly kind: string) {}

  append(chunk: string): void {
    if (!this.#stdoutTruncated) {
      const text = this.#stdout + chunk;
      this.#stdoutTruncated = Buffer.byteLength(text) > FINAL_MESSAGE_BYTES;
      this.#stdout = messagePrefix(text);
    }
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
      this.#events ||= typeof event.type === "string";
      if (this.kind !== "codex" && event.type === "result") {
        if (typeof event.result === "string")
          this.#finalMessage = messagePrefix(event.result);
        if (this.kind === "claude") {
          if (
            typeof event.session_id === "string" &&
            SESSION_ID.test(event.session_id)
          )
            this.#sessionId = event.session_id;
          if (
            typeof event.total_cost_usd === "number" &&
            Number.isFinite(event.total_cost_usd) &&
            event.total_cost_usd >= 0
          )
            this.#costUsd = event.total_cost_usd;
          this.#modelUsage = sumModelUsage(event.modelUsage);
          // Keep only usage and shape fields: no reply text, tool inputs
          // (permission_denials) or anything else that could carry secrets.
          const raw: Record<string, unknown> = {};
          for (const key of RESUME_EVENT_KEYS)
            if (key in event)
              raw[key] = (event as Record<string, unknown>)[key];
          if (Array.isArray(event.permission_denials))
            raw.permissionDenials = event.permission_denials.length;
          if (typeof event.result === "string")
            raw.resultChars = event.result.length;
          this.#raw = raw;
        }
        if (
          this.kind === "claude" &&
          typeof event.num_turns === "number" &&
          Number.isSafeInteger(event.num_turns) &&
          event.num_turns >= 0
        )
          this.#turns = event.num_turns;
      } else if (this.kind !== "claude" && event.type === "item.completed") {
        const item = object(event.item);
        if (item?.type === "agent_message" && typeof item.text === "string")
          this.#finalMessage = messagePrefix(item.text);
      }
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

  get finalMessage(): string {
    return this.#finalMessage ?? (this.#events ? "" : this.#stdout);
  }

  get turns(): number | undefined {
    return this.#turns;
  }

  get sessionId(): string | undefined {
    return this.#sessionId;
  }

  get costUsd(): number | undefined {
    return this.#costUsd;
  }

  get rawResult(): Record<string, unknown> | undefined {
    return this.#raw;
  }

  get modelUsage(): TokenUsage | undefined {
    return this.#modelUsage;
  }
}

/**
 * The result's per-model usage summed: the session's tokens as Claude Code
 * counts them, subagents and a resumed session's earlier spend included.
 * Undefined unless every model reports all four counts as whole numbers.
 */
function sumModelUsage(value: unknown): TokenUsage | undefined {
  const models = object(value);
  if (!models || Object.keys(models).length === 0) return undefined;
  const total = {
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cacheWriteTokens: 0,
  };
  for (const entry of Object.values(models)) {
    const model = object(entry);
    const count = (name: string) => {
      const n = model?.[name];
      return typeof n === "number" && Number.isSafeInteger(n) && n >= 0
        ? n
        : undefined;
    };
    const input = count("inputTokens");
    const output = count("outputTokens");
    const read = count("cacheReadInputTokens");
    const write = count("cacheCreationInputTokens");
    if (
      input === undefined ||
      output === undefined ||
      read === undefined ||
      write === undefined
    )
      return undefined;
    total.inputTokens += input + read + write;
    total.outputTokens += output;
    total.cachedTokens += read;
    total.cacheWriteTokens += write;
  }
  return total;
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

  get resumable(): boolean {
    return this.kind === "claude";
  }

  args(options: RunOptions): string[] {
    if (options.resume && !SESSION_ID.test(options.resume.id))
      throw new RangeError("Invalid session id");
    const permissions =
      options.role === "plan"
        ? "read-only"
        : (options.permissions ?? "workspace-write");
    if (this.kind === "codex")
      return [
        "exec",
        "--json",
        ...(options.recordSession ? [] : ["--ephemeral"]),
        "--skip-git-repo-check",
        "-s",
        permissions,
        ...(options.model ? ["-m", options.model] : []),
        ...(options.effort
          ? ["-c", `model_reasoning_effort=${options.effort}`]
          : []),
        "-",
      ];
    return [
      "-p",
      ...(this.kind === "claude"
        ? [
            "--permission-mode",
            permissions === "workspace-write" ? "acceptEdits" : "plan",
            ...(options.keepSession || options.resume
              ? []
              : ["--no-session-persistence"]),
            ...(options.resume ? ["--resume", options.resume.id] : []),
            // Plan mode can still write plan files. Deny mutation tools too;
            // Bash is denied entirely because arbitrary commands can write.
            ...(options.role === "plan"
              ? ["--disallowedTools", "Edit,Write,NotebookEdit,Bash"]
              : []),
            ...(options.allowBash && permissions === "workspace-write"
              ? options.verifierSandbox === "off"
                ? claudeVerifyUnsandboxedArgs(options.bashAllow)
                : claudeVerifySettingsArgs
              : []),
          ]
        : permissions === "workspace-write"
          ? ["--force"]
          : []),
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
    delete env.DEVIN_API_KEY;
    if (this.kind !== "cursor") delete env.CURSOR_API_KEY;
    const stdout = new OutputTail();
    const stderr = new OutputTail();
    const reader = new UsageReader(this.kind);
    const before = await gitStatus(options.cwd, env);
    const secrets =
      this.kind === "codex" ? await readCodexCredentials(env) : [];
    let exitCode: number | null = null;
    let timedOut = false;
    const sandboxOff = options.verifierSandbox === "off";
    const wantsSandboxedBash =
      this.kind === "claude" &&
      options.role !== "plan" &&
      options.allowBash &&
      options.permissions !== "read-only";
    const sandboxConfirmed =
      wantsSandboxedBash &&
      (sandboxOff ||
        (await claudeSandboxConfirmed(
          this.binary,
          options.cwd,
          env,
          options.signal,
        )));
    const argv = this.args(
      wantsSandboxedBash && !sandboxConfirmed
        ? { ...options, permissions: "read-only", allowBash: false }
        : options,
    );
    if (wantsSandboxedBash && !sandboxConfirmed) {
      argv.push("--disallowedTools", "Bash");
      stderr.append(
        "Claude sandbox could not be confirmed; using read-only verification with Bash denied.\n",
      );
    }
    if (wantsSandboxedBash && sandboxOff)
      stderr.append(
        options.bashAllow
          ? "Claude verifier sandbox is off (disposable runner); Bash is limited to the allowed commands and read-only ones.\n"
          : "Claude verifier sandbox is off (disposable runner); Bash is pre-approved.\n",
      );
    options.onProcess?.({ phase: "started", binary: this.binary, argv });
    try {
      options.signal?.throwIfAborted();
      const { child, closed, stdinError } = startAgentProcess(
        this.binary,
        argv,
        {
          cwd: options.cwd,
          env,
          prompt: options.prompt,
        },
      );
      const abort = () => killProcessGroup(child);
      options.signal?.addEventListener("abort", abort, { once: true });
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
        // taskkill reports a numeric exit on Windows, unlike POSIX signals.
        exitCode =
          result.error || (process.platform === "win32" && timedOut)
            ? null
            : result.code;
        if (result.error) stderr.append("\nCannot start agent binary\n");
        else if (stdinError())
          stderr.append("\nCannot write prompt to agent stdin\n");
      } finally {
        options.signal?.removeEventListener("abort", abort);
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
      if (this.kind === "codex")
        secrets.push(...(await readCodexCredentials(env)));
    }
    options.onProcess?.({
      phase: "finished",
      binary: this.binary,
      argv,
      exitCode,
    });
    const after = await gitStatus(options.cwd, env);
    const changedFiles =
      before && after
        ? [...new Set([...before.keys(), ...after.keys()])]
            .filter((path) => before.get(path) !== after.get(path))
            .sort()
        : [];
    if (!before || !after)
      stderr.append(
        "\nGit status unavailable (non-Git cwd or failed snapshot); changedFiles is empty.\n",
      );
    let usage = reader.finish();
    let usageSource: "session-log" | undefined;
    if (
      this.kind === "codex" &&
      options.recordSession &&
      env.CODEX_HOME &&
      (timedOut || !usage)
    ) {
      // The CLI reports usage only when a turn completes; a call cut off before
      // that has still been counted in its session log.
      const logged = await readCodexSessionUsage(env.CODEX_HOME);
      const size = (u: TokenUsage) => u.inputTokens + u.outputTokens;
      if (logged && (!usage || size(logged) > size(usage))) {
        usage = logged;
        usageSource = "session-log";
      }
    }
    let differenced: ReturnType<typeof differenceUsage> | undefined;
    let session: SessionHandle | undefined;
    if (this.resumable && (options.resume || options.keepSession)) {
      // modelUsage and total_cost_usd are the session's totals, kept for the next
      // call to difference against; `usage` is this call's own.
      const now = reader.modelUsage
        ? { usage: reader.modelUsage, costUsd: reader.costUsd }
        : undefined;
      if (options.resume)
        differenced = differenceUsage(
          usage,
          options.resume.usage
            ? { usage: options.resume.usage, costUsd: options.resume.costUsd }
            : undefined,
          now,
        );
      if (reader.sessionId && (usage || now))
        session = {
          id: reader.sessionId,
          ...(now ? { usage: now.usage } : {}),
          ...(reader.costUsd === undefined ? {} : { costUsd: reader.costUsd }),
        };
      if (differenced) usage = differenced.usage;
    }
    return {
      exitCode,
      usage,
      ...(usageSource ? { usageSource } : {}),
      ...(session ? { session } : {}),
      ...(options.resume && reader.sessionId
        ? { resumed: reader.sessionId === options.resume.id }
        : {}),
      ...(differenced?.differenced ? { usageDifferenced: true as const } : {}),
      ...(differenced?.lowerBound ? { usageLowerBound: true as const } : {}),
      ...(differenced?.costUsd === undefined
        ? {}
        : { costUsd: differenced.costUsd }),
      // One raw result event of a resumed call, to confirm its shape in a paid run.
      ...(options.resume && reader.rawResult
        ? { resumeEvent: reader.rawResult }
        : {}),
      ...(reader.turns === undefined ? {} : { turns: reader.turns }),
      finalMessage: scrubFinalMessage(reader.finalMessage, env, secrets),
      changedFiles,
      timedOut,
      stdoutTail: stdout.scrub(env, secrets),
      stderrTail: stderr.scrub(env, secrets),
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
  /** Executable and argument template. Windows batch arguments are escaped for cmd.exe. */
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
