import { execFileSync } from "node:child_process";
import { agentLaunch, type CheckExecution } from "@agenthead/core";
import {
  chmodSync,
  writeFileSync,
  statSync,
  realpathSync,
  symlinkSync as fsSymlinkSync,
} from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { skipLocally, symlinkUnavailable } from "./capabilities.js";

/** Canonicalize Windows 8.3 aliases as well as symlinks before comparing paths. */
export const canonicalPath = (path: string) =>
  process.platform === "win32" ? realpathSync.native(path) : path;

/** Portable spelling for comparisons that explicitly expect slash-separated paths. */
export const slashPath = (path: string) =>
  process.platform === "win32" ? path.replaceAll("\\", "/") : path;

export const executablePath = (path: string) =>
  process.platform === "win32" ? `${path}.cmd` : path;

/** A real Node program plus an npm-style shim, without relying on a POSIX shell. */
export function writeNodeExecutable(path: string, body: string): void {
  if (process.platform === "win32") {
    const script = `${path}.cjs`;
    writeFileSync(script, body);
    writeFileSync(
      path,
      `@echo off\r\n@set "dp0=%~dp0"\r\n"${process.execPath}" "%dp0%\\${basename(script)}" %*\r\n`,
    );
  } else {
    writeFileSync(path, `#!${process.execPath}\n${body}`);
    chmodSync(path, 0o755);
  }
}

export function writeNodeLauncher(
  path: string,
  script: string,
  args: string[],
  forwardArgs = false,
): void {
  writeNodeExecutable(
    path,
    `process.argv = [process.execPath, ${JSON.stringify(script)}, ...${JSON.stringify(args)}${forwardArgs ? ", ...process.argv.slice(2)" : ""}];\nimport(${JSON.stringify(pathToFileURL(script).href)});\n`,
  );
}

// Async reads work for anonymous Windows pipes as well as POSIX descriptors.
export const readStdin = `let stdin = ''; process.stdin.setEncoding('utf8'); for await (const chunk of process.stdin) stdin += chunk;`;

/** Windows needs the link kind even when a directory target already exists. */
export function symlinkSync(
  target: string,
  path: string,
  type?: Parameters<typeof fsSymlinkSync>[2],
): void {
  try {
    fsSymlinkSync(target, path, type ?? linkType(target, path));
  } catch (error) {
    if (
      process.platform === "win32" &&
      (error as NodeJS.ErrnoException).code === "EPERM"
    )
      skipLocally(symlinkUnavailable);
    throw error;
  }
}
export async function symlink(
  target: string,
  path: string,
  type?: Parameters<typeof fsSymlinkSync>[2],
): Promise<void> {
  symlinkSync(target, path, type);
}
function linkType(target: string, path: string): "dir" | "file" | undefined {
  if (process.platform !== "win32") return undefined;
  try {
    return statSync(resolve(dirname(path), target)).isDirectory()
      ? "dir"
      : "file";
  } catch {
    return "file";
  }
}

export const signalArgs = (script: string, args: string[]) =>
  process.platform === "win32"
    ? [
        "-e",
        `process.on('message', () => process.emit('SIGTERM')); process.argv = [process.execPath, ...process.argv.slice(1)]; import(${JSON.stringify(pathToFileURL(script).href)});`,
        script,
        ...args,
      ]
    : [script, ...args];

export function execTestCommand(
  command: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; encoding: "utf8" },
): string {
  const launch = agentLaunch(command, args, options.env, options.cwd);
  return execFileSync(launch.command, launch.args, {
    ...options,
    ...launch.options,
  });
}

export const hangingTree = (pidFile: string) => [
  "node",
  "-e",
  `const {spawn} = require('node:child_process'); spawn(process.execPath, ['-e', ${JSON.stringify(`require('node:fs').writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); setInterval(() => {}, 1000);`)}], {stdio: 'inherit'}); setInterval(() => {}, 1000);`,
];

/**
 * Wait until each process has exited. Windows' taskkill returns once
 * termination starts, so a process can still look alive right after it.
 * EPERM means the PID now belongs to another user's process.
 */
export async function waitForExit(
  pids: readonly number[],
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (const pid of pids) {
    for (;;) {
      try {
        process.kill(pid, 0);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ESRCH" || code === "EPERM") break;
        throw error;
      }
      if (Date.now() > deadline)
        throw new Error(`Process ${pid} still running after ${timeoutMs} ms`);
      await new Promise((done) => setTimeout(done, 50));
    }
  }
}

/** Executor-owned fields for ledger fixtures; never substitutes for a real check. */
export function executionFixture(
  overrides: Partial<CheckExecution> = {},
): CheckExecution {
  return {
    check_id: "fixture-check",
    argv: ["npm", "test"],
    cwd: "/fixture",
    treeDigest: "a".repeat(64),
    afterDigest: "a".repeat(64),
    signal: null,
    timedOut: false,
    stdoutHash: "b".repeat(64),
    stderrHash: "c".repeat(64),
    outputTruncated: false,
    countSource: "exit_code",
    ...overrides,
  };
}
