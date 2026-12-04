import process from "node:process";
import type { TaskStatus } from "@atelyohq/cortex-core";
import { readStdin } from "./commands.js";
import { CommandError, openStore, parse, type Context } from "./context.js";

/**
 * Claude Code hooks. A hook reads the event as JSON on stdin. It must never get
 * in Claude Code's way: exit code 2 would block, so nothing here raises a usage
 * error, and an internal failure is a note on stderr with exit code 0.
 */

type Input = Record<string, unknown>;

interface BashRun {
  command: string;
  exitCode: number;
  output: string;
}

const producer = "claude-code";

function isRecord(value: unknown): value is Input {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function readInput(ctx: Context): Promise<Input> {
  if (ctx.stdin.isTTY) return {};
  const text = (await readStdin(ctx)).toString("utf8");
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    // The parser's message quotes the input, which may hold secrets.
    throw new Error("hook input is not valid JSON");
  }
  if (!isRecord(value)) throw new Error("hook input is not a JSON object");
  return value;
}

/**
 * Claude Code's own lines in a failure that say the output is incomplete: it
 * cut long output out of the middle, or the command timed out or was killed.
 */
const cutShort =
  /\[\d+ characters truncated\]|Command timed out after|Command killed:|output may be cut short/;

/** "Exit code N" then the output, as Claude Code reports a failed command. */
function failedRun(command: string, text: string): BashRun | undefined {
  const match = /^(?:Error: )?Exit code (-?\d+)(?:\r?\n|$)/.exec(text);
  // Without the line, the shell never started: there is no command output.
  if (!match || cutShort.test(text)) return undefined;
  return {
    command,
    exitCode: Number(match[1]),
    output: text.slice(match[0].length),
  };
}

/** The Bash command, exit code and output in a hook event, when all are known. */
function bashRun(input: Input): BashRun | undefined {
  if (input["tool_name"] !== "Bash") return undefined;
  const toolInput = input["tool_input"];
  const command = isRecord(toolInput) ? toolInput["command"] : undefined;
  if (typeof command !== "string" || !command.trim()) return undefined;
  if (input["hook_event_name"] === "PostToolUseFailure") {
    const error = input["error"];
    if (input["is_interrupt"] === true || typeof error !== "string") {
      return undefined;
    }
    return failedRun(command, error);
  }
  if (input["hook_event_name"] !== "PostToolUse") return undefined;
  const response = input["tool_response"];
  // A failed call can reach PostToolUse as the error text.
  if (typeof response === "string") return failedRun(command, response);
  if (!isRecord(response)) return undefined;
  // Success means exit code 0 unless one of these says otherwise. Claude Code
  // treats some non-zero codes as success (grep with no match), and a timed
  // out, interrupted or backgrounded run has no exit code yet. Output it saved
  // to a file reaches the hook cut down, and part of it is not evidence.
  if (
    response["interrupted"] === true ||
    response["isImage"] === true ||
    response["returnCodeInterpretation"] !== undefined ||
    response["timedOutAfterMs"] !== undefined ||
    response["backgroundTaskId"] !== undefined ||
    response["persistedOutputPath"] !== undefined
  ) {
    return undefined;
  }
  // The command's stdout and stderr both arrive in stdout. Claude Code's own
  // notes, such as a reset working directory, arrive in stderr.
  const output = response["stdout"];
  if (typeof output !== "string") return undefined;
  return { command, exitCode: 0, output };
}

/** The directory the session started in; a Bash `cd` can move the hook's cwd. */
function projectRoot(ctx: Context): string {
  return process.env["CLAUDE_PROJECT_DIR"] || ctx.cwd;
}

function postTool(input: Input, ctx: Context, task: string | undefined): void {
  const run = bashRun(input);
  if (!run?.output.trim()) return;
  const store = openStore({ ...ctx, cwd: projectRoot(ctx) });
  try {
    // The store filters secrets out of the output and the command before
    // anything reaches the disk.
    store.put({
      kind: "tool_output",
      raw: Buffer.from(run.output, "utf8"),
      source: {
        type: "command",
        command: run.command,
        exit_code: run.exitCode,
      },
      provenance: "executed",
      produced_by: producer,
      task_id: task ?? producer,
    });
  } finally {
    store.close();
  }
}

/**
 * Why the task is not verified. Hook output skips the MCP envelope, so this
 * names ledger entries by id and quotes none of their stored text: check
 * commands and claims stay behind ledger_status.
 */
function whyNotVerified(status: TaskStatus): string[] {
  const lines: string[] = [];
  if (status.changes === 0) lines.push("no change recorded");
  if (status.checks.length === 0) {
    lines.push(
      status.changes === 0
        ? "no executed check recorded"
        : "no executed check recorded after the last change",
    );
  }
  const ids = (entries: { id: number }[]) =>
    entries.map((entry) => `#${entry.id}`).join(", ");
  const failing = status.checks.filter((check) => !check.passed);
  if (failing.length > 0) lines.push(`failing checks: ${ids(failing)}`);
  if (status.unverified_claims.length > 0) {
    lines.push(`unverified claims: ${ids(status.unverified_claims)}`);
  }
  return lines;
}

function blockReason(status: TaskStatus): string {
  return [
    `Cortex: task ${status.task_id} is not verified.`,
    ...whyNotVerified(status).map((line) => `- ${line}`),
    "See ledger_status for the details. Record the change and the checks you ran with the " +
      "cortex ledger_record tool, then confirm with ledger_status. If it cannot be verified " +
      "now, say what is still unverified.",
  ].join("\n");
}

function stop(input: Input, ctx: Context, task: string): void {
  const store = openStore({ ...ctx, cwd: projectRoot(ctx) });
  let status: TaskStatus;
  try {
    status = store.taskStatus(task);
  } finally {
    store.close();
  }
  if (status.verified) return;
  // Block once. If Claude is already continuing because of a stop hook, let
  // it stop and tell the user, rather than loop on something it cannot fix.
  const output =
    input["stop_hook_active"] === true
      ? {
          systemMessage: `Cortex: task ${status.task_id} is still not verified (${whyNotVerified(status).join("; ")}).`,
        }
      : { decision: "block", reason: blockReason(status) };
  ctx.stdout.write(JSON.stringify(output) + "\n");
}

export async function hook(args: string[], ctx: Context): Promise<void> {
  let parsed;
  try {
    parsed = parse(args, { task: { type: "string" } });
  } catch (error) {
    throw new CommandError((error as Error).message);
  }
  const [name, ...extra] = parsed.positionals;
  if ((name !== "post-tool" && name !== "stop") || extra.length > 0) {
    throw new CommandError("cortex hook takes one hook: post-tool or stop");
  }
  const task =
    parsed.values.task?.trim() || process.env["CORTEX_TASK"]?.trim() || "";
  try {
    if (name === "stop" && !task) {
      // No task to check: drain stdin and let Claude stop.
      if (!ctx.stdin.isTTY) await readStdin(ctx);
      return;
    }
    const input = await readInput(ctx);
    if (name === "post-tool") postTool(input, ctx, task || undefined);
    else stop(input, ctx, task);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.stderr.write(`cortex hook ${name}: ${message}; continuing\n`);
  }
}
