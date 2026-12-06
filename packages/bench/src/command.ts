import { agentLaunch } from "@agenthead/conductor";
import { spawn } from "node:child_process";
import { constants } from "node:fs";
import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join, resolve, sep } from "node:path";
import { activeAgents, killProcessGroup } from "./processes.js";

export const COMMAND_TIMEOUT_MS = 60_000;
export const COMMAND_MAX_TIMEOUT_MS = 1_800_000;
export const COMMAND_OUTPUT_BYTES = 100_000;

export interface CommandSandbox {
  kind: "sandbox-exec" | "bwrap";
  executable: string;
}

/** No home, cache, temporary parents, task sets or network are granted access. */
export function macSandboxProfile(
  workspace: string,
  privatePaths: readonly string[] = [],
): string {
  const path = (value: string) => JSON.stringify(value);
  const system = [
    "/bin",
    "/sbin",
    "/usr",
    "/System",
    "/Library/Apple",
    "/Library/Developer/CommandLineTools",
    "/opt/homebrew",
    "/private/var/db/dyld",
    "/private/var/db/timezone",
    dirname(process.execPath),
  ];
  return [
    "(version 1)",
    "(deny default)",
    "(deny network*)",
    "(allow process-exec process-fork)",
    "(allow signal (target same-sandbox))",
    "(allow sysctl-read)",
    '(allow file-read* (literal "/"))',
    `(allow file-read-metadata file-test-existence (path-ancestors ${path(workspace)}))`,
    `(allow file-read* file-test-existence file-map-executable ${system.map((p) => `(subpath ${path(p)})`).join(" ")})`,
    `(allow file-read* file-test-existence file-write* file-map-executable (subpath ${path(workspace)}))`,
    '(allow file-read* file-write* (literal "/dev/null") (literal "/dev/zero") (literal "/dev/random") (literal "/dev/urandom") (subpath "/dev/fd"))',
    ...privatePaths.map(
      (p) =>
        `(deny file-read* file-test-existence file-write* file-map-executable (subpath ${path(p)}))`,
    ),
  ].join("\n");
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

export async function sandboxInvocation(
  sandbox: CommandSandbox,
  workspace: string,
  argv: string[],
  privatePaths: readonly string[] = [],
): Promise<string[]> {
  workspace = await realpath(workspace);
  privatePaths = await Promise.all(
    privatePaths.map((p) => realpath(p).catch(() => resolve(p))),
  );
  if (sandbox.kind === "sandbox-exec")
    return [
      sandbox.executable,
      "-p",
      macSandboxProfile(workspace, privatePaths),
      "--",
      ...argv,
    ];
  const args = [
    sandbox.executable,
    "--die-with-parent",
    "--new-session",
    "--unshare-pid",
    "--unshare-ipc",
    "--unshare-uts",
    "--unshare-net",
  ];
  // Mount only runtime files. In particular, never bind /, /home, /tmp or /var.
  const system = [
    ...new Set([
      "/usr",
      "/bin",
      "/sbin",
      "/lib",
      "/lib64",
      "/etc/ld.so.cache",
      "/etc/alternatives",
      dirname(await realpath(process.execPath)),
    ]),
  ];
  const mounted: string[] = [];
  for (const path of system) {
    if (await exists(path)) {
      args.push("--ro-bind", path, path);
      mounted.push(path);
    }
  }
  // Also mask protected roots when a caller placed them under a runtime mount.
  for (const path of privatePaths)
    if (mounted.some((p) => path === p || path.startsWith(p + sep)))
      args.push("--tmpfs", path, "--remount-ro", path);
  args.push(
    "--proc",
    "/proc",
    "--dev",
    "/dev",
    "--bind",
    workspace,
    workspace,
    "--chdir",
    workspace,
    "--remount-ro",
    "/",
    "--",
    ...argv,
  );
  return args;
}

/** Executable presence is insufficient: nested sandboxes/kernel policy can refuse it. */
export async function detectCommandSandbox(): Promise<
  CommandSandbox | undefined
> {
  const kind =
    process.platform === "darwin"
      ? "sandbox-exec"
      : process.platform === "linux"
        ? "bwrap"
        : undefined;
  if (!kind) return undefined;
  const candidates =
    kind === "sandbox-exec"
      ? ["/usr/bin/sandbox-exec"]
      : (process.env.PATH ?? "/usr/bin:/bin")
          .split(delimiter)
          .filter(Boolean)
          .map((p) => resolve(p, "bwrap"));
  for (const executable of candidates) {
    try {
      await access(executable, constants.X_OK);
    } catch {
      continue;
    }
    const sandbox: CommandSandbox = { kind, executable };
    const workspace = await mkdtemp(join(tmpdir(), "agenthead-sandbox-probe-"));
    try {
      const result = await runWorkspaceCommand(
        workspace,
        [
          "node",
          "-e",
          "const fs = require('node:fs'); fs.writeFileSync('probe', 'ok'); fs.unlinkSync('probe');",
        ],
        5000,
        {},
        sandbox,
      );
      if (result.exitCode === 0) return sandbox;
    } catch {
      /* Unavailable; never silently fall back after selecting a sandbox. */
    } finally {
      await rm(workspace, { recursive: true, force: true, maxRetries: 10 });
    }
  }
  return undefined;
}

export interface CommandResult {
  exitCode: number | null;
  reason: "exited" | "timeout" | "output_limit";
  output: string;
}

/** Bounded argv execution, optionally confined by the preflighted platform sandbox. */
export async function runWorkspaceCommand(
  workspace: string,
  argv: unknown,
  timeoutMs: number = COMMAND_TIMEOUT_MS,
  env: NodeJS.ProcessEnv = {},
  sandbox?: CommandSandbox,
  privatePaths: readonly string[] = [],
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
  let command = [
    argv[0] === "node" ? process.execPath : argv[0],
    ...argv.slice(1),
  ] as string[];
  if (sandbox) {
    command = await sandboxInvocation(
      sandbox,
      workspace,
      command,
      privatePaths,
    );
    env = {
      ...env,
      HOME: await realpath(workspace),
      TMPDIR: await realpath(workspace),
      TMP: await realpath(workspace),
      TEMP: await realpath(workspace),
    };
  }
  return new Promise((resolve, reject) => {
    const launch = agentLaunch(command[0]!, command.slice(1), env, workspace);
    const child = spawn(launch.command, launch.args, {
      ...launch.options,
      cwd: workspace,
      env,
      shell: false,
      detached: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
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
      // A command must not leave background children alive during scoring.
      killProcessGroup(child);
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
