import {
  appendFileSync,
  readFileSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { killProcessGroup, type EvidenceStore } from "@agenthead/core";
import { messageTail, scrubFinalMessage } from "./output.js";
import { activeAgents, executable } from "./processes.js";
import { agentLaunch } from "./windows-launch.js";

export interface CheckCommandResult {
  /** The argv, joined with spaces, for logs and the ledger. */
  command: string;
  /** Null when killed by a signal or when the command could not start. */
  exitCode: number | null;
  timedOut: boolean;
  /** Filtered output tail, or a bounded evidence view when a store is supplied. */
  output: string;
  /** Full filtered capture (head/tail when the capture limit is exceeded). */
  fullOutput?: string;
  evidenceHandle?: string;
}

export interface CheckCommandOptions {
  cwd: string;
  timeoutMs: number;
  env?: Readonly<NodeJS.ProcessEnv>;
  evidenceStore?: EvidenceStore;
}

const OUTPUT_KEEP_BYTES = 4096;
const CAPTURE_HALF_BYTES = 8 * 1024 * 1024;

/** Keep the first failure, a traceback and the final summary within 100 lines. */
export function boundedCheckView(
  command: string,
  exitCode: number | null,
  raw: string,
): string {
  const lines = raw.split("\n");
  const first = lines.findIndex((line) =>
    /FAIL|Error|Assertion|not ok|failed/i.test(line),
  );
  const trace = lines.findIndex((line) => /Traceback|^\s+at /.test(line));
  const excerpt = (start: number, count: number) =>
    lines
      .slice(Math.max(0, start), Math.max(0, start) + count)
      .map((line) => {
        const bytes = Buffer.from(line);
        let end = Math.min(bytes.length, 200);
        while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
        return bytes.subarray(0, end).toString("utf8");
      })
      .join("\n");
  // Reserve the summary before bounding the middle of the view.
  const footer = `\nSummary: ${excerpt(
    lines.findLastIndex((line) => line.trim().length > 0),
    1,
  )}`;
  const header = `Command: ${excerptCommand(command)}\nExit code: ${exitCode}\n`;
  const available = OUTPUT_KEEP_BYTES - Buffer.byteLength(header + footer) - 1;
  const firstView = `First failure:\n${excerpt(first, 8)}`;
  const traceView = `Traceback:\n${trace < 0 ? "(none)" : excerpt(trace, 12)}`;
  return (
    header +
    bytePrefix(firstView, Math.floor(available / 2)) +
    "\n" +
    bytePrefix(traceView, Math.floor(available / 2)) +
    footer
  );
}

function bytePrefix(text: string, limit: number): string {
  const bytes = Buffer.from(text);
  let end = Math.min(bytes.length, limit);
  while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString("utf8");
}

function excerptCommand(command: string): string {
  return bytePrefix(command.replace(/[\r\n]/g, " "), 200);
}

const PROVIDER_KEYS =
  /^(?:(?:ANTHROPIC|OPENAI|CODEX|CURSOR|DEVIN|GEMINI|GOOGLE)_API_KEY|ANTHROPIC_AUTH_TOKEN)$/;

/** The agents' environment minus the model providers' API keys. */
export function checkEnvironment(
  env: Readonly<NodeJS.ProcessEnv> = process.env,
): NodeJS.ProcessEnv {
  return Object.fromEntries(
    Object.entries(env).filter(([name]) => !PROVIDER_KEYS.test(name)),
  );
}

/**
 * Run an argv with no shell, in its own process group, and wait for it. A
 * timeout kills the whole group. The child is registered with the conductor's
 * active processes, so a CLI signal handler can stop it. Windows PATH shims
 * such as npx.cmd are resolved the way the agent adapters resolve them.
 */
export function runCheckCommand(
  argv: readonly string[],
  options: CheckCommandOptions,
): Promise<CheckCommandResult> {
  const command = argv.join(" ");
  const cache = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-pycache-")),
  );
  const env = { ...checkEnvironment(options.env), PYTHONPYCACHEPREFIX: cache };
  const capture = join(cache, "check-output");
  const finish = (
    exitCode: number | null,
    timedOut: boolean,
    raw: string,
  ): CheckCommandResult => {
    try {
      raw = scrubFinalMessage(raw, env, [], (text) => text);
      let evidenceHandle: string | undefined;
      if (options.evidenceStore) {
        const record = options.evidenceStore.put({
          kind: "tool_output",
          raw: Buffer.from(raw),
          source: {
            type: "command",
            command: scrubFinalMessage(command, env, [], (text) => text),
            exit_code: exitCode ?? -1,
          },
          provenance: "executed",
          produced_by: "agenthead-conductor",
          task_id: "check",
        });
        const accepted = options.evidenceStore.getOriginal(record.id);
        evidenceHandle = accepted.handle;
        raw = accepted.bytes.toString("utf8");
      }
      return {
        command,
        exitCode,
        timedOut,
        fullOutput: raw,
        ...(evidenceHandle ? { evidenceHandle } : {}),
        output: evidenceHandle
          ? boundedCheckView(
              scrubFinalMessage(command, env, [], (text) => text),
              exitCode,
              raw,
            )
          : messageTail(raw, OUTPUT_KEEP_BYTES),
      };
    } finally {
      rmSync(cache, { recursive: true, force: true, maxRetries: 10 });
    }
  };
  let child;
  try {
    const launch = agentLaunch(
      executable(argv[0]!),
      argv.slice(1),
      env,
      options.cwd,
    );
    child = spawn(launch.command, launch.args, {
      ...launch.options,
      cwd: options.cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      // POSIX cleanup needs a process group; Windows uses taskkill /T.
      detached: process.platform !== "win32",
      shell: false,
      windowsHide: true,
    });
  } catch (error) {
    return Promise.resolve(
      finish(
        null,
        false,
        error instanceof Error ? error.message : String(error),
      ),
    );
  }
  const started = child;
  activeAgents.add(started);
  return new Promise((done, reject) => {
    let timedOut = false;
    let failure = "";
    let totalBytes = 0;
    let headBytes = 0;
    // Fixed-size ring keeps the most recent bytes without repeatedly copying 8 MiB.
    const tail = Buffer.allocUnsafe(CAPTURE_HALF_BYTES);
    let tailBytes = 0;
    let tailOffset = 0;
    const append = (chunk: Buffer) => {
      totalBytes += chunk.length;
      const head = chunk.subarray(0, CAPTURE_HALF_BYTES - headBytes);
      if (head.length) {
        appendFileSync(capture, head, { mode: 0o600 });
        headBytes += head.length;
      }
      const rest = chunk.subarray(head.length);
      if (rest.length >= tail.length) {
        rest.copy(tail, 0, rest.length - tail.length);
        tailOffset = 0;
        tailBytes = tail.length;
      } else if (rest.length) {
        const first = Math.min(rest.length, tail.length - tailOffset);
        rest.copy(tail, tailOffset, 0, first);
        rest.copy(tail, 0, first);
        tailOffset = (tailOffset + rest.length) % tail.length;
        tailBytes = Math.min(tail.length, tailBytes + rest.length);
      }
    };
    started.stdout!.on("data", append);
    started.stderr!.on("data", append);
    started.once("error", (error) => (failure = error.message));
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(started);
    }, options.timeoutMs);
    started.once("close", (code) => {
      clearTimeout(timer);
      activeAgents.delete(started);
      // Nothing the check started may outlive it.
      if (timedOut) killProcessGroup(started);
      try {
        let head = Buffer.alloc(0);
        try {
          head = readFileSync(capture);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
        const truncated = totalBytes > 2 * CAPTURE_HALF_BYTES;
        const marker = truncated
          ? Buffer.from(
              `\n[Capture truncated: ${totalBytes} total bytes; first and last ${CAPTURE_HALF_BYTES} bytes retained]\n`,
            )
          : Buffer.alloc(0);
        const recent =
          tailBytes < tail.length
            ? tail.subarray(0, tailBytes)
            : Buffer.concat([
                tail.subarray(tailOffset),
                tail.subarray(0, tailOffset),
              ]);
        const text = Buffer.concat([head, marker, recent]).toString("utf8");
        done(
          finish(
            failure ? null : code,
            timedOut,
            failure ? `${failure}\n${text}` : text,
          ),
        );
      } catch (error) {
        rmSync(cache, { recursive: true, force: true, maxRetries: 10 });
        reject(error);
      }
    });
  });
}
