import { execFileSync, spawn } from "node:child_process";
import {
  chmodSync,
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
const worker = (beforeWrite = "") => `
  const fs = require('node:fs');
  const path = require('node:path');
  let prompt = '';
  process.stdin.on('data', chunk => prompt += chunk);
  process.stdin.on('end', async () => {
    if (!prompt.includes('File ownership') || process.env.AGENTHEAD_MODEL !== 'fake-model' || process.env.AGENTHEAD_EFFORT !== 'low') process.exit(7);
    ${beforeWrite}
    fs.writeFileSync(path.basename(process.cwd()) + '.txt', 'fake implementation');
  });
`;
function plan(overrides: Record<string, unknown> = {}): void {
  writeFileSync(
    planFile,
    JSON.stringify({
      model: "fake-model",
      effort: "low",
      command: [process.execPath, "-e", worker()],
      parts: ["a", "b", "c"].map((id) => ({
        id,
        prompt: `Implement ${id}`,
        ownedPaths: [`${id}.txt`],
      })),
      ...overrides,
    }),
  );
}
async function agenthead(args: string[]) {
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
  directory = mkdtempSync(join(tmpdir(), "agenthead-parallel-cli-"));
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
afterEach(() =>
  rmSync(directory, { recursive: true, force: true, maxRetries: 10 }),
);

it("registers agenthead parallel and runs a three-part JSON plan with a fake executable", async () => {
  const handlers = signals.map((signal) => process.listeners(signal));
  const release = join(directory, "release-workers");
  plan({
    command: [
      process.execPath,
      "-e",
      worker(`
        fs.writeFileSync(path.join(${JSON.stringify(directory)}, path.basename(process.cwd()) + '.ready'), 'stdin received');
        await new Promise(resolve => {
          const timer = setInterval(() => {
            if (fs.existsSync(${JSON.stringify(release)})) { clearInterval(timer); resolve(); }
          }, 10);
        });
      `),
    ],
  });
  const running = agenthead(["parallel", planFile, "--json"]);
  let result: Awaited<typeof running>;
  try {
    await vi.waitFor(
      () => {
        for (const id of ["a", "b", "c"])
          expect(readFileSync(join(directory, `${id}.ready`), "utf8")).toBe(
            "stdin received",
          );
      },
      { timeout: 10_000 },
    );
  } finally {
    writeFileSync(release, "continue");
    result = await running;
  }
  // Print the report and stderr if this fails, so a CI-only failure shows why (#163).
  expect(
    result.code,
    `stdout: ${result.stdout}\nstderr: ${result.stderr}`,
  ).toBe(0);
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
  const result = await agenthead(["parallel", planFile, "--json"]);
  expect(result.code).toBe(1);
  const report = JSON.parse(result.stdout);
  expect(report.status).toBe("failed");
  expect(report.parts[0].error).toContain("fake error");
  expect(report.merged).toEqual([]);
  expect(JSON.parse(result.stderr).error).toContain("Parallel run failed");
  expect(existsSync(join(repo, "a.txt"))).toBe(false);
  expect(git("branch", "--list", "agenthead/parallel-*")).toBe("");
  expect(signals.map((signal) => process.listeners(signal))).toEqual(handlers);
});
it.skipIf(process.platform === "win32").each([
  {
    signal: "SIGINT",
    repeat: null,
    processGroup: false,
    cleanupFailure: false,
  },
  {
    signal: "SIGTERM",
    repeat: null,
    processGroup: false,
    cleanupFailure: false,
  },
  {
    signal: "SIGINT",
    repeat: "SIGINT",
    processGroup: false,
    cleanupFailure: false,
  },
  {
    signal: "SIGINT",
    repeat: "SIGTERM",
    processGroup: false,
    cleanupFailure: false,
  },
  {
    signal: "SIGINT",
    repeat: "SIGINT",
    processGroup: true,
    cleanupFailure: false,
  },
  {
    signal: "SIGINT",
    repeat: "SIGINT",
    processGroup: true,
    cleanupFailure: true,
  },
] as const)(
  "cleans up on $signal (repeat: $repeat, process group: $processGroup, cleanup failure: $cleanupFailure)",
  async ({ signal, repeat, processGroup, cleanupFailure }) => {
    const pidFile = join(directory, "agents.jsonl");
    const cleanupStarted = join(directory, "cleanup-started.json");
    const releaseCleanup = join(directory, "release-cleanup");
    const gitCalls = join(directory, "git-calls.jsonl");
    const failedOnce = join(directory, "failed-once");
    const receivedSignals = join(directory, "signals.jsonl");
    let env: NodeJS.ProcessEnv;
    {
      const realGit = execFileSync("which", ["git"], {
        encoding: "utf8",
      }).trim();
      const bin = join(directory, "bin");
      mkdirSync(bin);
      const wrapper = join(bin, "git");
      writeFileSync(
        wrapper,
        `#!${process.execPath}
        const fs = require('node:fs');
        const { spawnSync } = require('node:child_process');
        const args = process.argv.slice(2);
        fs.appendFileSync(${JSON.stringify(gitCalls)}, JSON.stringify(args) + '\\n');
        const removing = args.includes('worktree') && args.includes('remove');
        const first = removing && !fs.existsSync(${JSON.stringify(cleanupStarted)});
        if (first) fs.writeFileSync(${JSON.stringify(cleanupStarted)}, JSON.stringify({ pid: process.pid }));
        const run = () => {
          if (removing && ${processGroup} && (${cleanupFailure} || !fs.existsSync(${JSON.stringify(failedOnce)}))) {
            fs.writeFileSync(${JSON.stringify(failedOnce)}, 'failed');
            process.stderr.write('injected cleanup removal failure\\n');
            process.exit(1);
          }
          const result = spawnSync(${JSON.stringify(realGit)}, args, { stdio: 'inherit' });
          process.exit(result.status ?? 1);
        };
        if (first) {
          const timer = setInterval(() => {
            if (fs.existsSync(${JSON.stringify(releaseCleanup)})) { clearInterval(timer); run(); }
          }, 10);
        } else run();
      `,
      );
      chmodSync(wrapper, 0o755);
      env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };
    }
    const sleeper = `
      const fs = require('node:fs');
      const { spawn } = require('node:child_process');
      const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
      child.once('message', () => {
        fs.appendFileSync(${JSON.stringify(pidFile)}, JSON.stringify({ pid: process.pid, childPid: child.pid, cwd: process.cwd() }) + '\\n');
      });
      process.stdin.resume();
      setInterval(() => {}, 1000);
    `;
    plan({ concurrency: 2, command: [process.execPath, "-e", sleeper] });
    const child = spawn(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `
        import fs from 'node:fs';
        const emit = process.emit;
        process.emit = function(event, ...args) {
          const result = emit.call(this, event, ...args);
          if (['SIGINT', 'SIGTERM'].includes(event))
            fs.appendFileSync(${JSON.stringify(receivedSignals)}, JSON.stringify(event) + '\\n');
          return result;
        };
        process.argv = [process.execPath, ${JSON.stringify(fileURLToPath(new URL("../bin/agenthead.js", import.meta.url)))}, 'parallel', ${JSON.stringify(planFile)}];
        await import(${JSON.stringify(new URL("../bin/agenthead.js", import.meta.url).href)});
      `,
      ],
      {
        cwd: repo,
        env,
        detached: processGroup,
        stdio: ["ignore", "pipe", "pipe"],
      },
    );
    let output = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (output += chunk));
    child.stderr.on("data", (chunk) => {
      output += chunk;
      stderr += chunk;
    });
    const exited = new Promise<{ code: number | null; signal: string | null }>(
      (resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve({ code, signal }));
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
      expect(existsSync(join(repo, ".git/agenthead-parallel.lock"))).toBe(true);
      const send = (value: NodeJS.Signals) =>
        processGroup ? process.kill(-child.pid!, value) : child.kill(value);
      expect(send(signal)).toBe(true);
      await vi.waitFor(() => expect(existsSync(cleanupStarted)).toBe(true), {
        timeout: 10_000,
      });
      const cleanup = JSON.parse(readFileSync(cleanupStarted, "utf8"));
      if (repeat) {
        expect(send(repeat)).toBe(true);
        await vi.waitFor(
          () => {
            expect(
              readFileSync(receivedSignals, "utf8")
                .trim()
                .split("\n")
                .map((line) => JSON.parse(line)),
            ).toEqual([signal, repeat]);
          },
          { timeout: 10_000 },
        );
      }
      expect(alive(cleanup.pid)).toBe(true);
      writeFileSync(releaseCleanup, "continue");
      expect(await exited, output).toEqual({
        code: 128 + constants.signals[signal],
        signal: null,
      });
      expect(
        git("worktree", "list", "--porcelain").match(/^worktree /gm),
      ).toHaveLength(1);
      for (const { cwd } of running) expect(existsSync(cwd)).toBe(false);
      expect(git("branch", "--list", "agenthead/parallel-*")).toBe("");
      expect(existsSync(join(repo, ".git/agenthead-parallel.lock"))).toBe(
        false,
      );
      if (processGroup) {
        const calls: string[][] = readFileSync(gitCalls, "utf8")
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        expect(calls.some((args) => args.includes("prune"))).toBe(true);
        const removals = calls.filter((args) => args.includes("remove"));
        expect(
          removals.filter((args) => args.at(-1) === removals[0]!.at(-1)),
        ).toHaveLength(2);
        if (cleanupFailure) {
          expect(stderr).toContain("Cleanup: Remove");
          expect(stderr).toContain("injected cleanup removal failure");
        } else expect(stderr).not.toContain("Cleanup:");
      }
      // The third part stays queued; neither agents nor their children survive.
      expect(agents()).toHaveLength(2);
      await vi.waitFor(() =>
        expect(
          running.flatMap(({ pid, childPid }) => [pid, childPid]).filter(alive),
        ).toEqual([]),
      );
    } finally {
      writeFileSync(releaseCleanup, "continue");
      child.kill("SIGKILL");
      for (const { pid, childPid, cwd } of agents()) {
        for (const target of [-pid, childPid]) {
          try {
            process.kill(target, "SIGKILL");
          } catch {
            // Already stopped, including when cleanup succeeded.
          }
        }
        rmSync(dirname(cwd), { recursive: true, force: true, maxRetries: 10 });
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
  const result = await agenthead(["parallel", planFile]);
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
  const result = await agenthead(["parallel", planFile, "--json"]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stderr).error).toBeTruthy();
});
it("rejects invalid JSON and missing plan arguments", async () => {
  writeFileSync(planFile, "{");
  expect((await agenthead(["parallel", planFile])).stderr).toContain(
    "valid JSON",
  );
  expect((await agenthead(["parallel"])).code).toBe(2);
});
it.each([
  { concurreny: 2 },
  { parts: [{ id: "a", prompt: "a", ownedPaths: ["a.txt"], typo: true }] },
  { parts: [{ id: "a", prompt: "a", ownedPaths: ["a.txt"], route: {} }] },
])("rejects unknown plan or part keys clearly: %j", async (overrides) => {
  plan(overrides);
  const result = await agenthead(["parallel", planFile, "--json"]);
  expect(result.code).toBe(2);
  expect(JSON.parse(result.stderr).error).toMatch(
    /Unknown parallel (plan|part) keys: (concurreny|typo|route)/,
  );
  expect(git("branch", "--list")).toBe("* main");
  expect(existsSync(join(repo, ".git/agenthead-parallel.lock"))).toBe(false);
});
it("rejects part ids that differ only in case", async () => {
  plan({
    parts: [
      { id: "parser", prompt: "a", ownedPaths: ["a.txt"] },
      { id: "Parser", prompt: "b", ownedPaths: ["b.txt"] },
    ],
  });
  const result = await agenthead(["parallel", planFile]);
  expect(result.code).toBe(2);
  expect(result.stderr).toContain('duplicate part id "Parser"');
  expect(git("branch", "--list")).toBe("* main");
});
it("includes the separate command in help", async () => {
  const result = await agenthead(["parallel", "--help"]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain("parallel <plan.json>");
});
