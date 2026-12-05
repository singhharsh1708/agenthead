import { spawn } from "node:child_process";
import type { AgentAdapter } from "./agents.js";

/** Bridge to a trusted local executable while the shared agent registry lands. */
export function createCommandAgent(command: readonly string[]): AgentAdapter {
  if (
    !command.length ||
    command.some((arg) => typeof arg !== "string") ||
    !command[0]
  )
    throw new Error(
      "command must be a nonempty array of executable and arguments",
    );
  return {
    name: "command",
    // Spawn reports executable/permission errors, without running a probe command.
    available: async () => true,
    run: (request) =>
      new Promise((resolve, reject) => {
        const child = spawn(command[0]!, command.slice(1), {
          cwd: request.cwd,
          env: {
            ...process.env,
            ...request.env,
            CORTEX_MODEL: request.model,
            CORTEX_EFFORT: request.effort ?? "",
          },
          detached: process.platform !== "win32",
          stdio: ["pipe", "pipe", "pipe"],
        });
        let stdoutTail = "";
        let stderrTail = "";
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          try {
            if (process.platform !== "win32" && child.pid)
              process.kill(-child.pid, "SIGKILL");
            else child.kill("SIGKILL");
          } catch {
            /* process already exited */
          }
        }, request.timeoutMs ?? 300_000);
        child.stdout.on("data", (chunk: Buffer) => {
          stdoutTail = (stdoutTail + chunk.toString()).slice(-16_384);
        });
        child.stderr.on("data", (chunk: Buffer) => {
          stderrTail = (stderrTail + chunk.toString()).slice(-16_384);
        });
        child.on("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.on("close", (code) => {
          clearTimeout(timer);
          resolve({
            exitCode: timedOut ? 124 : (code ?? 1),
            changedFiles: [],
            stdoutTail,
            stderrTail: timedOut
              ? `Agent timed out\n${stderrTail}`
              : stderrTail,
          });
        });
        child.stdin.on("error", () => {
          /* early process exit; close/error reports it */
        });
        child.stdin.end(request.prompt);
      }),
  };
}
