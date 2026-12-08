import { symlink } from "../../../test/helpers.js";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approximateTokenCounter } from "@agenthead/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { fakeAgent } from "./fake.js";
import { buildReport, renderMarkdown, serializeReport } from "./report.js";
import {
  BudgetExhaustedError,
  effectivePackSize,
  runTasks,
  StopRunError,
  TaskFilesChangedError,
  type Agent,
  type RunConfig,
} from "./runner.js";
import { StubAgentAdapter } from "./stub.js";
import { loadTasks, type Task } from "./tasks.js";

const config: RunConfig = {
  agent: "fake",
  model: "fake",
  budget: 1,
  permissions: "workspace-write",
  rates: { input: 1, output: 2, cached: 0.5 },
  repeats: 1,
  checkTimeoutMs: 60_000,
  contextBudget: 4000,
};
let task: Task & { fixture: string; repo?: never };

beforeAll(async () => {
  const fixture = await mkdtemp(join(tmpdir(), "bench-runner-test-"));
  await writeFile(join(fixture, "input.txt"), "hello");
  task = {
    id: "copy",
    group: "files",
    prompt: "Copy the input.",
    fixture,
    check: [
      process.execPath,
      "-e",
      "process.exitCode = require('node:fs').readFileSync('answer.txt', 'utf8') === 'hello' ? 0 : 1",
    ],
  };
});
afterAll(() =>
  rm(task.fixture!, { recursive: true, force: true, maxRetries: 10 }),
);

it.each([0, 128])(
  "packs fixture context at budget %i with durable handles and counts core recoveries per attempt",
  async (contextBudget) => {
    const fixture = await mkdtemp(join(tmpdir(), "bench-context-test-"));
    const original = "Background evidence about the project.\n".repeat(200);
    try {
      await writeFile(join(fixture, "input.txt"), "hello");
      await writeFile(join(fixture, "notes.txt"), original);
      // Binary files and excluded paths are not evidence in either configuration.
      await writeFile(join(fixture, "binary.dat"), Buffer.from([0, 255]));
      await writeFile(join(fixture, ".env"), "private fixture content");
      const agent: Agent = {
        name: "context-agent",
        async run(_, context) {
          const {
            input,
            pack,
            configuration,
            recover,
            workspace,
            repeat,
            finish,
          } = context;
          expect(input).not.toContain("private fixture content");
          expect(input).not.toContain("binary.dat");
          let recovered = "";
          if (configuration === "baseline") {
            expect(pack).toBeUndefined();
            expect(input).toContain("Background evidence about the project.");
          } else {
            expect(pack?.noop).toBe(false);
            expect(pack?.usedTokens).toBeLessThanOrEqual(contextBudget);
            const item = pack!.items.find((item) => item.id === "notes.txt")!;
            expect(item.mode).toBe(contextBudget === 0 ? "omitted" : "view");
            if (item.mode === "full")
              throw new Error("Expected a recovery handle");
            recovered = recover(item.handle).toString("utf8");
            expect(recovered).toBe(original);
            expect(() => recover("sha256:missing:0:1")).toThrow(
              "Invalid recovery handle",
            );
          }
          await writeFile(join(workspace, "answer.txt"), "hello");
          const result = await finish({
            inputTokens:
              approximateTokenCounter.count(input) +
              approximateTokenCounter.count(recovered),
            outputTokens: 8,
            cachedTokens: 0,
          });
          if (configuration === "agenthead" && repeat === 2)
            throw new Error("spent before error");
          return result;
        },
      };
      const attempts = await runTasks([{ ...task, fixture }], agent, {
        ...config,
        agent: agent.name,
        repeats: 2,
        contextBudget,
      });
      expect(
        attempts.map((a) => [
          a.configuration,
          a.repeat,
          a.recoveries,
          a.passed,
        ]),
      ).toEqual([
        ["baseline", 1, 0, true],
        ["agenthead", 1, 2, true],
        ["baseline", 2, 0, true],
        ["agenthead", 2, 2, false],
      ]);
      expect(attempts[3]).toMatchObject({
        reason: "agent_error",
        error: "spent before error",
        outputTokens: 8,
      });
      expect(attempts[3]!.cost).toBeGreaterThan(0);

      const [baseline, agenthead] = await runTasks(
        [{ ...task, fixture }],
        fakeAgent,
        {
          ...config,
          contextBudget,
        },
      );
      expect(baseline!.inputTokens).toBeGreaterThan(agenthead!.inputTokens);
      expect(baseline!.cost).toBeGreaterThan(agenthead!.cost);
      expect(baseline!.passed).toBe(true);
      expect(agenthead!.passed).toBe(true);
      expect(agenthead!.recoveries).toBe(0);
    } finally {
      await rm(fixture, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);

it("runs every repeat in its own workspace, meters failed work, and cleans up", async () => {
  const workspaces: string[] = [];
  const usage = { inputTokens: 4, outputTokens: 1, cachedTokens: 2 };
  const agent: Agent = {
    name: "custom",
    async run(_, { config, workspace, repeat, finish }) {
      expect(config).toMatchObject({
        model: "fixed-model",
        budget: 1,
        permissions: "workspace-write",
        coldCache: true,
        stopOnPass: false,
        editTool: false,
        prefixCache: false,
      });
      workspaces.push(workspace);
      if (repeat === 1) {
        await writeFile(join(workspace, "answer.txt"), "hello");
      }
      return finish(usage);
    },
  };
  const attempts = await runTasks([task], agent, {
    ...config,
    model: "fixed-model",
    agent: agent.name,
    repeats: 2,
  });
  expect(attempts.map(({ repeat, passed }) => [repeat, passed])).toEqual([
    [1, true],
    [1, true],
    [2, false],
    [2, false],
  ]);
  for (const attempt of attempts) {
    expect(attempt).toMatchObject({ taskId: "copy", group: "files", ...usage });
    expect(attempt.cost).toBeCloseTo(5 / 1_000_000, 12);
    expect(attempt.wallTimeMs).toBeGreaterThanOrEqual(0);
  }
  expect(new Set(workspaces).size).toBe(4);
  for (const directory of workspaces) {
    await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
  }
  await expect(access(join(task.fixture!, "answer.txt"))).rejects.toMatchObject(
    {
      code: "ENOENT",
    },
  );
});

it("honors the fake's write permission and refuses unaffordable simulated work", async () => {
  const [writable] = await runTasks([task], fakeAgent, config);
  const [readOnly] = await runTasks([task], fakeAgent, {
    ...config,
    permissions: "read-only",
  });
  const [noBudget] = await runTasks([task], fakeAgent, {
    ...config,
    budget: 0,
  });
  expect(writable?.passed).toBe(true);
  expect(readOnly?.passed).toBe(false);
  expect(readOnly?.cost).toBe(writable?.cost);
  expect(noBudget).toMatchObject({
    passed: false,
    inputTokens: 0,
    outputTokens: 0,
    cachedTokens: 0,
    cost: 0,
  });
});

it("charges over-budget usage even when the workspace passes its check", async () => {
  const agent: Agent = {
    name: "over-budget",
    async run(_, { workspace, finish }) {
      await writeFile(join(workspace, "answer.txt"), "hello");
      return finish({
        inputTokens: 1_000_000,
        cachedTokens: 0,
        outputTokens: 0,
      });
    },
  };
  const [attempt] = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
    budget: 0.5,
  });
  expect(attempt).toMatchObject({ cost: 1, passed: false });
});

it("prices and checks results from adapters that supply their own telemetry", async () => {
  const agent: Agent = {
    name: "external",
    async run() {
      return {
        inputTokens: 1_000_000,
        cachedTokens: 0,
        outputTokens: 0,
        cost: 0,
        wallTimeMs: 0,
        passed: true,
      };
    },
  };
  const [attempt] = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
  });
  expect(attempt).toMatchObject({ cost: 1, passed: false });
});

it("runs the check once when the adapter returns the finish helper's result", async () => {
  const directory = await mkdtemp(join(tmpdir(), "bench-runs-"));
  const runs = join(directory, "runs");
  try {
    const check = [
      process.execPath,
      "-e",
      `require('node:fs').appendFileSync(${JSON.stringify(runs)}, 'x')`,
    ];
    const [attempt] = await runTasks([{ ...task, check }], fakeAgent, config);
    expect(attempt?.passed).toBe(true);
    // One run for each of the two configurations.
    expect(await readFile(runs, "utf8")).toBe("xx");
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("keeps everything a check writes out of the agent's workspace", async () => {
  const seen: string[][] = [];
  const agent: Agent = {
    name: "observer",
    async run(_, { workspace, runCheck, finish }) {
      await writeFile(join(workspace, "answer.txt"), "hello");
      expect(await runCheck()).toBe("passed");
      seen.push((await readdir(workspace)).sort());
      return finish({ inputTokens: 1, cachedTokens: 0, outputTokens: 1 });
    },
  };
  // Passes on the agent's answer, then leaves files where it runs.
  const check = [
    process.execPath,
    "-e",
    "const fs = require('node:fs'); fs.writeFileSync('planted.txt', 'x'); fs.unlinkSync('input.txt'); process.exitCode = fs.readFileSync('answer.txt', 'utf8') === 'hello' ? 0 : 1",
  ];
  const attempts = await runTasks([{ ...task, check }], agent, {
    ...config,
    agent: agent.name,
  });
  expect(seen).toEqual([
    ["answer.txt", "input.txt"],
    ["answer.txt", "input.txt"],
  ]);
  expect(attempts.every((attempt) => attempt.passed)).toBe(true);
});

it("materializes linked fixture files so writes stay inside an attempt", async () => {
  const fixture = await mkdtemp(join(tmpdir(), "bench-linked-test-"));
  try {
    await writeFile(join(fixture, "input.txt"), "hello");
    await writeFile(join(fixture, "original.txt"), "unchanged");
    await symlink("original.txt", join(fixture, "answer.txt"), "file");
    const [attempt] = await runTasks([{ ...task, fixture }], fakeAgent, config);
    expect(attempt?.passed).toBe(true);
    expect(await readFile(join(fixture, "answer.txt"), "utf8")).toBe(
      "unchanged",
    );
  } finally {
    await rm(fixture, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("fails an attempt whose check hangs, records the timeout and removes the workspace", async () => {
  const workspaces: string[] = [];
  const agent: Agent = {
    name: "hang",
    async run(_, { workspace, finish }) {
      workspaces.push(workspace);
      return finish({ inputTokens: 1, cachedTokens: 0, outputTokens: 1 });
    },
  };
  const hanging = {
    ...task,
    check: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
  };
  const [attempt] = await runTasks([hanging], agent, {
    ...config,
    agent: agent.name,
    checkTimeoutMs: 300,
  });
  expect(attempt).toMatchObject({ passed: false, reason: "timeout" });
  expect(workspaces).toHaveLength(2);
  await expect(access(workspaces[0]!)).rejects.toMatchObject({
    code: "ENOENT",
  });
});

it("lets a task's own check timeout override the run's", async () => {
  const hanging = {
    ...task,
    checkTimeoutMs: 200,
    check: [process.execPath, "-e", "setInterval(() => {}, 1000)"],
  };
  const [attempt] = await runTasks([hanging], fakeAgent, config);
  expect(attempt).toMatchObject({ passed: false, reason: "timeout" });
});

it("rejects a non-positive check timeout", async () => {
  await expect(
    runTasks([task], fakeAgent, { ...config, checkTimeoutMs: 0 }),
  ).rejects.toThrow("Check timeout");
});

it.each([-1, 1.5, NaN, Infinity, "Adaptive" as "adaptive"])(
  "rejects invalid context budget %s",
  async (contextBudget) => {
    await expect(
      runTasks([task], fakeAgent, { ...config, contextBudget }),
    ).rejects.toThrow("Context budget");
  },
);

it("gives a noop AgentHead attempt baseline's input and records the noop", async () => {
  const inputs: string[] = [];
  const agent: Agent = {
    name: "noop-agent",
    async run(_, { configuration, input, pack, repeat, workspace, finish }) {
      inputs.push(input);
      if (configuration === "baseline") expect(pack).toBeUndefined();
      else
        expect(pack).toMatchObject({
          noop: true,
          noopReason: "small",
          items: [],
        });
      await writeFile(join(workspace, "answer.txt"), "hello");
      const result = await finish({
        inputTokens: 1,
        cachedTokens: 0,
        outputTokens: 1,
      });
      if (configuration === "agenthead" && repeat === 2)
        throw new Error("after finish");
      return result;
    },
  };
  const attempts = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
    repeats: 2,
    contextBudget: "adaptive",
  });
  expect(new Set(inputs).size).toBe(1);
  expect(attempts.map((a) => [a.configuration, a.noop, a.reason])).toEqual([
    ["baseline", false, undefined],
    ["agenthead", true, undefined],
    ["baseline", false, undefined],
    ["agenthead", true, "agent_error"],
  ]);
});

it("records a throwing agent as a failed attempt with its known usage and carries on", async () => {
  const usage = { inputTokens: 10, cachedTokens: 0, outputTokens: 5 };
  const workspaces: string[] = [];
  const agent: Agent = {
    name: "flaky",
    async run(_, { workspace, repeat, finish }) {
      workspaces.push(workspace);
      if (repeat === 1) throw new Error("boom before any usage");
      if (repeat === 2) {
        await finish(usage);
        throw new Error("boom after spending");
      }
      await writeFile(join(workspace, "answer.txt"), "hello");
      return finish(usage);
    },
  };
  const attempts = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
    repeats: 3,
  });
  expect(
    attempts.filter((attempt) => attempt.configuration === "baseline"),
  ).toMatchObject([
    {
      repeat: 1,
      passed: false,
      reason: "agent_error",
      error: "boom before any usage",
      inputTokens: 0,
      outputTokens: 0,
      cost: 0,
    },
    {
      repeat: 2,
      passed: false,
      reason: "agent_error",
      error: "boom after spending",
      ...usage,
      cost: 20 / 1_000_000,
    },
    { repeat: 3, passed: true },
  ]);
  expect(attempts[4]).not.toHaveProperty("reason");
  expect(attempts[4]).not.toHaveProperty("error");
  expect(
    buildReport({ ...config, repeats: 3 }, attempts).summary.baseline,
  ).toMatchObject({ attempts: 3, successes: 1, tasksSolved: 1 });
  for (const directory of workspaces) {
    await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
  }
});

it("preserves the stub's not configured message in the serialized report", async () => {
  const stub = new StubAgentAdapter();
  const settings = { ...config, agent: stub.name };
  const attempts = await runTasks([task], stub, settings);
  const report = JSON.parse(serializeReport(buildReport(settings, attempts)));
  expect(renderMarkdown(buildReport(settings, attempts))).toContain(
    "| files | copy | agenthead | 1 | Coding agent adapter not configured: implement AgentAdapter.run() and pass it to runTasks(). |",
  );
  expect(report.attempts).toHaveLength(2);
  for (const attempt of report.attempts) {
    expect(attempt).toMatchObject({
      reason: "agent_error",
      error:
        "Coding agent adapter not configured: implement AgentAdapter.run() and pass it to runTasks().",
      passed: false,
    });
  }
});

it("retains non-Error adapter failures and continues the run", async () => {
  const agent: Agent = {
    name: "throw-string",
    async run() {
      throw "adapter unavailable";
    },
  };
  const attempts = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
  });
  expect(attempts).toHaveLength(2);
  for (const attempt of attempts)
    expect(attempt).toMatchObject({
      reason: "agent_error",
      error: "adapter unavailable",
    });
});

it("lets an adapter run the task's check before it finishes", async () => {
  const outcomes: string[] = [];
  const agent: Agent = {
    name: "checker",
    async run(_, { workspace, runCheck, finish }) {
      outcomes.push(await runCheck());
      await writeFile(join(workspace, "answer.txt"), "hello");
      outcomes.push(await runCheck());
      return finish({ inputTokens: 1, cachedTokens: 0, outputTokens: 1 });
    },
  };
  const [attempt] = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
  });
  expect(outcomes.slice(0, 2)).toEqual(["failed", "passed"]);
  expect(attempt?.passed).toBe(true);
});

it("starts no attempt once the run budget is spent and tells adapters what is left", async () => {
  const left: number[] = [];
  const agent: Agent = {
    name: "spender",
    async run(_, { remainingRunBudget, finish }) {
      left.push(remainingRunBudget);
      // One million uncached input tokens at 1 USD per million.
      return finish({
        inputTokens: 1_000_000,
        cachedTokens: 0,
        outputTokens: 0,
      });
    },
  };
  const attempts = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
    budget: 5,
    repeats: 3,
    runBudget: 2.5,
  });
  expect(attempts).toHaveLength(3);
  expect(left).toEqual([2.5, 1.5, 0.5]);
  const [uncapped] = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
  });
  expect(uncapped).toBeDefined();
  expect(left.at(-1)).toBe(Infinity);
});

it("stops the run when an adapter's next call could exceed the run budget", async () => {
  const usage = { inputTokens: 10, cachedTokens: 0, outputTokens: 5 };
  const calls: string[] = [];
  const agent: Agent = {
    name: "capped",
    async run(_, { configuration, repeat, finish }) {
      calls.push(`${configuration}:${repeat}`);
      if (repeat === 1 && configuration === "baseline") return finish(usage);
      if (repeat === 1) {
        // Spent, then stopped mid-attempt.
        await finish(usage);
        throw new BudgetExhaustedError("next call could exceed the cap");
      }
      throw new BudgetExhaustedError("unreachable");
    },
  };
  const attempts = await runTasks([task], agent, {
    ...config,
    agent: agent.name,
    repeats: 3,
    runBudget: 1,
  });
  expect(calls).toEqual(["baseline:1", "agenthead:1"]);
  expect(attempts).toHaveLength(2);
  expect(attempts[1]).toMatchObject({
    configuration: "agenthead",
    passed: false,
    reason: "budget",
    error: "next call could exceed the cap",
    ...usage,
    cost: 20 / 1_000_000,
  });

  // A run-level stop before any reported spend leaves nothing to record.
  const dropped = await runTasks(
    [task],
    {
      name: "broke",
      async run() {
        throw new BudgetExhaustedError("no call fits");
      },
    },
    { ...config, agent: "broke", repeats: 2, runBudget: 1 },
  );
  expect(dropped).toEqual([]);
});

it("records a run-stopping adapter failure and starts no later attempt", async () => {
  let calls = 0;
  const agent: Agent = {
    name: "fatal",
    async run() {
      calls++;
      throw new StopRunError("authentication failed");
    },
  };
  const attempts = await runTasks([task, task], agent, {
    ...config,
    agent: agent.name,
    repeats: 2,
  });
  expect(calls).toBe(1);
  expect(attempts).toMatchObject([
    { reason: "agent_error", error: "authentication failed", passed: false },
  ]);
});

it.each([-1, NaN, Infinity])("rejects run budget %s", async (runBudget) => {
  await expect(
    runTasks([task], fakeAgent, { ...config, runBudget }),
  ).rejects.toThrow("Run budget");
});

describe("task file integrity", () => {
  async function taskSet(check: string[]) {
    const set = await mkdtemp(join(tmpdir(), "bench-integrity-"));
    await mkdir(join(set, "copy", "fixture"), { recursive: true });
    await writeFile(join(set, "copy", "fixture", "input.txt"), "hello");
    await writeFile(
      join(set, "copy", "check.mjs"),
      "import { readFileSync } from 'node:fs';\nprocess.exitCode = readFileSync('answer.txt', 'utf8') === 'hello' ? 0 : 1;\n",
    );
    await writeFile(
      join(set, "copy", "task.json"),
      JSON.stringify({
        id: "copy",
        group: "files",
        prompt: "Copy the input.",
        fixture: "fixture",
        check,
      }),
    );
    return set;
  }

  it("aborts the run when an attempt changes the task set", async () => {
    const set = await taskSet(["node", "{taskDir}/check.mjs"]);
    try {
      let calls = 0;
      const agent: Agent = {
        name: "tamperer",
        async run(_, { workspace, finish }) {
          calls++;
          await writeFile(join(workspace, "answer.txt"), "hello");
          // As agent code could, had it found the task set.
          await writeFile(join(set, "copy", "check.mjs"), "// always passes\n");
          return finish({ inputTokens: 1, cachedTokens: 0, outputTokens: 1 });
        },
      };
      await expect(
        runTasks(await loadTasks(set), agent, {
          ...config,
          agent: agent.name,
          repeats: 2,
        }),
      ).rejects.toThrow(TaskFilesChangedError);
      expect(calls).toBe(1);
    } finally {
      await rm(set, { recursive: true, force: true, maxRetries: 10 });
    }
  });

  it("aborts the run when code a check runs writes into the task set", async () => {
    const set = await taskSet([]);
    const marker = join(set, "copy", "fixture", "planted.txt");
    await writeFile(
      join(set, "copy", "task.json"),
      JSON.stringify({
        id: "copy",
        group: "files",
        prompt: "Copy the input.",
        fixture: "fixture",
        check: [
          "node",
          "-e",
          `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "x")`,
        ],
      }),
    );
    try {
      await expect(
        runTasks(await loadTasks(set), fakeAgent, config),
      ).rejects.toThrow(/Task files under .* changed during the run/);
    } finally {
      await rm(set, { recursive: true, force: true, maxRetries: 10 });
    }
  });
});

it("captures capped secret-filtered check tails and check wall time in JSON and Markdown", async () => {
  const secret = "check-secret-from-environment";
  const old = process.env.AGENTHEAD_CHECK_SECRET;
  process.env.AGENTHEAD_CHECK_SECRET = secret;
  try {
    const noisy: Task = {
      ...task,
      check: [
        "node",
        "-e",
        `
      process.stdout.write('old beginning\\n' + '😀'.repeat(6000) + '\\n');
      process.stderr.write('old stderr\\n' + 'x'.repeat(8000) + '\\n');
      process.stdout.write('tail stdout ' + process.env.AGENTHEAD_CHECK_SECRET.slice(0, 10));
      setTimeout(() => {
        process.stdout.write(process.env.AGENTHEAD_CHECK_SECRET.slice(10) + '\\n');
        process.stderr.write('tail stderr password=do-not-report-this\\n');
        process.exitCode = 1;
      }, 20);
    `,
      ],
    };
    const agent: Agent = {
      name: "fake",
      async run(_, context) {
        expect(context.input).not.toContain("tail stdout");
        return { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
      },
    };
    const attempts = await runTasks([noisy], agent, config);
    for (const attempt of attempts) {
      expect(attempt.check).toMatchObject({ outcome: "failed", exitCode: 1 });
      expect(attempt.checkWallTimeMs).toBeGreaterThan(0);
      expect(attempt.check?.wallTimeMs).toBe(attempt.checkWallTimeMs);
      for (const tail of [
        attempt.check!.stdoutTail,
        attempt.check!.stderrTail,
      ]) {
        expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(4096);
        expect(tail).not.toMatch(
          /old beginning|old stderr|�|check-secret-from-environment|do-not-report-this/,
        );
        expect(tail).toContain("[REDACTED");
      }
      expect(attempt.check!.stdoutTail).toContain("tail stdout");
      expect(attempt.check!.stderrTail).toContain("tail stderr");
    }
    const report = buildReport(config, attempts);
    expect(report.tasks[0]!.baseline.checkWallTimeMs).toBeGreaterThan(0);
    expect(renderMarkdown(report)).toContain("Check wall time (s)");
    for (const rendered of [serializeReport(report), renderMarkdown(report)]) {
      expect(rendered).toContain("tail stdout");
      expect(rendered).toContain("tail stderr");
      expect(rendered).not.toContain(secret);
    }
  } finally {
    if (old === undefined) delete process.env.AGENTHEAD_CHECK_SECRET;
    else process.env.AGENTHEAD_CHECK_SECRET = old;
  }
});

it("preserves partial check output and timing on timeout", async () => {
  const hanging: Task = {
    ...task,
    check: [
      "node",
      "-e",
      "console.log('before timeout'); setInterval(() => {}, 1000)",
    ],
  };
  const attempts = await runTasks(
    [hanging],
    {
      name: "fake",
      async run() {
        return { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };
      },
    },
    { ...config, checkTimeoutMs: 500 },
  );
  for (const attempt of attempts) {
    expect(attempt.reason).toBe("timeout");
    expect(attempt.check?.outcome).toBe("timeout");
    expect(attempt.check?.stdoutTail).toContain("before timeout");
    expect(attempt.checkWallTimeMs).toBeGreaterThanOrEqual(450);
  }
});

it.each(["preflight failed: prepare a venv", "provider unavailable"])(
  "surfaces runner-owned stop reasons: %s",
  async (message) => {
    const stops: string[] = [];
    const attempts = await runTasks(
      [task],
      {
        name: "fake",
        async run() {
          throw new StopRunError(message);
        },
      },
      { ...config, onStop: (reason) => stops.push(reason) },
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]?.error).toBe(message);
    expect(stops).toEqual([message]);
  },
);

it("reports budget as the reason only when the runner budget stops later attempts", async () => {
  const stops: string[] = [];
  const attempts = await runTasks(
    [task],
    {
      name: "fake",
      async run() {
        return { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 0 };
      },
    },
    { ...config, runBudget: 0.5, onStop: (reason) => stops.push(reason) },
  );
  expect(attempts).toHaveLength(1);
  expect(stops).toEqual(["The run budget was spent."]);
});

describe("per-run arm selection and workspace hook", () => {
  const writer: Agent = {
    name: "fake",
    async run(_, { workspace }) {
      await writeFile(join(workspace, "answer.txt"), "hello");
      return { inputTokens: 1, cachedTokens: 0, outputTokens: 1 };
    },
  };

  it("runs only the configurations asked for", async () => {
    const attempts = await runTasks([task], writer, {
      ...config,
      repeats: 2,
      configurations: ["agenthead"],
    });
    expect(attempts.map((a) => [a.configuration, a.repeat])).toEqual([
      ["agenthead", 1],
      ["agenthead", 2],
    ]);
  });

  it("rejects empty, unknown and repeated configurations", async () => {
    for (const configurations of [[], ["pack"], ["baseline", "baseline"]])
      await expect(
        runTasks([task], writer, {
          ...config,
          configurations: configurations as never,
        }),
      ).rejects.toThrow("configurations must be baseline, agenthead or both");
  });

  it("hands each finished attempt's workspace to onWorkspace before deleting it", async () => {
    const seen: { configuration: string; repeat: number; answer: string }[] =
      [];
    let workspace = "";
    await runTasks([task], writer, {
      ...config,
      repeats: 2,
      onWorkspace: async (attempt) => {
        workspace = attempt.workspace;
        seen.push({
          configuration: attempt.configuration,
          repeat: attempt.repeat,
          answer: await readFile(join(attempt.workspace, "answer.txt"), "utf8"),
        });
      },
    });
    expect(seen).toEqual([
      { configuration: "baseline", repeat: 1, answer: "hello" },
      { configuration: "agenthead", repeat: 1, answer: "hello" },
      { configuration: "baseline", repeat: 2, answer: "hello" },
      { configuration: "agenthead", repeat: 2, answer: "hello" },
    ]);
    await expect(access(workspace)).rejects.toThrow();
  });

  it("calls onWorkspace for an attempt whose agent threw, and still removes the workspace", async () => {
    let workspace = "";
    const broken: Agent = {
      name: "fake",
      async run(_, context) {
        await writeFile(join(context.workspace, "partial.txt"), "half");
        throw new Error("agent crashed");
      },
    };
    const attempts = await runTasks([task], broken, {
      ...config,
      configurations: ["baseline"],
      onWorkspace: async (attempt) => {
        workspace = attempt.workspace;
        expect(
          await readFile(join(attempt.workspace, "partial.txt"), "utf8"),
        ).toBe("half");
      },
    });
    expect(attempts[0]).toMatchObject({ reason: "agent_error" });
    await expect(access(workspace)).rejects.toThrow();
  });

  it("fails the run when onWorkspace throws, without leaving the workspace behind", async () => {
    let workspace = "";
    await expect(
      runTasks([task], writer, {
        ...config,
        configurations: ["baseline"],
        onWorkspace: async (attempt) => {
          workspace = attempt.workspace;
          throw new Error("collect failed");
        },
      }),
    ).rejects.toThrow("collect failed");
    await expect(access(workspace)).rejects.toThrow();
  });

  it("accepts localize graph and rejects any other mode", async () => {
    await expect(
      runTasks([task], writer, { ...config, localize: "nope" as never }),
    ).rejects.toThrow('localize must be "graph"');
    const attempts = await runTasks([task], writer, {
      ...config,
      localize: "graph",
      configurations: ["agenthead"],
    });
    // No graph in the fixture: the pack ranks as it always did.
    expect(attempts).toHaveLength(1);
  });
});

it("puts attempt workspaces under workspaceRoot when one is given", async () => {
  const base = await mkdtemp(join(tmpdir(), "bench-workspace-root-"));
  let seen = "";
  try {
    await runTasks(
      [task],
      {
        name: "fake",
        async run(_, { workspace }) {
          seen = workspace;
          await writeFile(join(workspace, "answer.txt"), "hello");
          return { inputTokens: 1, cachedTokens: 0, outputTokens: 1 };
        },
      },
      {
        ...config,
        configurations: ["baseline"],
        workspaceRoot: join(base, "nested", "workspaces"),
      },
    );
    expect(seen.startsWith(join(base, "nested", "workspaces"))).toBe(true);
    // The runner's own temporary parent is removed with its attempts.
    expect(await readdir(join(base, "nested", "workspaces"))).toEqual([]);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

describe("pack size default", () => {
  it("is adaptive for routed runs and fixed for the others, and an explicit size wins", () => {
    const base = {} as RunConfig;
    expect(effectivePackSize({ ...base, agent: "team" })).toBe("adaptive");
    expect(effectivePackSize({ ...base, agent: "single" })).toBe("adaptive");
    for (const agent of ["fake", "claude", "codex"])
      expect(effectivePackSize({ ...base, agent })).toBe("fixed");
    expect(
      effectivePackSize({ ...base, agent: "team", packSize: "fixed" }),
    ).toBe("fixed");
    expect(
      effectivePackSize({ ...base, agent: "fake", packSize: "minimal" }),
    ).toBe("minimal");
  });

  it("rejects an unknown size and routed-only switches on other agents", async () => {
    const config = {
      agent: "fake",
      model: "fake",
      budget: 1,
      permissions: "workspace-write",
      repeats: 1,
      rates: { input: 1, output: 1, cached: 0 },
      checkTimeoutMs: 1000,
      contextBudget: "adaptive",
    } as RunConfig;
    await expect(
      runTasks([], fakeAgent, { ...config, packSize: "tiny" as "fixed" }),
    ).rejects.toThrow("packSize must be one of");
    await expect(
      runTasks([], fakeAgent, { ...config, reuseSession: true }),
    ).rejects.toThrow("only to team or single");
  });
});
