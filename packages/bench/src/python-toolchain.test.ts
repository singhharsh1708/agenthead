import { requirePython3 } from "../../../test/capabilities.js";
import { execTestCommand } from "../../../test/helpers.js";
import { execFileSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { pythonToolchain } from "./python-toolchain.js";
import { checkWorkspace, type Task } from "./tasks.js";

let scratch: string | undefined;
afterEach(async () => {
  if (scratch)
    await rm(scratch, { recursive: true, force: true, maxRetries: 10 });
});

it("preserves a real venv's packages in agent launchers and isolated scoring", async () => {
  requirePython3();
  scratch = await mkdtemp(join(tmpdir(), "bench-python-toolchain-"));
  const venv = join(scratch, "venv with a ' quote");
  execFileSync("python3", ["-m", "venv", "--without-pip", venv]);
  const python = join(
    venv,
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python3",
  );
  const sitePackages = execFileSync(
    python,
    [
      "-I",
      "-B",
      "-c",
      "import sysconfig; print(sysconfig.get_path('purelib'))",
    ],
    { encoding: "utf8" },
  ).trim();
  // A deterministic stand-in for the package avoids network/pip dependencies
  // while testing actual Python imports, isolation and venv discovery.
  await writeFile(
    join(sitePackages, "pytest.py"),
    "if __name__ == '__main__':\n    print('pytest venv-package')\n",
  );
  const workspace = join(scratch, "workspace");
  await mkdir(workspace);
  await writeFile(
    join(workspace, "check.py"),
    `import os, pytest, sys\nassert os.path.realpath(sys.prefix) == os.path.realpath(${JSON.stringify(venv)})\n`,
  );
  const task: Task = {
    id: "python-venv",
    group: "python",
    prompt: "Test",
    fixture: workspace,
    check: [python, "-I", "-B", "check.py"],
  };
  const prepared = await pythonToolchain(
    task,
    workspace,
    join(scratch, "launchers"),
  );
  for (const command of ["python", "python3"])
    expect(
      execTestCommand(command, ["-I", "-B", "-m", "pytest", "--version"], {
        cwd: workspace,
        env: { ...process.env, ...prepared.agentEnv },
        encoding: "utf8",
      }).trim(),
    ).toBe("pytest venv-package");
  expect(await checkWorkspace(prepared.task, workspace)).toBe("passed");
}, 15_000);

it("does not require pytest for a Python check that uses only the standard library", async () => {
  requirePython3();
  scratch = await mkdtemp(join(tmpdir(), "bench-python-stdlib-"));
  const venv = join(scratch, "venv");
  execFileSync("python3", ["-m", "venv", "--without-pip", venv]);
  const python = join(
    venv,
    process.platform === "win32" ? "Scripts/python.exe" : "bin/python3",
  );
  const workspace = join(scratch, "workspace");
  await mkdir(workspace);
  await writeFile(
    join(workspace, "check.py"),
    "import sys; assert sys.version_info.major == 3\n",
  );
  const task: Task = {
    id: "stdlib",
    group: "python",
    prompt: "Test",
    fixture: workspace,
    check: [python, "-I", "-B", "check.py"],
  };
  const prepared = await pythonToolchain(task, workspace, join(scratch, "bin"));
  expect(await checkWorkspace(prepared.task, workspace)).toBe("passed");
  await expect(
    pythonToolchain(
      { ...task, check: [python, "-m", "pytest"] },
      workspace,
      join(scratch, "bin"),
    ),
  ).rejects.toThrow(/pytest installed.*venv.*PATH.*AGENTHEAD_BENCH_PYTHON/);
}, 15_000);
