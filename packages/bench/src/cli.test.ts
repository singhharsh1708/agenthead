import { requirePython3 } from "../../../test/capabilities.js";
import { killProcessGroup } from "./processes.js";
import { hangingTree, signalArgs, waitForExit } from "../../../test/helpers.js";
import { execFile, spawn } from "node:child_process";
import {
  cp,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import type Anthropic from "@anthropic-ai/sdk";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claudePricing, type MessagesClient } from "./claude.js";
import { runCli } from "./cli.js";
import * as runnerModule from "./runner.js";
import { calculateCost } from "./pricing.js";
import { roundCost, type Report } from "./report.js";

const exec = promisify(execFile);
const cli = fileURLToPath(
  new URL("../bin/agenthead-bench.js", import.meta.url),
);
const tasks = fileURLToPath(new URL("../tasks/dry-run/", import.meta.url));

// 42 attempts with real checks; the default 5 s is too tight on a loaded machine.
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
          TMP: cwd,
          TEMP: cwd,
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
      contextBudget: "adaptive",
      fakeRecover: true,
      coldCache: true,
      stopOnPass: false,
      editTool: false,
      prefixCache: false,
      runCommand: false,
    });
    expect(report.attempts).toHaveLength(42);
    expect(report.tasks).toHaveLength(7);
    expect(report.groups).toHaveLength(3);
    for (const configuration of ["baseline", "agenthead"] as const) {
      const attempts = report.attempts.filter(
        (a) => a.configuration === configuration,
      );
      for (const task of report.tasks) {
        const repeats = attempts.filter((a) => a.taskId === task.taskId);
        expect(repeats.map((a) => a.repeat)).toEqual([1, 2, 3]);
        for (const attempt of repeats) {
          expect(attempt.wallTimeMs).toBeGreaterThanOrEqual(0);
          expect(attempt.recoveries).toBe(
            configuration === "agenthead" && task.taskId === "incident-trace"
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
        toolUsage: Object.fromEntries(
          ["pack", "recover"].map((tool) => [
            tool,
            {
              observedRuns: 21,
              runsCalling: 0,
              callRate: 0,
              calls: 0,
              callsPerRun: 0,
              tokensPerCall: 0,
              successesWhenCalled: 0,
            },
          ]),
        ),
        attempts: 21,
        successes: 9,
        successRate: 3 / 7,
        totalCost: roundCost(totalCost),
        costPerSuccess: roundCost(totalCost / 9),
        inputTokens: attempts.reduce((sum, a) => sum + a.inputTokens, 0),
        outputTokens: 168,
        cachedTokens: 336,
        cacheWriteTokens: 0,
        unreportedCost: 0,
        recoveries: configuration === "agenthead" ? 3 : 0,
        packTokens: attempts.reduce((sum, a) => sum + (a.packTokens ?? 0), 0),
        commandCalls: 0,
        // Every task but incident-trace is a noop for AgentHead.
        noopAttempts: configuration === "agenthead" ? 18 : 0,
        wallTimeMs: attempts.reduce((sum, a) => sum + a.wallTimeMs, 0),
        checkWallTimeMs: attempts.reduce(
          (sum, a) => sum + (a.checkWallTimeMs ?? 0),
          0,
        ),
        tasks: 7,
        tasksSolved: 3,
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
        ["incident-trace", true, true],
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
    // The task names input.txt, the one file AgentHead would keep in full, so it
    // sends no pack and the fake reads baseline's input.
    expect(large.agenthead.noopAttempts).toBe(3);
    expect(large.agenthead.inputTokens).toBe(large.baseline.inputTokens);
    expect(large.agenthead.totalCost).toBe(large.baseline.totalCost);
    expect(large.agenthead.recoveries).toBe(0);
    const trace = report.tasks.find(
      (task) => task.taskId === "incident-trace",
    )!;
    // Savings include the omitted worker log that the fake recovers each time.
    expect(trace.agenthead.recoveries).toBe(3);
    expect(trace.agenthead.inputTokens).toBeLessThan(
      trace.baseline.inputTokens * 0.85,
    );
    expect(trace.agenthead.totalCost).toBeLessThan(trace.baseline.totalCost);
    expect(report.summary.agenthead.inputTokens).toBeLessThan(
      report.summary.baseline.inputTokens,
    );
    expect(stdout).toContain("baseline Cost per success (USD)");
    expect(stdout).toContain("agenthead Cost per success (USD)");
    expect(stdout).toContain("baseline Input tokens");
    expect(stdout).toContain("agenthead Output tokens");
    expect(stdout).toContain("agenthead Recoveries");
    expect(stdout).toContain("agenthead Noop attempts");
    expect(stdout).toContain(
      "AgentHead sent no pack (noop) in 18 of 21 attempts; those attempts got baseline's input.",
    );
    expect(stdout).toContain("| Overall |  |  | 21 | 9 | 42.86% |");
    expect(stdout).toContain("| Task | operations | incident-summary |");
    expect(stdout).toContain("| Group | numbers |  | 6 | 0 | 0% |");
    expect(stdout).toContain("n/a");
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
  }
}, 30_000);

it("reports fewer AgentHead successes without --fake-recover, as incident-trace needs an omitted log", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  try {
    const { stdout } = await exec(
      process.execPath,
      [cli, "run", "--tasks", tasks, "--out", "report.json"],
      { cwd, env: cliEnv(cwd) },
    );
    const report: Report = JSON.parse(
      await readFile(join(cwd, "report.json"), "utf8"),
    );
    expect(report.config.fakeRecover).toBe(false);
    expect(report.summary.baseline).toMatchObject({
      attempts: 7,
      successes: 3,
      recoveries: 0,
    });
    expect(report.summary.agenthead).toMatchObject({
      attempts: 7,
      successes: 2,
      recoveries: 0,
    });
    const trace = report.tasks.find(
      (task) => task.taskId === "incident-trace",
    )!;
    expect(trace.baseline.passedAll).toBe(true);
    expect(trace.agenthead.passedAny).toBe(false);
    expect(stdout).toContain(
      "Tasks solved at least once: baseline 3 of 7; agenthead 2 of 7.",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
  }
}, 20_000);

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
      check: hangingTree(join(cwd, "pid")),
    }),
  );
  return set;
}

function cliEnv(cwd: string) {
  return {
    ...process.env,
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
    TMPDIR: cwd,
    TMP: cwd,
    TEMP: cwd,
  };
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
    // Neither workspaces nor the checks' private copies are left behind.
    expect(
      (await readdir(cwd)).filter((name) =>
        /^agenthead-(workspaces|check)-/.test(name),
      ),
    ).toEqual([]);
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("removes its workspace and stops the check when it receives SIGTERM", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  let child: ReturnType<typeof spawn> | undefined;
  let closed: Promise<number | null> | undefined;
  try {
    const set = await hangingTaskSet(cwd);
    child = spawn(process.execPath, signalArgs(cli, ["run", "--tasks", set]), {
      cwd,
      env: cliEnv(cwd),
      stdio:
        process.platform === "win32"
          ? ["ignore", "ignore", "ignore", "ipc"]
          : "ignore",
    });
    closed = new Promise<number | null>((done) =>
      child!.once("close", (code) => done(code)),
    );
    let pid = 0;
    for (let i = 0; i < 200 && !pid; i++) {
      await new Promise((r) => setTimeout(r, 50));
      pid = Number(await readFile(join(cwd, "pid"), "utf8").catch(() => 0));
    }
    expect(pid).toBeGreaterThan(0);
    const workspaces = () =>
      readdir(cwd).then((names) =>
        names.filter((name) => name.startsWith("agenthead-workspaces-")),
      );
    expect(await workspaces()).toHaveLength(1);
    const copies = () =>
      readdir(cwd).then((names) =>
        names.filter((name) => name.startsWith("agenthead-check-")),
      );
    expect(await copies()).toHaveLength(1);
    if (process.platform === "win32") child.send("SIGTERM");
    else child.kill("SIGTERM");
    expect(await closed).toBe(143);
    expect(await workspaces()).toEqual([]);
    expect(await copies()).toEqual([]);
    await waitForExit([pid]);
  } finally {
    if (child) {
      killProcessGroup(child);
      await closed;
    }
    await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
  }
});

it.each([
  ["--budget", "-1", "Budget must be a finite non-negative USD amount"],
  ["--repeats", "-2", "Repeats must be a positive integer"],
  [
    "--context-budget",
    "-1",
    'Context budget must be a nonnegative safe integer or "adaptive"',
  ],
  [
    "--context-budget",
    "lots",
    'Context budget must be a nonnegative safe integer or "adaptive"',
  ],
  [
    "--pack-layout",
    "middle",
    "Pack layout must be one of: ranked, edges, descending",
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
      await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);

// Environments for Claude runs that fail validation: a fake key, and a base URL
// nothing listens on, so even a bug could not reach the API.
function claudeEnv(cwd: string, key = true) {
  return {
    ...cliEnv(cwd),
    ANTHROPIC_BASE_URL: "http://127.0.0.1:9",
    ...(key ? { ANTHROPIC_API_KEY: "sk-ant-test-not-a-real-key" } : {}),
  };
}

it.each([
  [[], false, "Set ANTHROPIC_API_KEY to run the Claude agent"],
  [
    ["--budget-usd", "-1"],
    true,
    "Run budget must be a finite non-negative USD amount",
  ],
  [
    ["--model", "claude-haiku-4-5"],
    true,
    "Unsupported Claude model 'claude-haiku-4-5'",
  ],
  [
    ["--pricing", "prices.json"],
    true,
    "--pricing applies only to --agent fake",
  ],
  [["--fake-recover"], true, "--fake-recover applies only to --agent fake"],
])(
  "rejects a Claude run with %j before any request",
  async (extra, key, message) => {
    const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
    try {
      const args = [
        cli,
        "run",
        "--agent",
        "claude",
        "--budget-usd",
        "1",
        ...extra,
      ];
      const failure = await exec(process.execPath, args, {
        cwd,
        env: claudeEnv(cwd, key),
      }).catch((error: { code: number; stderr: string }) => error);
      expect(failure).toMatchObject({ code: 1 });
      expect((failure as { stderr: string }).stderr).toContain(message);
    } finally {
      await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);

it("requires --budget-usd for a Claude run", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "bench-cli-"));
  try {
    const failure = await exec(
      process.execPath,
      [cli, "run", "--agent", "claude"],
      { cwd, env: claudeEnv(cwd) },
    ).catch((error: { code: number; stderr: string }) => error);
    expect(failure).toMatchObject({ code: 1 });
    expect((failure as { stderr: string }).stderr).toContain(
      "--budget-usd is required with --agent claude",
    );
  } finally {
    await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
  }
});

describe("agenthead-bench run --agent claude, with a mocked client", () => {
  const coding = fileURLToPath(new URL("../tasks/coding/", import.meta.url));
  let cwd: string;
  let set: string;
  let fix: string;

  beforeEach(async () => {
    cwd = await mkdtemp(join(tmpdir(), "bench-cli-claude-"));
    // One Python task: its check needs only python3.
    set = join(cwd, "set");
    await cp(
      join(coding, "inventory-reservations"),
      join(set, "inventory-reservations"),
      { recursive: true },
    );
    fix = await readFile(
      join(set, "inventory-reservations/solution/stockroom/inventory.py"),
      "utf8",
    );
  });
  afterEach(() => rm(cwd, { recursive: true, force: true, maxRetries: 10 }));

  function reply(
    content: unknown[],
    stop: string,
    usage: Record<string, number> = {},
  ) {
    return {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5-5",
      container: null,
      diagnostics: null,
      stop_details: null,
      stop_sequence: null,
      content,
      stop_reason: stop,
      usage: {
        input_tokens: 1_000,
        output_tokens: 200,
        cache_creation_input_tokens: 500,
        cache_read_input_tokens: 2_000,
        cache_creation: null,
        inference_geo: "global",
        output_tokens_details: null,
        server_tool_use: null,
        service_tier: "standard",
        speed: "standard",
        ...usage,
      },
    } as unknown as Anthropic.Message;
  }

  const use = (name: string, input: object) => ({
    type: "tool_use",
    id: `toolu_${name}`,
    name,
    input,
    caller: { type: "direct" },
  });

  async function runWith(
    args: string[],
    turn: (index: number) => Anthropic.Message,
  ) {
    const requests: Anthropic.MessageCreateParamsNonStreaming[] = [];
    const claudeClient: MessagesClient = {
      messages: {
        async create(params) {
          requests.push(structuredClone(params));
          return turn((params.messages.length - 1) / 2);
        },
      },
    };
    const output: string[] = [];
    const capture = (chunk: unknown) => {
      output.push(String(chunk));
      return true;
    };
    const stdout = vi
      .spyOn(process.stdout, "write")
      .mockImplementation(capture);
    const stderr = vi
      .spyOn(process.stderr, "write")
      .mockImplementation(capture);
    try {
      await runCli(
        [
          "run",
          "--agent",
          "claude",
          "--out",
          join(cwd, "report.json"),
          ...args,
        ],
        { claudeClient },
      );
    } finally {
      stdout.mockRestore();
      stderr.mockRestore();
    }
    const report: Report = JSON.parse(
      await readFile(join(cwd, "report.json"), "utf8"),
    );
    return { report, requests, output: output.join("") };
  }

  it("completes a side-by-side run and reports both configurations", async () => {
    requirePython3();
    const { report, requests, output } = await runWith(
      ["--budget-usd", "2", "--repeats", "2", "--tasks", set],
      (turn) =>
        [
          () =>
            reply(
              [
                use("write_file", {
                  path: "stockroom/inventory.py",
                  content: fix,
                }),
              ],
              "tool_use",
            ),
          () => reply([use("run_check", {})], "tool_use"),
          () =>
            reply(
              [{ type: "text", text: "Fixed.", citations: null }],
              "end_turn",
            ),
        ][turn]!(),
    );
    expect(report.config).toEqual({
      agent: "claude",
      model: "claude-sonnet-5-5",
      budget: 1,
      runBudget: 2,
      permissions: "workspace-write",
      repeats: 2,
      rates: claudePricing["claude-sonnet-5-5"],
      checkTimeoutMs: 60_000,
      contextBudget: "adaptive",
      coldCache: true,
      stopOnPass: false,
      editTool: false,
      prefixCache: false,
      runCommand: false,
    });
    expect(report).not.toHaveProperty("stopped");
    // Three calls per attempt, each 3,500 input tokens (2,000 read, 500 written).
    const cost = calculateCost(
      {
        inputTokens: 10_500,
        cachedTokens: 6_000,
        cacheWriteTokens: 1_500,
        outputTokens: 600,
      },
      claudePricing["claude-sonnet-5-5"]!,
    );
    for (const configuration of ["baseline", "agenthead"] as const) {
      expect(report.summary[configuration]).toMatchObject({
        attempts: 2,
        successes: 2,
        inputTokens: 21_000,
        cachedTokens: 12_000,
        cacheWriteTokens: 3_000,
        outputTokens: 1_200,
      });
      expect(report.summary[configuration].totalCost).toBe(roundCost(2 * cost));
    }
    expect(requests).toHaveLength(12);
    const baselineFirst = requests[0]!.messages[0]!.content as string;
    const agentheadFirst = requests[3]!.messages[0]!.content as string;
    const withoutNonce = (content: string) =>
      content.replace(/^Attempt nonce: [^\n]+\n\n/, "");
    expect(
      withoutNonce(agentheadFirst).startsWith(
        `${withoutNonce(baselineFirst)}\n\nAgentHead selected`,
      ),
    ).toBe(true);
    // About 10,600 tokens of files, so AgentHead packs about 1,000 of them.
    expect(report.summary.agenthead.noopAttempts).toBe(0);
    expect(Buffer.byteLength(agentheadFirst)).toBeLessThan(6_000);
    expect(agentheadFirst).not.toContain("sha256");
    expect(output).toContain("| Overall |  |  | 2 | 2 | 100% |");
    expect(output).toContain("Run budget: spent");
  });

  it("packs to --context-budget when one is given", async () => {
    const { report, requests } = await runWith(
      ["--budget-usd", "2", "--context-budget", "4000", "--tasks", set],
      () =>
        reply([{ type: "text", text: "Done.", citations: null }], "end_turn"),
    );
    expect(report.config.contextBudget).toBe(4000);
    expect(requests).toHaveLength(2);
    const agentheadFirst = requests[1]!.messages[0]!.content as string;
    // The explicit budget carries the full target and more than an adaptive
    // pack; calibrated token counts and filler suppression reduce its bytes.
    expect(agentheadFirst).toContain(
      await readFile(
        join(set, "inventory-reservations/fixture/stockroom/inventory.py"),
        "utf8",
      ),
    );
    expect(Buffer.byteLength(agentheadFirst)).toBeGreaterThan(6_000);
    expect(report.summary.agenthead.noopAttempts).toBe(0);
  });

  it("applies all loop flags to both configurations and logs every request", async () => {
    requirePython3();
    const original = await readFile(
      join(set, "inventory-reservations/fixture/stockroom/inventory.py"),
      "utf8",
    );
    const { report, requests } = await runWith(
      [
        "--budget-usd",
        "2",
        "--tasks",
        set,
        "--cold-cache",
        "--stop-on-pass",
        "--edit-tool",
        "--prefix-cache",
      ],
      (turn) => {
        if (turn === 0)
          return reply(
            [
              use("edit_file", {
                path: "stockroom/inventory.py",
                old_string: original,
                new_string: fix,
              }),
            ],
            "tool_use",
          );
        if (turn === 1) return reply([use("run_check", {})], "tool_use");
        throw new Error("A passing check must not request a summary");
      },
    );
    expect(report.config).toMatchObject({
      coldCache: true,
      stopOnPass: true,
      editTool: true,
      prefixCache: true,
    });
    expect(
      report.attempts.map((a) => [a.configuration, a.passed, a.turns]),
    ).toEqual([
      ["baseline", true, 2],
      ["agenthead", true, 2],
    ]);
    expect(requests).toHaveLength(4);
    expect(requests[0]!.system).toEqual(requests[2]!.system);
    for (const request of requests) {
      expect(request.messages[0]!.content).toMatch(/^Attempt nonce: /);
      expect(
        (request.tools as Anthropic.Tool[]).some((t) => t.name === "edit_file"),
      ).toBe(true);
      expect(request.system).toEqual([
        expect.objectContaining({ cache_control: { type: "ephemeral" } }),
      ]);
      expect((request.tools!.at(-1) as Anthropic.Tool).cache_control).toEqual({
        type: "ephemeral",
      });
    }
    expect(requests[0]!.messages[0]!.content).not.toEqual(
      requests[2]!.messages[0]!.content,
    );
    for (const attempt of report.attempts)
      expect(attempt.requests).toEqual(
        [1, 2].map((turn) => ({
          turn,
          usageReported: true,
          inputTokens: 3_500,
          cachedTokens: 2_000,
          cacheWriteTokens: 500,
          outputTokens: 200,
          unreportedCost: 0,
        })),
      );
  });

  it("allows opting out of cold-cache isolation explicitly", async () => {
    const { report, requests } = await runWith(
      ["--budget-usd", "2", "--tasks", set, "--no-cold-cache"],
      () =>
        reply([{ type: "text", text: "Done.", citations: null }], "end_turn"),
    );
    expect(report.config.coldCache).toBe(false);
    expect(requests).toHaveLength(2);
    for (const request of requests)
      expect(request.messages[0]!.content).not.toMatch(/^Attempt nonce: /);
  });

  it("stops at the cap and says so", async () => {
    const { report, requests, output } = await runWith(
      ["--budget-usd", "0.4", "--tasks", set],
      () =>
        reply([use("list_files", {})], "tool_use", { output_tokens: 15_000 }),
    );
    expect(requests).toHaveLength(1);
    expect(report.stopped).toEqual({
      plannedAttempts: 2,
      reason: expect.stringContaining("left of the run budget"),
    });
    expect(report.attempts).toMatchObject([
      { configuration: "baseline", reason: "budget" },
    ]);
    expect(report.summary.baseline.totalCost).toBeLessThanOrEqual(0.4);
    expect(output).toContain("agenthead-bench: stopped after 1 of 2 attempts:");
    expect(output).toContain("Stopped early: 1 of 2 planned attempts ran.");
  });

  it("runs the bundled coding tasks by default, and starts none the cap cannot cover", async () => {
    const { report, requests } = await runWith(["--budget-usd", "0.01"], () => {
      throw new Error("no call should be made");
    });
    expect(requests).toEqual([]);
    expect(report.attempts).toEqual([]);
    expect(report.stopped?.plannedAttempts).toBe(
      2 *
        (await readdir(coding, { withFileTypes: true })).filter((entry) =>
          entry.isDirectory(),
        ).length,
    );
  });
});

it.each([
  undefined,
  "Python preflight: prepare a venv on PATH or set AGENTHEAD_BENCH_PYTHON",
  "The run budget was spent.",
])(
  "prints the real stop reason without inventing a budget stop: %s",
  async (reason) => {
    const directory = await mkdtemp(join(tmpdir(), "bench-stop-reason-"));
    const output = vi.spyOn(process.stdout, "write").mockReturnValue(true);
    const stderr = vi.spyOn(process.stderr, "write").mockReturnValue(true);
    const runner = vi
      .spyOn(runnerModule, "runTasks")
      .mockImplementation(async (_tasks, _agent, config) => {
        if (reason) config.onStop?.(reason);
        return [];
      });
    try {
      const file = join(directory, "report.json");
      await runCli(["run", "--agent", "fake", "--tasks", tasks, "--out", file]);
      const report: Report = JSON.parse(await readFile(file, "utf8"));
      const expected =
        reason ?? "The run stopped before all attempts completed.";
      expect(report.stopped?.reason).toBe(expected);
      const text = output.mock.calls.map(([arg]) => String(arg)).join("");
      expect(text).toContain(expected);
      expect(stderr.mock.calls.map(([arg]) => String(arg)).join("")).toContain(
        expected,
      );
      if (reason !== "The run budget was spent.")
        expect(text).not.toContain("budget was spent");
    } finally {
      stderr.mockRestore();
      runner.mockRestore();
      output.mockRestore();
      await rm(directory, { recursive: true, force: true, maxRetries: 10 });
    }
  },
);
