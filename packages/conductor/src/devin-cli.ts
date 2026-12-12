import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { agentLaunch } from "@agenthead/core";
import {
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
  let cost =
    typeof final?.total_cost_usd === "number" &&
    Number.isFinite(final.total_cost_usd) &&
    final.total_cost_usd >= 0
      ? final.total_cost_usd
      : undefined;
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
      const costs = metrics.map((m) => m.cost_usd);
      if (cost === undefined && costs.every((c) => typeof c === "number"))
        cost = (costs as number[]).reduce((n, c) => n + c, 0);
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
      // default permission_mode in the user's own file cannot let it edit.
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
      const called: RunOptions = { ...options, prompt: "", env };
      this.#files.set(called, files);
      const result = await super.run(called);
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
                atif.finalMessage,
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
