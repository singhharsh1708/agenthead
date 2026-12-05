import { spawn } from "node:child_process";
import { activeAgents, killProcessGroup } from "./processes.js";

export const COMMAND_TIMEOUT_MS = 60_000;
export const COMMAND_MAX_TIMEOUT_MS = 1_800_000;
export const COMMAND_OUTPUT_BYTES = 100_000;

export interface CommandResult {
  exitCode: number | null;
  reason: "exited" | "timeout" | "output_limit";
  output: string;
}

/** argv execution with bounded memory/time; the workspace is a cwd, not a sandbox. */
export async function runWorkspaceCommand(
  workspace: string,
  argv: unknown,
  timeoutMs: number = COMMAND_TIMEOUT_MS,
  env: NodeJS.ProcessEnv = {},
): Promise<CommandResult> {
  if (
    !Array.isArray(argv) ||
    !argv.length ||
    argv.some((arg) => typeof arg !== "string" || arg.includes("\0")) ||
    !argv[0].trim()
  )
    throw new Error("argv must be a nonempty string array, without NUL bytes");
  if (
    !Number.isFinite(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > COMMAND_MAX_TIMEOUT_MS
  )
    throw new Error(
      "Command timeout must be positive and at most 1800 seconds",
    );
  return new Promise((resolve, reject) => {
    const child = spawn(
      argv[0] === "node" ? process.execPath : argv[0],
      argv.slice(1),
      {
        cwd: workspace,
        env,
        shell: false,
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    activeAgents.add(child);
    let reason: CommandResult["reason"] = "exited";
    const chunks: Buffer[] = [];
    let kept = 0;
    const stop = (why: CommandResult["reason"]) => {
      if (reason !== "exited") return;
      reason = why;
      killProcessGroup(child);
    };
    const timer = setTimeout(() => stop("timeout"), timeoutMs);
    const collect = (chunk: Buffer) => {
      if (reason !== "exited") return;
      const left = COMMAND_OUTPUT_BYTES - kept;
      chunks.push(chunk.subarray(0, left));
      kept += Math.min(left, chunk.length);
      if (chunk.length > left) stop("output_limit");
    };
    child.stdout.on("data", collect);
    child.stderr.on("data", collect);
    let spawnError: Error | undefined;
    child.once("error", (error) => {
      spawnError = error;
    });
    child.once("close", (exitCode) => {
      clearTimeout(timer);
      activeAgents.delete(child);
      if (spawnError) {
        reject(spawnError);
        return;
      }
      resolve({
        exitCode,
        reason,
        output: Buffer.concat(chunks)
          .toString("utf8")
          .replace(/\uFFFD$/, ""),
      });
    });
  });
}
