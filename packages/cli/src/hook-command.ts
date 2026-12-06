import process from "node:process";
import {
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
  readSync,
} from "node:fs";
import { resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { resolveProjectRoot, type TaskStatus } from "@agenthead/core";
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
const truncated = /\[\d+ characters truncated\]/;
const incomplete =
  /Command timed out after|Command killed:|output may be cut short|Command running in background with ID:/;
const persistedOutputLimit = 32 * 1024 * 1024;

/** Saved command output can live outside the project, in Claude Code's temp directory. */
function persistedOutput(path: string, cwd: string): string | undefined {
  let fd: number | undefined;
  try {
    // Refuse links and special files, including FIFOs that could stall the hook.
    const before = lstatSync(resolve(cwd, path));
    if (!before.isFile() || before.isSymbolicLink()) return undefined;
    fd = openSync(
      resolve(cwd, path),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    const stat = fstatSync(fd);
    if (!stat.isFile() || before.dev !== stat.dev || before.ino !== stat.ino)
      return undefined;
    const buffer = Buffer.alloc(Math.min(stat.size, persistedOutputLimit));
    let length = 0;
    while (length < buffer.length) {
      const read = readSync(fd, buffer, length, buffer.length - length, null);
      if (read === 0) break;
      length += read;
    }
    const decoder = new StringDecoder("utf8");
    // Keep an incomplete UTF-8 character buffered when the byte cap cuts it off.
    const output = decoder.write(buffer.subarray(0, length));
    return stat.size > persistedOutputLimit
      ? output + "\n[AgentHead: persisted output truncated at 32 MiB]\n"
      : output + decoder.end();
  } catch {
    // Missing/unreadable output is not evidence; never echo its path or contents.
    return undefined;
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** "Exit code N" then the output, as Claude Code reports a failed command. */
function failedRun(command: string, text: string): BashRun | undefined {
  const match = /^(?:Error: )?Exit code (-?\d+)(?:\r?\n|$)/.exec(text);
  // Without the line, the shell never started: there is no command output.
  if (!match || truncated.test(text) || incomplete.test(text)) return undefined;
  return {
    command,
    exitCode: Number(match[1]),
    output: text.slice(match[0].length),
  };
}

/** The Bash command, exit code and output in a hook event, when all are known. */
function bashRun(input: Input, cwd: string): BashRun | undefined {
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
  // to a file reaches the hook cut down; read that file rather than its preview.
  if (
    response["interrupted"] === true ||
    response["isImage"] === true ||
    response["returnCodeInterpretation"] !== undefined ||
    response["timedOutAfterMs"] !== undefined ||
    response["backgroundTaskId"] !== undefined ||
    (isRecord(toolInput) && toolInput["run_in_background"] === true)
  ) {
    return undefined;
  }
  // The command's stdout and stderr both arrive in stdout. Claude Code's own
  // notes, such as a reset working directory, arrive in stderr.
  let output = response["stdout"];
  // These fields are not part of the documented hook contract. Check Claude
  // Code's markers too, including notes it may put in stderr.
  for (const text of [output, response["stderr"]]) {
    if (
      typeof text === "string" &&
      (incomplete.test(text) ||
        (response["persistedOutputPath"] === undefined && truncated.test(text)))
    )
      return undefined;
  }
  const path = response["persistedOutputPath"];
  if (path !== undefined) {
    if (typeof path !== "string" || !path.trim()) return undefined;
    output = persistedOutput(path, cwd);
  }
  if (
    typeof output !== "string" ||
    truncated.test(output) ||
    incomplete.test(output)
  )
    return undefined;
  if (/^(?:Error: )?Exit code -?\d+(?:\r?\n|$)/.test(output)) {
    // stdout can imitate a failure marker; it is not an exit status.
    return undefined;
  }
  return { command, exitCode: 0, output };
}

/** The directory the session started in; a Bash `cd` can move the hook's cwd. */
function projectRoot(ctx: Context): string {
  return resolveProjectRoot(
    undefined,
    process.env["CLAUDE_PROJECT_DIR"] || ctx.cwd,
  );
}

function postTool(input: Input, ctx: Context, task: string | undefined): void {
  const run = bashRun(input, ctx.cwd);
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
    `AgentHead: task ${status.task_id} is not verified.`,
    ...whyNotVerified(status).map((line) => `- ${line}`),
    "See ledger_status for the details. Record the change and the checks you ran with the " +
      "agenthead ledger_record tool, then confirm with ledger_status. If it cannot be verified " +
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
          systemMessage: `AgentHead: task ${status.task_id} is still not verified (${whyNotVerified(status).join("; ")}).`,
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
    throw new CommandError("agenthead hook takes one hook: post-tool or stop");
  }
  const task =
    parsed.values.task?.trim() || process.env["AGENTHEAD_TASK"]?.trim() || "";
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
    ctx.stderr.write(`agenthead hook ${name}: ${message}; continuing\n`);
  }
}
