import { agentLaunch } from "@agenthead/conductor";
import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { basename, delimiter, isAbsolute, join } from "node:path";
import { promisify } from "node:util";
import { checkEnvironment, type Task } from "./tasks.js";

const exec = promisify(execFile);

/** Share a checked interpreter with scoring and all routed agent roles. */
export async function pythonToolchain(
  task: Task,
  workspace: string,
  bin: string,
): Promise<{ task: Task; agentEnv?: NodeJS.ProcessEnv }> {
  const command = task.check[0] ?? "";
  if (!/^python(?:\d+(?:\.\d+)*)?(?:\.exe|\.cmd)?$/i.test(basename(command)))
    return { task };

  // Explicit check interpreters win; a bare command can opt into a venv.
  const selected =
    basename(command) === command
      ? process.env.AGENTHEAD_BENCH_PYTHON || command
      : command;
  const env = checkEnvironment(task);
  const needsPytest = task.check.some(
    (arg, i) => arg === "-m" && task.check[i + 1] === "pytest",
  );
  let python: string;
  try {
    // Use scoring's sanitized environment and isolation flags. Do not run or
    // expose the hidden check itself, or include its output in agent prompts.
    const launch = agentLaunch(
      selected,
      [
        "-I",
        "-B",
        "-c",
        `${needsPytest ? "import pytest; " : ""}import sys; print(sys.executable)`,
      ],
      env,
      workspace,
    );
    const { stdout } = await exec(launch.command, launch.args, {
      ...launch.options,
      cwd: workspace,
      env,
      timeout: 10_000,
      maxBuffer: 4096,
    });
    python = stdout.trim();
    if (!isAbsolute(python))
      throw new Error("Expected an absolute interpreter");
  } catch {
    throw new Error(
      `Python toolchain unavailable for task ${task.id}: ${selected} must run${needsPytest ? " with pytest installed" : ""} (-I -B). Prepare a venv and put its bin directory on PATH or set AGENTHEAD_BENCH_PYTHON to its absolute Python interpreter before starting a routed run.`,
    );
  }

  await mkdir(bin, { recursive: true });
  // Launch the original path rather than symlinking Python: a symlink in this
  // directory can lose the venv's pyvenv.cfg and its installed packages.
  const quoted = `'${python.replaceAll("'", "'\\''")}'`;
  for (const name of ["python", "python3"])
    await writeFile(
      join(bin, process.platform === "win32" ? `${name}.cmd` : name),
      process.platform === "win32"
        ? `@"${python}" %*\r\n`
        : `#!/bin/sh\nexec ${quoted} "$@"\n`,
      {
        mode: 0o755,
      },
    );
  return {
    task: { ...task, check: [python, ...task.check.slice(1)] },
    // Keep native agent/MCP executables available; the launchers pin Python
    // independently of the rest of the agent's inherited PATH.
    agentEnv: { PATH: [bin, process.env.PATH ?? ""].join(delimiter) },
  };
}
