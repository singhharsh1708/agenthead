import type { ChildProcess } from "node:child_process";

export function killProcessGroup(
  child: ChildProcess,
  signal: NodeJS.Signals = "SIGKILL",
): void {
  try {
    if (process.platform === "win32" || child.pid === undefined) {
      child.kill(signal);
    } else {
      // The child leads its own process group, so this reaches its children too.
      process.kill(-child.pid, signal);
    }
  } catch {
    // Already gone.
  }
}

/** Native agents in flight, also stopped by the CLI signal handler. */
export const activeAgents = new Set<ChildProcess>();

export function killActiveAgents(): void {
  for (const child of activeAgents) killProcessGroup(child);
  activeAgents.clear();
}
