import { spawnSync, type ChildProcess } from "node:child_process";
import { join } from "node:path";

export function killProcessGroup(
  child: ChildProcess,
  signal: NodeJS.Signals = "SIGKILL",
): void {
  try {
    if (process.platform === "win32" && child.pid !== undefined) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      spawnSync(
        join(
          process.env.SystemRoot || "C:\\Windows",
          "System32",
          "taskkill.exe",
        ),
        ["/pid", String(child.pid), "/T", "/F"],
        { stdio: "ignore", windowsHide: true, timeout: 5000 },
      );
    } else if (child.pid === undefined) {
      child.kill(signal);
    } else {
      // The child leads its own process group, so this reaches its children too.
      process.kill(-child.pid, signal);
    }
  } catch {
    // Already gone.
  }
}
