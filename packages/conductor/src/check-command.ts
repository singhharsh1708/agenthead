import {
  appendFileSync,
  lstatSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import {
  killProcessGroup,
  type CheckExecution,
  type EvidenceStore,
} from "@agenthead/core";
import { messageTail, scrubFinalMessage } from "./output.js";
import { activeAgents, executable } from "./processes.js";
import { agentLaunch } from "./windows-launch.js";

export interface CheckCommandResult extends CheckExecution {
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
  /** Root of the submitted tree when cwd is a subdirectory. */
  treeRoot?: string;
  /** Digest captured by the conductor immediately after building the copy. */
  treeDigest?: string;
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

/** Hash file bytes, modes and links without following links or spawning Git. */
export function checkTreeDigest(cwd: string): string {
  const hash = createHash("sha256");
  const visit = (path: string, local: string) => {
    for (const name of readdirSync(path).sort()) {
      // These hold conductor evidence and repository metadata, not submitted code.
      if (name === ".git" || name === ".agenthead" || name === "__pycache__")
        continue;
      const absolute = join(path, name);
      const relative = local ? `${local}/${name}` : name;
      const stat = lstatSync(absolute);
      const kind = stat.isSymbolicLink()
        ? "link"
        : stat.isDirectory()
          ? "dir"
          : "file";
      hash.update(JSON.stringify([relative, kind, stat.mode & 0o777]));
      if (stat.isSymbolicLink())
        hash.update(JSON.stringify(readlinkSync(absolute)));
      else if (stat.isDirectory()) visit(absolute, relative);
      else if (stat.isFile())
        hash.update(
          createHash("sha256").update(readFileSync(absolute)).digest(),
        );
    }
  };
  visit(cwd, "");
  return hash.digest("hex");
}

/** Counts are runner output data; only the executor supplies process facts. */
export function checkCounts(
  output: string,
): Pick<CheckExecution, "countSource" | "collected" | "skipped"> {
  const text = stripVTControlCharacters(output);
  // pytest and cargo print one summary per suite; cargo can have several targets.
  const rust = [
    ...text.matchAll(
      /^test result: .*? (\d+) passed; (\d+) failed; (\d+) ignored;/gm,
    ),
  ];
  if (rust.length)
    return {
      countSource: "runner",
      collected: rust.reduce(
        (n, m) => n + Number(m[1]) + Number(m[2]) + Number(m[3]),
        0,
      ),
      skipped: rust.reduce((n, m) => n + Number(m[3]), 0),
    };
  const lines = text.split(/\r?\n/);
  let counts: ReturnType<typeof checkCounts> | undefined;
  for (const line of lines) {
    if (
      /no test(?:s| files) (?:ran|collected|found)|collected 0 (?:items|tests)|\[no test files\]|\[no tests to run\]/i.test(
        line,
      )
    ) {
      counts = { countSource: "runner", collected: 0, skipped: 0 };
      continue;
    }
    if (/^\s*Tests:/.test(line)) {
      const total = /(\d+) total/.exec(line);
      if (total)
        counts = {
          countSource: "runner",
          collected: Number(total[1]),
          skipped:
            Number(/(\d+) skipped/.exec(line)?.[1] ?? 0) +
            Number(/(\d+) todo/.exec(line)?.[1] ?? 0),
        };
    } else if (/^\s*Tests\s+/.test(line)) {
      const total = /\((\d+)\)\s*$/.exec(line);
      if (total)
        counts = {
          countSource: "runner",
          collected: Number(total[1]),
          skipped:
            Number(/(\d+) skipped/.exec(line)?.[1] ?? 0) +
            Number(/(\d+) todo/.exec(line)?.[1] ?? 0),
        };
    } else if (
      /^(?:=+\s*)?\d+ (?:passed|failed|skipped|deselected|xfailed|xpassed|error)/.test(
        line.trim(),
      )
    ) {
      const terms = [
        ...line.matchAll(
          /(\d+) (passed|failed|skipped|xfailed|xpassed|errors?)\b/g,
        ),
      ];
      if (terms.length || /\d+ deselected/.test(line))
        counts = {
          countSource: "runner",
          collected: terms.reduce((n, m) => n + Number(m[1]), 0),
          skipped: terms
            .filter((m) => m[2] === "skipped" || m[2] === "xfailed")
            .reduce((n, m) => n + Number(m[1]), 0),
        };
    }
  }
  // Verbose Go output exposes test counts; non-verbose output falls back to exit code.
  const go = [...text.matchAll(/^\s*--- (PASS|FAIL|SKIP): /gm)];
  if (go.length)
    return {
      countSource: "runner",
      collected: go.length,
      skipped: go.filter((m) => m[1] === "SKIP").length,
    };
  return counts ?? { countSource: "exit_code" };
}

/** Check applicability using executor-owned fields, never CHECK lines. */
export function requiredCheckFailure(
  result: CheckCommandResult,
  argv: readonly string[],
  cwd: string,
  treeDigest: string,
): string | undefined {
  if (JSON.stringify(result.argv) !== JSON.stringify(argv)) return "wrong argv";
  try {
    if (result.cwd !== realpathSync.native(cwd)) return "wrong cwd";
  } catch {
    return "cwd unavailable";
  }
  if (result.treeDigest !== treeDigest) return "tree digest mismatch";
  if (result.timedOut) return "timed out";
  if (result.signal !== null || result.exitCode !== 0)
    return "command did not pass";
  if (result.outputTruncated && result.countSource === "exit_code")
    return "output truncated without test counts";
  if (
    result.countSource === "exit_code" &&
    argv.some(
      (part, index) =>
        /(?:^|[/\\])(?:pytest|vitest|jest)(?:\.cmd|\.exe|\.[cm]?js|\.py)?$/.test(
          part,
        ) ||
        (/(?:^|[/\\])cargo(?:\.exe)?$/.test(part) &&
          argv[index + 1] === "test") ||
        (/(?:^|[/\\])go(?:\.exe)?$/.test(part) &&
          argv[index + 1] === "test" &&
          argv.includes("-v")),
    )
  )
    return "missing test summary";
  if (result.collected === 0) return "zero tests collected";
  if (
    result.collected !== undefined &&
    (result.skipped ?? 0) >= result.collected
  )
    return "all tests skipped";
  return undefined;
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
  argv = [...argv];
  if (!argv.length || !argv[0]?.trim())
    throw new TypeError("A check needs a non-empty argv");
  const startedAt = performance.now();
  const command = argv.join(" ");
  const executionCwd = realpathSync.native(options.cwd);
  const treeRoot = realpathSync.native(options.treeRoot ?? executionCwd);
  const treeDigest = options.treeDigest ?? checkTreeDigest(treeRoot);
  const check_id = randomUUID();
  const stdout = createHash("sha256");
  const stderr = createHash("sha256");
  let outputTruncated = false;
  let counts: ReturnType<typeof checkCounts> = { countSource: "exit_code" };
  const totals = {
    cargo: { collected: 0, skipped: 0 },
    go: { collected: 0, skipped: 0 },
  };
  const parseLine = (raw: string) => {
    const line = stripVTControlCharacters(raw);
    const parsed = checkCounts(line);
    if (parsed.countSource !== "runner") return;
    const family = /^test result:/.test(line)
      ? "cargo"
      : /^\s*--- (?:PASS|FAIL|SKIP):/.test(line)
        ? "go"
        : undefined;
    if (family) {
      totals[family].collected += parsed.collected ?? 0;
      totals[family].skipped += parsed.skipped ?? 0;
      counts = { countSource: "runner", ...totals[family] };
    } else if (totals.go.collected === 0 || !/\[no test/.test(line))
      counts = parsed;
  };
  const cache = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-pycache-")),
  );
  const env = { ...checkEnvironment(options.env), PYTHONPYCACHEPREFIX: cache };
  const capture = join(cache, "check-output");
  const finish = (
    exitCode: number | null,
    timedOut: boolean,
    raw: string,
    signal: NodeJS.Signals | null = null,
  ): CheckCommandResult => {
    // True only when capture dropped bytes (beyond the retained head and
    // tail); a long output that was captured whole is not truncated, even
    // though agents see a bounded view of it.
    const truncated = outputTruncated;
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
      let afterDigest = "";
      try {
        afterDigest = checkTreeDigest(treeRoot);
      } catch {
        /* Keep an empty observational digest when the disposable tree is unavailable. */
      }
      return {
        check_id,
        argv: [...argv],
        cwd: executionCwd,
        treeRoot,
        durationMs: performance.now() - startedAt,
        treeDigest,
        afterDigest,
        signal,
        stdoutHash: stdout.digest("hex"),
        stderrHash: stderr.digest("hex"),
        outputTruncated: truncated,
        ...counts,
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
    const pending = { stdout: "", stderr: "" };
    const append = (
      stream: "stdout" | "stderr",
      hash: ReturnType<typeof createHash>,
      chunk: Buffer,
    ) => {
      // Hashes and runner counts see the whole stream, not just head and tail.
      hash.update(chunk);
      pending[stream] += chunk.toString("utf8");
      const lines = pending[stream].split(/\r?\n/);
      pending[stream] = lines.pop()!;
      for (const line of lines) parseLine(line);
      // A single oversized line is not a runner summary.
      if (pending[stream].length > OUTPUT_KEEP_BYTES) pending[stream] = "";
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
    started.stdout!.on("data", (chunk: Buffer) =>
      append("stdout", stdout, chunk),
    );
    started.stderr!.on("data", (chunk: Buffer) =>
      append("stderr", stderr, chunk),
    );
    started.once("error", (error) => (failure = error.message));
    const timer = setTimeout(() => {
      timedOut = true;
      killProcessGroup(started);
    }, options.timeoutMs);
    started.once("close", (code, signal) => {
      clearTimeout(timer);
      activeAgents.delete(started);
      parseLine(pending.stdout);
      parseLine(pending.stderr);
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
        if (truncated) outputTruncated = true;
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
            signal,
          ),
        );
      } catch (error) {
        rmSync(cache, { recursive: true, force: true, maxRetries: 10 });
        reject(error);
      }
    });
  });
}
