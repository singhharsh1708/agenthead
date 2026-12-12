import { execFile } from "node:child_process";
import { constants } from "node:fs";
import {
  copyFile,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { agentLaunch } from "@agenthead/core";
import {
  DEFAULT_TIMEOUT_MS,
  NativeAdapter,
  type AdapterOptions,
  type RunOptions,
  type RunResult,
} from "./adapters.js";
import { messagePrefix, scrubFinalMessage } from "./output.js";
import { object, type TokenUsage } from "./usage.js";

/**
 * The official Devin CLI run on this machine (`devin -p`), not the cloud API
 * adapter in devin.ts. Flags confirmed against `devin --help` (devin
 * 3000.17.16) and docs.devin.ai/cli/reference/commands:
 *
 *   -p, --print                          non-interactive
 *       --prompt-file <FILE>             the prompt, kept off the command line
 *       --respect-workspace-trust false  print mode fails in an untrusted directory otherwise
 *       --permission-mode <MODE>         normal | accept-edits | smart | dangerous | autonomous
 *       --sandbox                        [Research Preview] Seatbelt on macOS, bwrap on Linux
 *       --model <MODEL>
 *       --export [PATH]                  the conversation, in ATIF, after each turn
 *
 * There is no JSON output for -p, so usage, turns, cost and the final message
 * come from the ATIF export; when it is missing the conductor estimates usage
 * from the visible text and says so.
 */

const exec = promisify(execFile);

/** A routing target with this model runs Devin with its own default model (no --model). */
export const DEVIN_CLI_DEFAULT_MODEL = "default";
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]*$/;

export type DevinCliSandbox = "auto" | "on" | "off";

export interface DevinCliOptions extends AdapterOptions {
  /**
   * "auto" (the default) passes --sandbox on macOS, where it works with no setup;
   * elsewhere it is left off, since Devin refuses to start when the sandbox
   * cannot be built (Linux needs bwrap and socat). "on" always asks for it and
   * "off" never does.
   */
  sandbox?: DevinCliSandbox;
}

/** How many files are copied at once. */
const COPY_CONCURRENCY = 32;

/** Run `work` over `items`, at most `limit` at a time; stop starting new work after a failure. */
async function inParallel<T>(
  items: readonly T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  let failed = false;
  const worker = async () => {
    while (!failed && next < items.length) {
      try {
        await work(items[next++]!);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  const results = await Promise.allSettled(
    Array.from({ length: Math.min(limit, items.length) }, worker),
  );
  for (const result of results)
    if (result.status === "rejected") throw result.reason;
}

/** Files of a directory tree, relative and slash-separated: no links followed, no node_modules or .git. */
async function walkFiles(root: string, relative = ""): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await readdir(join(root, relative), {
    withFileTypes: true,
  })) {
    if (entry.name === "node_modules" || entry.name === ".git") continue;
    const path = relative ? `${relative}/${entry.name}` : entry.name;
    if (entry.isDirectory()) found.push(...(await walkFiles(root, path)));
    else found.push(path);
  }
  return found;
}

/**
 * The copy: the tracked and unignored files of a Git checkout (no .git, no
 * node_modules), else every file but those. Regular files are cloned where the
 * filesystem can (copy-on-write on APFS), links are recreated as links, and
 * anything else (a FIFO, a socket) is skipped.
 */
async function copyFiles(
  cwd: string,
  to: string,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
): Promise<void> {
  let listed: string[] | undefined;
  try {
    const { stdout } = await exec(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd, env, signal, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
    );
    listed = [...new Set(stdout.split("\0").filter(Boolean))];
  } catch {
    signal.throwIfAborted();
    /* Not a Git checkout, or no git: walk the directory instead. */
  }
  const files = listed ?? (await walkFiles(cwd));
  // One mkdir per directory; a worker that needs it waits for the same promise.
  const made = new Map<string, Promise<unknown>>();
  const mkdirOnce = (directory: string) => {
    let pending = made.get(directory);
    if (!pending) {
      pending = mkdir(directory, { recursive: true });
      made.set(directory, pending);
    }
    return pending;
  };
  await mkdir(to, { recursive: true });
  await inParallel(files, COPY_CONCURRENCY, async (relative) => {
    signal.throwIfAborted();
    const source = join(cwd, relative);
    const target = join(to, relative);
    let info;
    try {
      info = await lstat(source);
    } catch {
      return; // Tracked, but deleted in the working tree.
    }
    if (info.isDirectory()) {
      await mkdirOnce(target); // A submodule: its files are its own.
      return;
    }
    if (!info.isFile() && !info.isSymbolicLink()) return;
    await mkdirOnce(dirname(target));
    if (info.isSymbolicLink()) {
      const link = await readlink(source);
      const kind = await stat(resolve(dirname(source), link)).then(
        (linked) => (linked.isDirectory() ? "dir" : "file"),
        () => "file" as const,
      );
      // A link the platform will not create (Windows without privilege) is left out.
      await symlink(link, target, kind).catch(() => undefined);
      return;
    }
    await copyFile(source, target, constants.COPYFILE_FICLONE);
  });
}

/** Top-level entries Devin reads as agent config, lower-cased: settings, hooks and MCP servers (commands it starts). */
const AGENT_CONFIG = new Set([
  ".devin",
  ".claude",
  ".mcp.json",
  ".windsurf",
  "opencode.json",
]);
/** Files inside a kept top-level directory that Devin also reads as MCP servers. */
const NESTED_AGENT_CONFIG = new Map([
  [".cursor", new Set(["mcp.json"])],
  // Devin imports Codex hooks alongside its skills (read from the binary).
  [".codex", new Set(["hooks.json"])],
]);

/** Remove one entry: a link itself (never followed), a directory recursively, or a file. */
async function removeEntry(path: string): Promise<void> {
  if ((await lstat(path)).isDirectory())
    await rm(path, { recursive: true, force: true, maxRetries: 5 });
  else await unlink(path);
}

/**
 * Take agent config out of the copy, in any letter case (the filesystem may be
 * case-insensitive) and whatever each entry is: a directory, a file, or a
 * link. Settings and hooks could grant the planner permissions, and an MCP
 * server is a command Devin starts. Guidance such as CLAUDE.md and
 * .cursor/rules stays.
 */
async function removeAgentConfig(root: string): Promise<void> {
  for (const name of await readdir(root)) {
    const lower = name.toLowerCase();
    const path = join(root, name);
    if (AGENT_CONFIG.has(lower)) {
      await removeEntry(path);
      continue;
    }
    const nested = NESTED_AGENT_CONFIG.get(lower);
    if (!nested) continue;
    // A linked .cursor could point anywhere: drop the link, never reach through it.
    if (!(await lstat(path)).isDirectory()) {
      await unlink(path);
      continue;
    }
    for (const inner of await readdir(path))
      if (nested.has(inner.toLowerCase())) await removeEntry(join(path, inner));
  }
}

/** Mode, size, modification and change time of every file and link under `root`, by relative path. */
type TreeSnapshot = Map<string, string>;

/**
 * What a directory holds, to tell later what a planner changed. Skips the
 * copy's own `.git` and whatever Devin keeps in a top-level `.devin` or
 * `.claude` (its own state, not the project's files). Git cannot do this
 * cheaply: staging a 1 GB, 28,000-file tree to watch it took 11 to 15 seconds,
 * and without git there is nothing to ask.
 */
async function snapshotTree(root: string): Promise<TreeSnapshot> {
  const seen: TreeSnapshot = new Map();
  const visit = async (relative: string) => {
    for (const entry of await readdir(join(root, relative), {
      withFileTypes: true,
    })) {
      const path = relative ? `${relative}/${entry.name}` : entry.name;
      if (!relative && /^(?:\.git|\.devin|\.claude)$/i.test(entry.name))
        continue;
      if (entry.isDirectory()) {
        await visit(path);
        continue;
      }
      const info = await lstat(join(root, path)).catch(() => undefined);
      if (info)
        // ctime too: utimes can set mtime back, but not ctime.
        seen.set(
          path,
          `${info.mode}:${info.size}:${Math.trunc(info.mtimeMs)}:${Math.trunc(info.ctimeMs)}`,
        );
    }
  };
  await visit("");
  return seen;
}

/** Paths added, removed or changed between two snapshots, sorted. */
function changedBetween(before: TreeSnapshot, after: TreeSnapshot): string[] {
  const changed = new Set<string>();
  for (const [path, value] of after)
    if (before.get(path) !== value) changed.add(path);
  for (const path of before.keys()) if (!after.has(path)) changed.add(path);
  return [...changed].sort();
}

/**
 * A throwaway copy of the workspace for a read-only run. Devin has no read-only
 * permission mode (normal, accept-edits, smart, dangerous, autonomous), and
 * `--config` replaces only the user config file, so the copy is what isolates a
 * planner: it holds none of the repo's own `.devin`, `.claude`, `.windsurf`,
 * `.mcp.json`, `opencode.json`, `.cursor/mcp.json` or `.codex/hooks.json` (Devin config, hooks, Claude settings, MCP
 * servers), and an edit it makes lands in the copy, not the
 * worktree. The copy is also a Git repository (empty, so Devin sees a project
 * root; best effort) and is snapshotted, so the adapter can tell what the
 * planner changed with or without git.
 */
async function copyWorkspace(
  cwd: string,
  to: string,
  env: Readonly<NodeJS.ProcessEnv>,
  signal: AbortSignal,
): Promise<TreeSnapshot> {
  await copyFiles(cwd, to, env, signal);
  await removeAgentConfig(to);
  try {
    await exec("git", ["init", "-q"], { cwd: to, env, signal });
  } catch {
    signal.throwIfAborted();
    /* No git: the planner runs in a plain directory. */
  }
  signal.throwIfAborted();
  return snapshotTree(to);
}

/** The user's own Devin defaults must not change what the conductor asked for: the flags decide. */
function withoutDevinDefaults(
  env: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const copy = { ...env };
  delete copy.DEVIN_MODEL;
  delete copy.DEVIN_PERMISSION_MODE;
  delete copy.DEVIN_SANDBOX;
  return copy;
}

/** `devin auth status`: true or false from its text; null when it could not be read or recognised. */
export async function devinAuthStatus(
  binary: string,
  env: Readonly<NodeJS.ProcessEnv>,
  cwd: string,
): Promise<boolean | null> {
  try {
    const launch = agentLaunch(binary, ["auth", "status"], env, cwd);
    const probe = exec(launch.command, launch.args, {
      ...launch.options,
      env,
      cwd,
      timeout: 5000,
      killSignal: "SIGKILL",
      maxBuffer: 64 * 1024,
      encoding: "utf8",
    });
    probe.child.stdin?.end();
    const { stdout, stderr } = await probe;
    // The command exits 0 either way: the text says which. Fail closed: only a
    // line that starts with "Logged in" counts as logged in, "Not logged in" is
    // logged out, and any other text is unrecognised (null).
    const text = `${stdout}\n${stderr}`;
    if (/not logged in/i.test(text)) return false;
    return /^\s*logged in\b/im.test(text) ? true : null;
  } catch {
    return null;
  }
}

export const DEVIN_LOGIN_MESSAGE =
  "Devin CLI is not logged in. Run `devin auth login`, then try again.";
export const DEVIN_LOGIN_UNCONFIRMED_MESSAGE =
  "Could not confirm the Devin CLI is logged in (`devin auth status` gave no recognisable answer). Run `devin auth status` and `devin auth login`, then try again.";

// ----------------------------------------------------------------- the export

export interface AtifSummary {
  usage?: TokenUsage;
  turns?: number;
  finalMessage?: string;
  /** USD the export reports; absent when it reports none. Never invented. */
  costUsd?: number;
  model?: string;
}

/** A usable USD figure: a finite, non-negative number. 1e309 parses to Infinity; a refund is not a cost. */
const usd = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;

const count = (value: unknown): number | undefined =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;

function messageText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    const text = value
      .map((part) =>
        typeof part === "string"
          ? part
          : typeof object(part)?.text === "string"
            ? (object(part)!.text as string)
            : "",
      )
      .join("");
    return text || undefined;
  }
  return undefined;
}

/**
 * Read an ATIF trajectory (Agent Trajectory Interchange Format): the run's
 * totals from final_metrics when present, otherwise summed over each step's
 * metrics; the last non-empty agent message; the agent steps as turns. Token
 * counts follow ATIF: prompt_tokens includes cached_tokens. Anything not in the
 * file stays undefined, so a missing figure is never reported as zero.
 */
export function parseAtif(text: string): AtifSummary | undefined {
  let root: Record<string, unknown> | undefined;
  try {
    root = object(JSON.parse(text));
  } catch {
    return undefined;
  }
  if (!root) return undefined;
  const steps = (Array.isArray(root.steps) ? root.steps : [])
    .map(object)
    .filter((step): step is Record<string, unknown> => !!step);
  const agentSteps = steps.filter((step) => step.source === "agent");
  const summary: AtifSummary = {};
  const final = object(root.final_metrics);
  let input = count(final?.total_prompt_tokens);
  let output = count(final?.total_completion_tokens);
  let cached = count(final?.total_cached_tokens);
  let cost = usd(final?.total_cost_usd);
  if (input === undefined || output === undefined) {
    const metrics = steps
      .map((step) => object(step.metrics))
      .filter((m): m is Record<string, unknown> => !!m);
    if (metrics.length) {
      input = metrics.reduce((n, m) => n + (count(m.prompt_tokens) ?? 0), 0);
      output = metrics.reduce(
        (n, m) => n + (count(m.completion_tokens) ?? 0),
        0,
      );
      cached = metrics.reduce((n, m) => n + (count(m.cached_tokens) ?? 0), 0);
      // Every step must report a valid cost; one bad or missing figure makes the
      // sum unknown, not a smaller number.
      const costs = metrics.map((m) => usd(m.cost_usd));
      if (cost === undefined && costs.every((c) => c !== undefined)) {
        const total = (costs as number[]).reduce((n, c) => n + c, 0);
        if (Number.isFinite(total)) cost = total;
      }
    }
  }
  if (input !== undefined && output !== undefined && input + output > 0)
    summary.usage = {
      inputTokens: input,
      outputTokens: output,
      cachedTokens: Math.min(cached ?? 0, input),
      cacheWriteTokens: 0,
    };
  // A call that used tokens and reports no spend is not a free call: Devin bills
  // credits, and an export that leaves them out (0) says nothing. Unknown, not $0.
  if (cost !== undefined && !(cost <= 0 && summary.usage))
    summary.costUsd = cost;
  if (agentSteps.length) summary.turns = agentSteps.length;
  for (const step of agentSteps.toReversed()) {
    const message = messageText(step.message)?.trim();
    if (message) {
      summary.finalMessage = message;
      break;
    }
  }
  const agent = object(root.agent);
  if (typeof agent?.model_name === "string") summary.model = agent.model_name;
  return summary;
}

// ------------------------------------------------------------------ adapter

/** The Devin CLI as an agent: planner, implementer or verifier, run in the workspace. */
export class DevinCliAdapter extends NativeAdapter {
  readonly roles = ["plan", "implement", "verify"] as const;
  readonly #baseEnv: Readonly<NodeJS.ProcessEnv>;
  readonly #sandbox: DevinCliSandbox;
  /** Per-call files, keyed by the exact options object handed to the base run. */
  readonly #files = new WeakMap<
    RunOptions,
    { promptFile: string; exportPath: string; configFile: string }
  >();

  constructor(options: DevinCliOptions = {}) {
    const base = withoutDevinDefaults(options.env ?? process.env);
    super(
      "devin-cli",
      options.binary ?? "devin",
      { ...options, env: base },
      "devin-cli",
    );
    this.#baseEnv = base;
    this.#sandbox = options.sandbox ?? "auto";
  }

  /** Whether --sandbox is passed on this platform. */
  get sandboxed(): boolean {
    return (
      this.#sandbox === "on" ||
      (this.#sandbox === "auto" && process.platform === "darwin")
    );
  }

  override args(options: RunOptions): string[] {
    const files = this.#files.get(options);
    if (!files) throw new Error("devin-cli arguments need a prepared call");
    if (options.provider)
      throw new RangeError("Devin CLI has no local-model mode");
    const readOnly =
      options.role === "plan" || options.permissions === "read-only";
    const model = options.model?.trim();
    if (model && model !== DEVIN_CLI_DEFAULT_MODEL && !MODEL.test(model))
      throw new RangeError("Invalid Devin model name");
    return [
      "-p",
      "--prompt-file",
      files.promptFile,
      // Print mode cannot show the trust prompt and fails in an untrusted directory.
      "--respect-workspace-trust",
      "false",
      // Normal prompts before any edit or command, and print mode cannot answer:
      // a planner cannot change anything. Smart auto-approves workspace edits and
      // commands it judges safe, which an implementer and a verifier need.
      "--permission-mode",
      readOnly ? "normal" : "smart",
      // In-process, so a timeout kills the agent itself: by default Devin runs
      // the agent in a shared background daemon that outlives the command.
      "--process-model",
      "in-process",
      // A planner reads an empty user config, so a permissions.allow or a
      // default permission_mode in the user's own file cannot let it edit. The
      // flag does not cover the repo's own .devin/config.json: run() takes
      // that out by running a planner in a copy of the workspace.
      ...(readOnly ? ["--config", files.configFile] : []),
      ...(this.sandboxed ? ["--sandbox"] : []),
      ...(model && model !== DEVIN_CLI_DEFAULT_MODEL ? ["--model", model] : []),
      "--export",
      files.exportPath,
    ];
  }

  override async run(options: RunOptions): Promise<RunResult> {
    if (options.provider)
      throw new RangeError("Devin CLI has no local-model mode");
    const env = withoutDevinDefaults({ ...this.#baseEnv, ...options.env });
    // A logged-out `devin -p` tries to open a login flow: refuse before starting
    // it, and also when the status could not be read (fail closed).
    const login = await devinAuthStatus(this.binary, env, options.cwd);
    if (login !== true)
      return {
        exitCode: 1,
        changedFiles: [],
        finalMessage: "",
        stdoutTail: "",
        stderrTail: `${login === false ? DEVIN_LOGIN_MESSAGE : DEVIN_LOGIN_UNCONFIRMED_MESSAGE}\n`,
        timedOut: false,
      };
    // Outside the worktree, so neither file shows up as a change.
    const dir = await mkdtemp(join(tmpdir(), "agenthead-devin-"));
    try {
      const files = {
        promptFile: join(dir, "prompt.txt"),
        exportPath: join(dir, "export.atif.json"),
        configFile: join(dir, "empty-config.json"),
      };
      await writeFile(files.promptFile, options.prompt, { mode: 0o600 });
      await writeFile(files.configFile, "{}\n", { mode: 0o600 });
      // A read-only run works on a copy without the repo's own Devin and Claude
      // config. The copy counts against the call's time and can be cancelled.
      let runCwd = options.cwd;
      let timeoutMs = options.timeoutMs;
      let before: TreeSnapshot | undefined;
      let restore = (text: string) => text;
      const readOnly =
        options.role === "plan" || options.permissions === "read-only";
      if (readOnly) {
        const limit = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
        if (!Number.isSafeInteger(limit) || limit < 1 || limit > 2 ** 31 - 1)
          throw new RangeError(
            "timeoutMs must be a positive integer below 2^31",
          );
        const started = Date.now();
        const guard = AbortSignal.any([
          ...(options.signal ? [options.signal] : []),
          AbortSignal.timeout(limit),
        ]);
        runCwd = join(dir, "workspace");
        try {
          before = await copyWorkspace(options.cwd, runCwd, env, guard);
        } catch (error) {
          if (!guard.aborted) throw error;
          return {
            exitCode: null,
            changedFiles: [],
            finalMessage: "",
            stdoutTail: "",
            stderrTail:
              "\nStopped while copying the workspace for a read-only Devin call.\n",
            timedOut: !options.signal?.aborted,
          };
        }
        timeoutMs = Math.max(1, limit - (Date.now() - started));
        // The plan names paths it saw: point them back at the real workspace.
        const seen = new Set([runCwd, await realpath(runCwd)]);
        for (const form of [...seen]) seen.add(form.replaceAll("\\", "/"));
        const forms = [...seen].sort((x, y) => y.length - x.length);
        restore = (text) =>
          forms.reduce((t, form) => t.split(form).join(options.cwd), text);
      }
      const called: RunOptions = {
        ...options,
        cwd: runCwd,
        prompt: "",
        env,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
      };
      this.#files.set(called, files);
      let result = await super.run(called);
      result = { ...result, finalMessage: restore(result.finalMessage) };
      // A planner must not change anything. The copy is snapshotted, so an edit
      // shows in changedFiles with or without git; it never reached the
      // worktree, but the call still fails, as for any planner that edits.
      if (before) {
        const after = await snapshotTree(runCwd).catch(() => undefined);
        if (after) {
          const changed = changedBetween(before, after);
          result = {
            ...result,
            changedFiles: changed,
            // The base run said it could not read git status; this list is known.
            stderrTail: result.stderrTail.replace(
              /\nGit status unavailable[^\n]*\n/,
              "\n",
            ),
          };
          if (changed.length)
            result = {
              ...result,
              exitCode: result.exitCode === 0 ? 1 : result.exitCode,
              stderrTail: `${result.stderrTail}\nDevin changed files in its read-only workspace copy (your worktree is untouched): ${changed.slice(0, 10).join(", ")}${changed.length > 10 ? ", ..." : ""}. A planner must not change files.\n`,
            };
        }
      }
      let atif: AtifSummary | undefined;
      try {
        if ((await stat(files.exportPath)).size <= 64 * 1024 * 1024)
          atif = parseAtif(await readFile(files.exportPath, "utf8"));
      } catch {
        /* No export: the conductor estimates usage from the visible text. */
      }
      if (!atif) return result;
      return {
        ...result,
        ...(atif.usage ? { usage: atif.usage } : {}),
        ...(atif.turns === undefined ? {} : { turns: atif.turns }),
        ...(atif.costUsd === undefined ? {} : { costUsd: atif.costUsd }),
        // The export holds the agent's reply; stdout is only a fallback.
        ...(atif.finalMessage
          ? {
              finalMessage: scrubFinalMessage(
                restore(atif.finalMessage),
                env,
                [],
                messagePrefix,
              ),
            }
          : {}),
      };
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  }
}
