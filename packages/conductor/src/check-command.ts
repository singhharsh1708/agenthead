import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { killProcessGroup } from "@agenthead/core";
import { messageTail, scrubFinalMessage } from "./output.js";
import { activeAgents, executable } from "./processes.js";
import { agentLaunch } from "./windows-launch.js";

export interface CheckCommandResult {
  /** The argv, joined with spaces, for logs and the ledger. */
  command: string;
  /** Null when killed by a signal or when the command could not start. */
  exitCode: number | null;
  timedOut: boolean;
  /** Combined stdout and stderr tail, scrubbed of credentials. */
  output: string;
}

export interface CheckCommandOptions {
  cwd: string;
  timeoutMs: number;
  env?: Readonly<NodeJS.ProcessEnv>;
}

const OUTPUT_KEEP_BYTES = 64 * 1024;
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
  const finish = (
    exitCode: number | null,
    timedOut: boolean,
    raw: string,
  ): CheckCommandResult => {
    rmSync(cache, { recursive: true, force: true, maxRetries: 10 });
    return {
      command,
      exitCode,
      timedOut,
      output: scrubFinalMessage(raw, env, [], (text) =>
        messageTail(text, OUTPUT_KEEP_BYTES),
      ),
    };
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
  return new Promise((done) => {
    let text = "";
    let timedOut = false;
    let failure = "";
    const append = (chunk: Buffer) => {
      text += chunk.toString("utf8");
      if (text.length > OUTPUT_KEEP_BYTES * 4)
        text = text.slice(-OUTPUT_KEEP_BYTES * 2);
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
      done(
        finish(
          failure ? null : code,
          timedOut,
          failure ? `${failure}\n${text}` : text,
        ),
      );
    });
  });
}
