import { execFile, spawn } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { roundCost, type Report } from "./report.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/cortex-bench.js", import.meta.url));
const tasks = fileURLToPath(new URL("../tasks/", import.meta.url));

it("runs the CLI with no credentials and reports every attempt at the selected prices", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  try {
    const rates = { input: 2, output: 4, cached: 1 };
    await writeFile(
      join(cwd, "pricing.json"),
      JSON.stringify({ local: rates }),
    );
    const { stdout } = await exec(
      process.execPath,
      [
        cli,
        "run",
        "--tasks",
        tasks,
        "--agent",
        "fake",
        "--fake-recover",
        "--repeats",
        "3",
        "--model",
        "local",
        "--pricing",
        "pricing.json",
        "--out",
        "report.json",
      ],
      {
        cwd,
        env: {
          PATH: dirname(process.execPath),
          SystemRoot: process.env.SystemRoot,
          TMPDIR: cwd,
          TEMP: cwd,
          TMP: cwd,
        },
      },
    );
    const report: Report = JSON.parse(
      await readFile(join(cwd, "report.json"), "utf8"),
    );
    expect(report.config).toEqual({
      model: "local",
      agent: "fake",
      repeats: 3,
      permissions: "workspace-write",
      budget: 1,
      rates,
      checkTimeoutMs: 60_000,
      contextBudget: 4000,
      fakeRecover: true,
    });
    expect(report.attempts).toHaveLength(36);
    expect(report.tasks).toHaveLength(6);
    expect(report.groups).toHaveLength(3);
    for (const configuration of ["baseline", "cortex"] as const) {
      const attempts = report.attempts.filter(
        (a) => a.configuration === configuration,
      );
      for (const task of report.tasks) {
        const repeats = attempts.filter((a) => a.taskId === task.taskId);
        expect(repeats.map((a) => a.repeat)).toEqual([1, 2, 3]);
        for (const attempt of repeats) {
          expect(attempt.wallTimeMs).toBeGreaterThanOrEqual(0);
          expect(attempt.recoveries).toBe(
            configuration === "cortex" && task.taskId === "incident-summary"
              ? 1
              : 0,
          );
          expect(attempt.inputTokens).toBeGreaterThan(attempt.cachedTokens);
          expect(attempt.outputTokens).toBe(8);
          const cost =
            ((attempt.inputTokens - attempt.cachedTokens) * rates.input +
              attempt.cachedTokens * rates.cached +
              attempt.outputTokens * rates.output) /
            1_000_000;
          expect(attempt.cost).toBe(roundCost(cost));
        }
      }
      const totalCost = attempts.reduce(
        (sum, attempt) => sum + attempt.cost,
        0,
      );
      expect(report.summary[configuration]).toEqual({
        attempts: 18,
        successes: 6,
        successRate: 1 / 3,
        totalCost: roundCost(totalCost),
        costPerSuccess: roundCost(totalCost / 6),
        inputTokens: attempts.reduce((sum, a) => sum + a.inputTokens, 0),
        outputTokens: 144,
        cachedTokens: 288,
        recoveries: configuration === "cortex" ? 3 : 0,
        tasks: 6,
        tasksSolved: 2,
      });
      expect(
        report.tasks
          .map((t) => [
            t.taskId,
            t[configuration].passedAny,
            t[configuration].passedAll,
          ])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
      ).toEqual([
        ["copy-note", true, true],
        ["incident-summary", true, true],
        ["max-integer", false, false],
        ["sort-lines", false, false],
        ["sum-integers", false, false],
        ["unique-lines", false, false],
      ]);
    }
    const large = report.tasks.find(
      (task) => task.taskId === "incident-summary",
    )!;
    expect(large.baseline.inputTokens).toBeGreaterThan(4000 * 3);
    // Savings include the original text fetched by the fake's one recovery.
    expect(large.cortex.inputTokens).toBeLessThan(
      large.baseline.inputTokens * 0.85,
    );
    expect(large.cortex.totalCost).toBeLessThan(large.baseline.totalCost);
    expect(large.cortex.recoveries).toBe(3);
    expect(report.summary.cortex.inputTokens).toBeLessThan(
      report.summary.baseline.inputTokens,
    );
    expect(stdout).toContain("baseline Cost per success (USD)");
    expect(stdout).toContain("cortex Cost per success (USD)");
    expect(stdout).toContain("baseline Input tokens");
    expect(stdout).toContain("cortex Output tokens");
    expect(stdout).toContain("cortex Recoveries");
    expect(stdout).toContain("| Overall |  |  | 18 | 6 | 33.33% |");
    expect(stdout).toContain("| Task | operations | incident-summary |");
    expect(stdout).toContain("| Group | numbers |  | 6 | 0 | 0% |");
    expect(stdout).toContain("n/a");
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

async function hangingTaskSet(cwd: string): Promise<string> {
  const set = join(cwd, "set");
  await mkdir(join(set, "hang", "fixture"), { recursive: true });
  await writeFile(
    join(set, "hang", "task.json"),
    JSON.stringify({
      id: "hang",
      group: "g",
      prompt: "p",
      fixture: "fixture",
      check: ["sh", "-c", `sleep 60 & echo $! > "${join(cwd, "pid")}"; wait`],
    }),
  );
  return set;
}

function cliEnv(cwd: string) {
  return { PATH: `${dirname(process.execPath)}:/usr/bin:/bin`, TMPDIR: cwd };
}

it("times out a hanging check from --check-timeout and still writes the report", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  try {
    const set = await hangingTaskSet(cwd);
    const { stdout } = await exec(
      process.execPath,
      [cli, "run", "--tasks", set, "--check-timeout", "0.5"],
      { cwd, env: cliEnv(cwd) },
    );
    const report: Report = JSON.parse(
      await readFile(join(cwd, "report.json"), "utf8"),
    );
    expect(report.config.checkTimeoutMs).toBe(500);
    expect(report.attempts).toHaveLength(2);
    for (const attempt of report.attempts) {
      expect(attempt).toMatchObject({ passed: false, reason: "timeout" });
    }
    expect(stdout).toContain("| Overall |  |  | 1 | 0 | 0% |");
    expect(
      (await readdir(cwd)).filter((name) => name.startsWith("cortex-bench-")),
    ).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it("removes its workspace and stops the check when it receives SIGTERM", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  try {
    const set = await hangingTaskSet(cwd);
    const child = spawn(process.execPath, [cli, "run", "--tasks", set], {
      cwd,
      env: cliEnv(cwd),
      stdio: "ignore",
    });
    const closed = new Promise<number | null>((done) =>
      child.on("close", (code) => done(code)),
    );
    let pid = 0;
    for (let i = 0; i < 200 && !pid; i++) {
      await new Promise((r) => setTimeout(r, 50));
      pid = Number(await readFile(join(cwd, "pid"), "utf8").catch(() => 0));
    }
    expect(pid).toBeGreaterThan(0);
    const workspaces = () =>
      readdir(cwd).then((names) =>
        names.filter((name) => name.startsWith("cortex-bench-")),
      );
    expect(await workspaces()).toHaveLength(1);
    child.kill("SIGTERM");
    expect(await closed).toBe(143);
    expect(await workspaces()).toEqual([]);
    expect(() => process.kill(pid, 0)).toThrow(
      expect.objectContaining({ code: "ESRCH" }),
    );
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
});

it.each([
  ["--budget", "-1", "Budget must be a finite non-negative USD amount"],
  ["--repeats", "-2", "Repeats must be a positive integer"],
  [
    "--context-budget",
    "-1",
    "Context budget must be a nonnegative safe integer",
  ],
  [
    "--check-timeout",
    "-3",
    "Check timeout must be a positive number of seconds",
  ],
])(
  "reports %s %s with the harness's own message",
  async (flag, value, message) => {
    const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
    try {
      const failure = await exec(
        process.execPath,
        [cli, "run", "--tasks", tasks, flag, value],
        { cwd },
      ).catch((error: { code: number; stderr: string }) => error);
      expect(failure).toMatchObject({ code: 1 });
      expect((failure as { stderr: string }).stderr).toContain(message);
      expect((failure as { stderr: string }).stderr).not.toContain("ambiguous");
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  },
);
