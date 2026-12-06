import { spawn, type ChildProcess } from "node:child_process";
import { resolve } from "node:path";
import { agentLaunch } from "./windows-launch.js";

export { killProcessGroup } from "@agenthead/core";
import { killProcessGroup } from "@agenthead/core";

/** Native agents in flight, also stopped by the CLI signal handler. */
export const activeAgents = new Set<ChildProcess>();

export function killActiveAgents(): void {
  for (const child of activeAgents) killProcessGroup(child);
  activeAgents.clear();
}

/** Resolve configured paths before changing cwd; bare commands use PATH. */
export function executable(value: string): string {
  return /[/\\]/.test(value) ? resolve(value) : value;
}

/** Common process, stdin and close handling for native adapters. */
export function startAgentProcess(
  binary: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; prompt: string },
) {
  const launch = agentLaunch(
    executable(binary),
    args,
    options.env,
    options.cwd,
  );
  const child = spawn(launch.command, launch.args, {
    ...launch.options,
    cwd: options.cwd,
    env: options.env,
    stdio: ["pipe", "pipe", "pipe"],
    // POSIX cleanup needs a process group. Windows uses taskkill /T instead;
    // detaching cmd.exe there prevents it from relaying piped stdin and EOF.
    detached: process.platform !== "win32",
    shell: false,
  });
  activeAgents.add(child);
  let stdinError: Error | undefined;
  child.stdin.on("error", (error: Error) => (stdinError = error));
  const closed = new Promise<{
    code: number | null;
    signal?: NodeJS.Signals | null;
    error?: Error;
  }>((done) => {
    // Even a spawn error emits close; wait for all pipes before cleanup.
    let error: Error | undefined;
    child.once("error", (value) => (error = value));
    child.once("close", (code, signal) => done({ code, signal, error }));
  });
  child.stdin.end(options.prompt, "utf8");
  return { child, closed, stdinError: () => stdinError };
}
