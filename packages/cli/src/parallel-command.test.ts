import { execFileSync, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { constants, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "./cli.js";

const signals = ["SIGINT", "SIGTERM"] as const;

let directory: string;
let repo: string;
let planFile: string;
function git(...args: string[]): string {
  return execFileSync(
    "git",
    ["-c", "commit.gpgSign=false", "-c", "core.hooksPath=/dev/null", ...args],
    { cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
  ).trim();
}
const worker = `
  const fs = require('node:fs');
  const path = require('node:path');
  let prompt = '';
  process.stdin.on('data', chunk => prompt += chunk);
  process.stdin.on('end', () => {
    if (!prompt.includes('File ownership') || process.env.CORTEX_MODEL !== 'fake-model' || process.env.CORTEX_EFFORT !== 'low') process.exit(7);
    fs.writeFileSync(path.basename(process.cwd()) + '.txt', 'fake implementation');
  });
`;
function plan(overrides: Record<string, unknown> = {}): void {
  writeFileSync(
    planFile,
    JSON.stringify({
      model: "fake-model",
      effort: "low",
      command: [process.execPath, "-e", worker],
      parts: ["a", "b", "c"].map((id) => ({
        id,
        prompt: `Implement ${id}`,
        ownedPaths: [`${id}.txt`],
      })),
      ...overrides,
    }),
  );
}
async function cortex(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    cwd: repo,
    stdin: Readable.from([]),
    stdout: {
      write: (chunk) => {
        stdout += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "cortex-parallel-cli-"));
  repo = join(directory, "repo");
  planFile = join(directory, "plan.json");
  mkdirSync(repo);
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  writeFileSync(join(repo, "seed.txt"), "seed");
  git("add", ".");
  git("commit", "-m", "Initial");
  plan();
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("registers cortex parallel and runs a three-part JSON plan with a fake executable", async () => {
  const handlers = signals.map((signal) => process.listeners(signal));
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(JSON.parse(result.stdout)).toMatchObject({
    status: "merged",
    merged: ["a", "b", "c"],
    cleanupErrors: [],
  });
  for (const id of ["a", "b", "c"])
    expect(readFileSync(join(repo, `${id}.txt`), "utf8")).toBe(
      "fake implementation",
    );
  expect(
    git("worktree", "list", "--porcelain").match(/^worktree /gm),
  ).toHaveLength(1);
  expect(signals.map((signal) => process.listeners(signal))).toEqual(handlers);
});
it("prints part failures and exits nonzero with a structured report", async () => {
  const handlers = signals.map((signal) => process.listeners(signal));
  plan({
    command: [
      process.execPath,
      "-e",
      "process.stderr.write('fake error'); process.exit(4)",
    ],
  });
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.status).toBe("failed");
  expect(report.parts[0].error).toContain("fake error");
  expect(report.merged).toEqual([]);
  expect(JSON.parse(result.stderr).error).toContain("Parallel run failed");
  expect(existsSync(join(repo, "a.txt"))).toBe(false);
  expect(git("branch", "--list", "cortex/parallel-*")).toBe("");
  expect(signals.map((signal) => process.listeners(signal))).toEqual(handlers);
});
it.each([
  { signal: "SIGINT", repeat: null },
  { signal: "SIGTERM", repeat: null },
  { signal: "SIGINT", repeat: "SIGINT" },
  { signal: "SIGINT", repeat: "SIGTERM" },
] as const)(
  "stops agent groups and cleans worktrees, branches and lock on $signal (repeat: $repeat)",
  async ({ signal, repeat }) => {
    const pidFile = join(directory, "agents.jsonl");
    const sleeper = `
      const fs = require('node:fs');
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      child.once('spawn', () => {
        fs.appendFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, childPid: child.pid, cwd: process.cwd() }) + '\\n');
      });
      process.stdin.resume();
      setInterval(() => {}, 1000);
    `;
    plan({ concurrency: 2, command: [process.execPath, "-e", sleeper] });
    const child = spawn(
      process.execPath,
      [
        fileURLToPath(new URL("../bin/cortex.js", import.meta.url)),
        "parallel",
        planFile,
      ],
      { cwd: repo, stdio: ["ignore", "pipe", "pipe"] },
    );
    let output = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => (output += chunk));
    const exited = new Promise<{ code: number | null; signal: string | null }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve({ code, signal }));
      },
    );
    const agents = (): { pid: number; childPid: number; cwd: string }[] =>
      existsSync(pidFile)
        ? readFileSync(pidFile, "utf8")
            .trim()
            .split("\n")
            .map((line) => JSON.parse(line))
        : [];
    const alive = (pid: number) => {
      try {
        process.kill(pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    try {
      await vi.waitFor(() => expect(agents()).toHaveLength(2), {
        timeout: 10_000,
      });
      const running = agents();
      expect(
        running.every(({ pid, childPid }) => alive(pid) && alive(childPid)),
      ).toBe(true);
      expect(existsSync(join(repo, ".git/cortex-parallel.lock"))).toBe(true);
      expect(child.kill(signal)).toBe(true);
      if (repeat) {
        await new Promise((resolve) => setTimeout(resolve, 5));
        expect(child.kill(repeat)).toBe(true);
      }
      expect(await exited, output).toEqual({
        code: 128 + constants.signals[signal],
        signal: null,
      });
      expect(
        git("worktree", "list", "--porcelain").match(/^worktree /gm),
      ).toHaveLength(1);
      for (const { cwd } of running) expect(existsSync(cwd)).toBe(false);
      expect(git("branch", "--list", "cortex/parallel-*")).toBe("");
      expect(existsSync(join(repo, ".git/cortex-parallel.lock"))).toBe(false);
      // The third part stays queued; neither agents nor their children survive.
      expect(agents()).toHaveLength(2);
      await vi.waitFor(() =>
        expect(
          running.flatMap(({ pid, childPid }) => [pid, childPid]).filter(alive),
        ).toEqual([]),
      );
    } finally {
      child.kill("SIGKILL");
      for (const { pid, childPid, cwd } of agents()) {
        for (const target of [-pid, childPid]) {
          try {
            process.kill(target, "SIGKILL");
          } catch {
            // Already stopped, including when cleanup succeeded.
          }
        }
        rmSync(dirname(cwd), { recursive: true, force: true });
      }
      await exited;
    }
  },
  20_000,
);
it("rejects an overlapping split as a usage error without changing the repository", async () => {
  plan({
    parts: [
      { id: "a", prompt: "a", ownedPaths: ["src/**"] },
      { id: "b", prompt: "b", ownedPaths: ["src/new.ts"] },
    ],
  });
  const result = await cortex(["parallel", planFile]);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain("Overlapping ownership");
  expect(result.stdout).toBe("");
  expect(git("branch", "--list")).toBe("* main");
});
it.each([
  {},
  { model: "m", command: "shell command", parts: [] },
  { model: "m", command: ["node"], parts: [], concurrency: 0 },
  { model: "m", command: ["node"], parts: [], effort: "unsupported" },
  { model: "m", command: ["node"], parts: [], timeoutMs: 2 ** 31 },
  {
    model: "m",
    command: ["node"],
    parts: [{ id: "x", prompt: "x", ownedPaths: [42] }],
  },
])("rejects a malformed plan %j", async (value) => {
  writeFileSync(planFile, JSON.stringify(value));
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stderr).error).toBeTruthy();
});
it("rejects invalid JSON and missing plan arguments", async () => {
  writeFileSync(planFile, "{");
  expect((await cortex(["parallel", planFile])).stderr).toContain("valid JSON");
  expect((await cortex(["parallel"])).code).toBe(2);
});
it.each([
  { concurreny: 2 },
  { parts: [{ id: "a", prompt: "a", ownedPaths: ["a.txt"], typo: true }] },
  { parts: [{ id: "a", prompt: "a", ownedPaths: ["a.txt"], route: {} }] },
])("rejects unknown plan or part keys clearly: %j", async (overrides) => {
  plan(overrides);
  const result = await cortex(["parallel", planFile, "--json"]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stderr).error).toMatch(
    /Unknown parallel (plan|part) keys: (concurreny|typo|route)/,
  );
  expect(git("branch", "--list")).toBe("* main");
  expect(existsSync(join(repo, ".git/cortex-parallel.lock"))).toBe(false);
});
it("rejects part ids that differ only in case", async () => {
  plan({
    parts: [
      { id: "parser", prompt: "a", ownedPaths: ["a.txt"] },
      { id: "Parser", prompt: "b", ownedPaths: ["b.txt"] },
    ],
  });
  const result = await cortex(["parallel", planFile]);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain('duplicate part id "Parser"');
  expect(git("branch", "--list")).toBe("* main");
});
it("includes the separate command in help", async () => {
  const result = await cortex(["parallel", "--help"]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("parallel <plan.json>");
});
