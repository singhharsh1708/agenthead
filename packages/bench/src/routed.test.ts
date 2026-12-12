import {
  executablePath,
  writeNodeExecutable,
  execTestCommand,
} from "../../../test/helpers.js";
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
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type AgentAdapter as NativeAdapter,
  type RunOptions,
} from "@agenthead/conductor";
import { runCli } from "./cli.js";
import * as routingConfig from "./routing-config.js";
import { classifyTask } from "@agenthead/core";
import * as core from "@agenthead/core";
import { calculateCost, type PricingTable } from "./pricing.js";
import {
  buildReport,
  buildRoutedComparison,
  renderMarkdown,
  renderRoutedComparison,
  serializeReport,
  type Report,
  type RoutedComparison,
} from "./report.js";
import {
  RoutedAgentAdapter,
  denyRules,
  rulePath,
  withDenyRules,
} from "./routed.js";
import {
  benchRoute,
  parseBenchRouting,
  validateRoutedConfig,
} from "./routing-config.js";
import { runTasks, withRunDefaults, type RunConfig } from "./runner.js";
import { digestTree, loadTasks, type Task } from "./tasks.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const teamRouting = parseBenchRouting(
  JSON.parse(
    await readFile(join(root, "bench-results/routing/team.json"), "utf8"),
  ),
);
const singleRouting = parseBenchRouting(
  JSON.parse(
    await readFile(join(root, "bench-results/routing/single.json"), "utf8"),
  ),
);
// Synthetic prices only. Never contact an agent or load real credentials.
const pricing: PricingTable = {
  "gpt-6.1-sol": { input: 1, output: 2, cached: 0.25 },
  "gpt-6.2-astra": { input: 10, output: 20, cached: 2.5 },
};
const usage = {
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 40,
  cacheWriteTokens: 10,
  reasoningTokens: 5,
};
function config(
  agent: "team" | "single",
  extra: Partial<RunConfig> = {},
): RunConfig {
  return {
    agent,
    model: agent === "team" ? "routed-team" : singleRouting.implement.model,
    routing: agent === "team" ? teamRouting : singleRouting,
    pricing,
    rates: pricing["gpt-6.2-astra"]!,
    repeats: 1,
    budget: Infinity,
    permissions: "workspace-write",
    checkTimeoutMs: 10_000,
    contextBudget: "adaptive",
    ...extra,
  };
}

let directory: string;
let tasks: Task[];
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bench-routed-test-"));
  const taskDir = join(directory, "set/task");
  await mkdir(join(taskDir, "fixture"), { recursive: true });
  await writeFile(join(taskDir, "fixture/value.txt"), "broken");
  await writeFile(
    join(taskDir, "check.mjs"),
    `import { readFileSync, writeFileSync } from 'node:fs';
const value = readFileSync('value.txt', 'utf8');
writeFileSync('check-leak', 'HIDDEN CHECK');
process.exit(value === 'fixed' ? 0 : 1);`,
  );
  await writeFile(
    join(taskDir, "task.json"),
    JSON.stringify({
      id: "task",
      group: "coding",
      prompt: "Fix value.txt",
      fixture: "fixture",
      check: ["node", "{taskDir}/check.mjs"],
    }),
  );
  tasks = await loadTasks(join(directory, "set"));
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true, maxRetries: 10 });
});

function fake({
  fix = true,
  wrong = false,
  blockOnce = false,
  alwaysBlock = false,
  failedCheckShip = false,
  missingUsage = false,
  fail = false,
  timeout = false,
  leak = "",
} = {}) {
  const calls: RunOptions[] = [];
  const reviews = new Map<string, number>();
  const adapter: NativeAdapter = {
    name: "codex",
    async run(options) {
      calls.push(options);
      expect(await readdir(options.cwd)).not.toContain("check-leak");
      expect(await readdir(options.cwd)).not.toContain("check.mjs");
      expect(options.prompt).not.toContain("HIDDEN CHECK");
      let finalMessage = "Plan: fix value and run local checks.";
      if (/^(Implement the task|Fix the review)/m.test(options.prompt)) {
        if (fix)
          await writeFile(
            join(options.cwd, "value.txt"),
            wrong ? "wrong" : "fixed",
          );
        finalMessage = `Implemented. ${leak}`.trim();
      } else if (/^Independently/m.test(options.prompt)) {
        const id = options.env!.AGENTHEAD_TASK!;
        const count = reviews.get(id) ?? 0;
        reviews.set(id, count + 1);
        // Verifier edits must never reach implementation or scoring workspace.
        await writeFile(join(options.cwd, "value.txt"), "verifier-only");
        const block =
          alwaysBlock || failedCheckShip || (blockOnce && count === 0);
        finalMessage = `Inspected the value.\nCHECK: {"command":"local check","exitCode":${block ? 1 : 0},"output":"fake result"}\nVERDICT: ${block && !failedCheckShip ? "BLOCK" : "SHIP"}`;
      }
      return {
        exitCode: fail ? 1 : 0,
        usage: missingUsage ? undefined : usage,
        changedFiles: [],
        timedOut: timeout,
        finalMessage,
        stdoutTail: "",
        stderrTail: "",
      };
    },
  };
  return { calls, adapter };
}

describe("routed conductor benchmark", () => {
  it("records the AgentHead pack and the plan's size, and keeps file text out of both", async () => {
    const { adapter } = fake();
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { maxRounds: 0 }),
    );
    const baseline = attempts.find((a) => a.configuration === "baseline")!;
    const agenthead = attempts.find((a) => a.configuration === "agenthead")!;
    expect(baseline.pack).toBeUndefined();
    // One six-byte file: the adaptive pack would not pay, and says so.
    expect(agenthead.pack).toMatchObject({
      budgetMode: "adaptive",
      decision: "none",
      layout: "ranked",
    });
    expect(JSON.stringify(agenthead)).not.toContain('"text"');
    expect(agenthead.pack!.reason).toContain("none was sent");
    for (const attempt of attempts) {
      expect(attempt.conductor!.planChars).toBe(
        "Plan: fix value and run local checks.".length,
      );
      const plan = attempt.conductor!.calls.find((c) => c.role === "plan")!;
      expect(plan.outputChars).toBe(attempt.conductor!.planChars);
      expect(attempt.costEstimated).toBeUndefined();
      // These OpenAI-style tables have one write price, defaulting to input.
      expect(attempt.costLowerBound).toBeUndefined();
    }
  });

  it.each([
    {
      path: "tests/test_value.py",
      status: "block",
      blockedEdits: ["tests/test_value.py"],
      configEdits: [],
      addedTests: [],
    },
    {
      path: "pytest.toml",
      status: "ship",
      blockedEdits: [],
      configEdits: ["pytest.toml"],
      addedTests: [],
    },
    {
      path: "tests/test_new.py",
      status: "ship",
      blockedEdits: [],
      configEdits: [],
      addedTests: ["tests/test_new.py"],
    },
  ])(
    "carries $path protection outcomes into routed telemetry",
    async ({ path, status, ...protection }) => {
      await mkdir(join(directory, "set/task/fixture/tests"), {
        recursive: true,
      });
      await writeFile(
        join(directory, "set/task/fixture/tests/test_value.py"),
        "# original test\n",
      );
      const { adapter } = fake();
      const originalRun = adapter.run.bind(adapter);
      adapter.run = async (options) => {
        const result = await originalRun(options);
        if (options.role === "implement") {
          await mkdir(join(options.cwd, "tests"), { recursive: true });
          await writeFile(join(options.cwd, path), "# fixture edit\n");
        }
        return result;
      };
      const [attempt] = await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", { maxRounds: 0, configurations: ["baseline"] }),
      );
      expect(attempt!.conductor).toMatchObject({ status, protection });
      expect(JSON.parse(JSON.stringify(attempt)).conductor).toMatchObject({
        status,
        protection,
      });
    },
  );

  it("gives each role the conductor's default time, unless the config sets it", async () => {
    const limits = async (extra: Partial<RunConfig>) => {
      const { adapter, calls } = fake();
      await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", {
          maxRounds: 0,
          configurations: ["baseline"],
          ...extra,
        }),
      );
      return Object.fromEntries(calls.map((c) => [c.role, c.timeoutMs]));
    };
    // Other bench modes keep the old limits: plan and implement 300 s, verify 900 s.
    expect(await limits({})).toEqual({
      plan: 300_000,
      implement: 300_000,
      verify: 900_000,
    });
    expect(
      await limits({
        roleTimeoutsMs: { plan: 600_000, implement: 1_500_000 },
      }),
    ).toEqual({ plan: 600_000, implement: 1_500_000, verify: 900_000 });
    // A role's limit never exceeds what is left of the attempt's own.
    const bounded = await limits({
      roleTimeoutsMs: { verify: 5_000 },
      attemptTimeoutMs: 8_000,
    });
    expect(bounded.plan).toBeLessThanOrEqual(8_000);
    expect(bounded.verify).toBe(5_000);
  });

  it("validates role timeouts", () => {
    const check = (roleTimeoutsMs: unknown) =>
      validateRoutedConfig({
        ...config("team"),
        roleTimeoutsMs: roleTimeoutsMs as never,
      });
    expect(() => check({ plan: 1 })).not.toThrow();
    expect(() => check({ plan: 0 })).toThrow("roleTimeoutsMs.plan");
    expect(() => check({ plan: 2 ** 31 })).toThrow("roleTimeoutsMs.plan");
    expect(() => check({ review: 5 })).toThrow("roleTimeoutsMs");
  });

  it("keeps the routed token budget default of 100,000 outside SWE-bench", () => {
    expect(withRunDefaults(config("team")).budgetTokens).toBe(100_000);
    expect(
      withRunDefaults(config("team", { budgetTokens: 7 })).budgetTokens,
    ).toBe(7);
  });

  describe("a timed-out implement call", () => {
    // The implementer writes its change, then runs out of time.
    function timesOut(role: "implement" | "plan", reported?: typeof usage) {
      const { adapter, calls } = fake();
      const run = adapter.run.bind(adapter);
      adapter.run = async (options) => {
        const result = await run(options);
        return result.finalMessage.startsWith("Implemented") &&
          role === "implement"
          ? { ...result, exitCode: null, timedOut: true, usage: reported }
          : /^Plan this task/m.test(options.prompt) && role === "plan"
            ? { ...result, exitCode: null, timedOut: true, usage: reported }
            : result;
      };
      return { adapter, calls };
    }

    it("still reviews the patch, and marks the unreported cost an estimate and a lower bound", async () => {
      const { adapter, calls } = timesOut("implement");
      const [attempt] = await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", { maxRounds: 0, configurations: ["baseline"] }),
      );
      // The reviewer passed what the implementer left, and the check agrees.
      expect(attempt).toMatchObject({
        passed: true,
        costEstimated: true,
        costLowerBound: true,
      });
      expect(attempt!.conductor).toMatchObject({
        status: "ship",
        estimatedUsage: true,
      });
      expect(
        attempt!.conductor!.calls.find((c) => c.role === "implement"),
      ).toMatchObject({ timedOut: true, estimated: true });
      expect(calls.some((c) => c.role === "verify")).toBe(true);
    });

    it("is unverified_patch when the review cannot pass it", async () => {
      const { adapter } = timesOut("implement", usage);
      const original = adapter.run.bind(adapter);
      adapter.run = async (options) => {
        const result = await original(options);
        return options.role === "verify"
          ? { ...result, exitCode: null, timedOut: true, finalMessage: "" }
          : result;
      };
      const [attempt] = await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", { maxRounds: 0, configurations: ["baseline"] }),
      );
      expect(attempt!.conductor!.status).toBe("unverified_patch");
      expect(attempt!.reason).toBe("timeout");
      // Usage was reported, so only the lower bound flag is set.
      expect(attempt!.costEstimated).toBeUndefined();
      expect(attempt!.costLowerBound).toBe(true);
    });

    it("a timeout whose usage was reported is a lower bound, not an estimate", async () => {
      const { adapter } = timesOut("plan", usage);
      const [attempt] = await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", { maxRounds: 0, configurations: ["baseline"] }),
      );
      expect(attempt!.costLowerBound).toBe(true);
      expect(attempt!.costEstimated).toBeUndefined();
      expect(attempt!.conductor!.status).toBe("failed");
    });
  });

  it("serializes SHIP downgrade provenance and accepts calls without the optional fields", async () => {
    const { adapter } = fake({ failedCheckShip: true });
    const cfg = config("team", { maxRounds: 0 });
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      cfg,
    );
    const report = JSON.parse(
      serializeReport(buildReport(cfg, attempts)),
    ) as Report;
    for (const attempt of report.attempts) {
      expect(attempt.passed).toBe(true);
      expect(attempt.conductor!.calls.at(-1)).toMatchObject({
        reviewerVerdict: "SHIP",
        verdict: "BLOCK",
        downgradeReason:
          "SHIP requires at least one reported check and all reported checks must pass.",
      });
      for (const call of attempt.conductor!.calls) {
        delete call.reviewerVerdict;
        delete call.downgradeReason;
      }
    }
    expect(() =>
      buildRoutedComparison(report, {
        ...report,
        config: {
          ...report.config,
          agent: "single",
          model: singleRouting.implement.model,
          routing: singleRouting,
        },
      }),
    ).not.toThrow();
  });

  it("pairs an explicit default pack layout with an omitted one, and rejects a real difference", async () => {
    const { adapter } = fake();
    const cfg = config("team", { maxRounds: 0 });
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      cfg,
    );
    const report = JSON.parse(
      serializeReport(buildReport(cfg, attempts)),
    ) as Report;
    const single = (extra: object) => ({
      ...report,
      config: {
        ...report.config,
        agent: "single" as const,
        model: singleRouting.implement.model,
        routing: singleRouting,
        ...extra,
      },
    });
    expect(() =>
      buildRoutedComparison(
        report,
        single({ packLayout: "ranked", recite: false }),
      ),
    ).not.toThrow();
    expect(() =>
      buildRoutedComparison(report, single({ packLayout: "edges" })),
    ).toThrow("Comparison settings differ: packLayout");
    expect(() =>
      buildRoutedComparison(report, single({ recite: true })),
    ).toThrow("Comparison settings differ: recite");
    expect(() =>
      buildRoutedComparison(
        report,
        single({ packRoles: ["plan", "implement"], verifierSandbox: "on" }),
      ),
    ).not.toThrow();
    expect(() =>
      buildRoutedComparison(report, single({ packRoles: ["plan"] })),
    ).toThrow("Comparison settings differ: packRoles");
    expect(() =>
      buildRoutedComparison(report, single({ verifierSandbox: "off" })),
    ).toThrow("Comparison settings differ: verifierSandbox");
    // A report without these fields predates them: it ran fixed, fresh and legacy.
    expect(() =>
      buildRoutedComparison(
        report,
        single({
          packSize: "fixed",
          reuseSession: false,
          promptOrder: "legacy",
        }),
      ),
    ).not.toThrow();
    for (const [key, value] of [
      ["packSize", "adaptive"],
      ["reuseSession", true],
      ["promptOrder", "stable"],
    ] as const)
      expect(() =>
        buildRoutedComparison(report, single({ [key]: value })),
      ).toThrow(`Comparison settings differ: ${key}`);
    // Two runs of the new defaults pair.
    const now = {
      packSize: "adaptive",
      reuseSession: true,
      promptOrder: "stable",
    };
    expect(() =>
      buildRoutedComparison(
        { ...report, config: { ...report.config, ...now } } as typeof report,
        single(now),
      ),
    ).not.toThrow();
  });

  it.each([
    ["team", "PATH"],
    ["single", "PATH"],
    ["team", "override"],
    ["single", "explicit interpreter"],
  ] as const)(
    "shares the Python/pytest toolchain with all %s roles using %s",
    async (mode, selection) => {
      // Fake Python is a real executable: exercise PATH lookup, preflight flags,
      // launchers and hidden scoring without requiring pytest on the test host.
      const bin = join(directory, "venv with spaces and ' quote", "bin");
      const python = executablePath(join(bin, "python3"));
      const log = join(directory, "python-calls.jsonl");
      await mkdir(bin, { recursive: true });
      writeNodeExecutable(
        python,
        `
const fs = require('node:fs');
const args = process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({args, cwd: process.cwd()}) + '\\n');
if (args.includes('-c')) {
  if (!args.includes('import sys; print(sys.executable)')) process.exit(1);
  console.log(${JSON.stringify(python)});
} else if (args.includes('-m')) {
  if (args.slice(-3).join(' ') !== '-m pytest --version') process.exit(1);
  console.log('pytest test-toolchain');
} else {
  process.exit(fs.readFileSync('value.txt', 'utf8') === 'fixed' ? 0 : 1);
}
`,
      );
      if (selection === "PATH")
        vi.stubEnv("PATH", [bin, process.env.PATH].join(delimiter));
      vi.stubEnv(
        "AGENTHEAD_BENCH_PYTHON",
        selection === "override" ? python : "",
      );
      const task = {
        ...tasks[0]!,
        group: "python",
        check: [
          selection === "explicit interpreter" ? python : "python3",
          "-I",
          "-B",
          "{taskDir}/check.py",
        ],
      };
      await writeFile(join(task.directory!, "check.py"), "Hidden scoring code");
      const { adapter, calls } = fake();
      const run = adapter.run.bind(adapter);
      adapter.run = async (options) => {
        for (const command of ["python", "python3"])
          expect(
            execTestCommand(
              command,
              ["-I", "-B", "-m", "pytest", "--version"],
              {
                cwd: options.cwd,
                env: { ...process.env, ...options.env },
                encoding: "utf8",
              },
            ).trim(),
          ).toBe("pytest test-toolchain");
        return run(options);
      };
      const attempts = await runTasks(
        [task],
        new RoutedAgentAdapter(mode, [adapter]),
        config(mode),
      );
      expect(attempts).toHaveLength(2);
      expect(
        attempts.every(
          (attempt) => attempt.passed && attempt.conductor?.status === "ship",
        ),
      ).toBe(true);
      expect(calls).toHaveLength(6);
      const pythonCalls = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as { args: string[]; cwd: string });
      expect(
        pythonCalls.filter((call) => call.args.includes("-c")),
      ).toHaveLength(1);
      expect(
        pythonCalls.filter((call) => call.args.includes("-m")),
      ).toHaveLength(12);
      const hidden = pythonCalls.filter((call) =>
        call.args.at(-1)?.endsWith("check.py"),
      );
      expect(hidden).toHaveLength(2);
      expect(
        hidden.every((call) => call.args.slice(0, 2).join(" ") === "-I -B"),
      ).toBe(true);
      for (const call of calls)
        await expect(
          access(call.env!.PATH!.split(delimiter)[0]!),
        ).rejects.toThrow();
    },
    30_000,
  );

  it.each(["missing interpreter", "missing pytest"])(
    "stops Python routed runs before any agent calls for %s",
    async (kind) => {
      const python = executablePath(join(directory, "python3"));
      if (kind === "missing pytest")
        writeNodeExecutable(
          python,
          "console.error('No module named pytest'); process.exit(1);",
        );
      vi.stubEnv("AGENTHEAD_BENCH_PYTHON", python);
      const { adapter, calls } = fake();
      const onStop = vi.fn();
      // A non-Python task comes first: preflight must reject the whole selection
      // before that task can spend any model usage.
      await expect(
        runTasks(
          [
            tasks[0]!,
            {
              ...tasks[0]!,
              id: "python-task",
              group: "python",
              check: ["python3", "-I", "-B", "-m", "pytest"],
            },
          ],
          new RoutedAgentAdapter("team", [adapter]),
          config("team", { onStop }),
        ),
      ).rejects.toThrow(/Prepare a venv.*PATH.*AGENTHEAD_BENCH_PYTHON/);
      expect(calls).toHaveLength(0);
      expect(onStop).toHaveBeenCalledWith(
        expect.stringContaining("must run with pytest installed"),
      );
    },
  );

  it("runs both modes through real conductor fixes, fresh verification and isolated hidden scoring", async () => {
    const before = await digestTree(join(directory, "set"));
    for (const mode of ["team", "single"] as const) {
      const { calls, adapter } = fake({ blockOnce: true });
      const cfg = config(mode, { repeats: 2 });
      const attempts = await runTasks(
        tasks,
        new RoutedAgentAdapter(mode, [adapter]),
        cfg,
      );
      expect(attempts).toHaveLength(4);
      expect(calls).toHaveLength(20);
      const nonces = new Set<string>();
      for (const attempt of attempts) {
        expect(attempt.passed).toBe(true);
        expect(attempt.conductor).toMatchObject({
          status: "ship",
          fixRounds: 1,
          rounds: 2,
          tokensByRole: { plan: 120, implement: 240, verify: 240 },
          verification: mode === "team" ? "independent" : "self",
          estimatedUsage: false,
        });
        expect(
          attempt.conductor!.calls.map((call) => call.verdict).filter(Boolean),
        ).toEqual(["BLOCK", "SHIP"]);
        expect(
          attempt
            .conductor!.calls.filter((call) => call.role === "verify")
            .map((call) => call.reviewerVerdict),
        ).toEqual(["BLOCK", "SHIP"]);
        expect(
          attempt
            .conductor!.calls.filter((call) => call.role === "verify")
            .map((call) => call.finalMessage),
        ).toEqual([
          'Inspected the value.\nCHECK: {"command":"local check","exitCode":1,"output":"fake result"}\nVERDICT: BLOCK',
          'Inspected the value.\nCHECK: {"command":"local check","exitCode":0,"output":"fake result"}\nVERDICT: SHIP',
        ]);
        const expected = attempt.conductor!.calls.reduce(
          (sum, call) => sum + calculateCost(usage, pricing[call.model]!),
          0,
        );
        expect(attempt.cost).toBeCloseTo(expected, 12);
        expect(attempt.inputTokens).toBe(500);
        expect(attempt.outputTokens).toBe(100);
        expect(attempt.reasoningTokens).toBe(25);
        expect(attempt.wallTimeMs).toBeGreaterThan(0);
        for (const call of attempt.conductor!.calls)
          expect(call.wallTimeMs).toBeGreaterThan(0);
      }
      for (let i = 0; i < calls.length; i += 5) {
        const group = calls.slice(i, i + 5);
        const route = cfg.routing!;
        expect(group.map((call) => [call.model, call.effort])).toEqual(
          [
            route.plan,
            route.implement,
            route.verify,
            route.implement,
            route.verify,
          ].map((target) => [target.model, target.effort]),
        );
        expect(group[0]!.permissions).toBe("read-only");
        expect(group[1]!.cwd).toBe(group[3]!.cwd);
        expect(group[2]!.cwd).not.toBe(group[1]!.cwd);
        expect(group[2]!.cwd).not.toBe(group[4]!.cwd);
        const nonce = group[0]!.prompt.match(/Attempt nonce: ([^\n]+)/)![1]!;
        nonces.add(nonce);
        for (const call of group)
          expect(call.prompt).toContain(`Attempt nonce: ${nonce}`);
        for (const call of group)
          await expect(access(call.cwd)).rejects.toThrow();
      }
      expect(nonces.size).toBe(4);
      const report = buildReport(cfg, attempts);
      expect(report.costBasis).toBe("estimated");
      expect(report.summary.baseline).toMatchObject({
        successes: 2,
        rounds: 4,
        fixRounds: 2,
        checksPassedWhileBlocked: 0,
      });
      expect(renderMarkdown(report)).toContain("estimated API-equivalent USD");
    }
    expect(await digestTree(join(directory, "set"))).toBe(before);
  }, 30_000);

  it("scores hidden failures despite SHIP and hidden passes despite BLOCK", async () => {
    const bad = fake({ wrong: true });
    const failed = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [bad.adapter]),
      config("team", { maxRounds: 0 }),
    );
    expect(failed.every((attempt) => !attempt.passed)).toBe(true);
    expect(
      failed.every((attempt) => attempt.conductor?.status === "ship"),
    ).toBe(true);
    const blocked = fake({ alwaysBlock: true });
    const passed = await runTasks(
      tasks,
      new RoutedAgentAdapter("single", [blocked.adapter]),
      config("single", { maxRounds: 0 }),
    );
    expect(
      passed.every(
        (attempt) => attempt.passed && attempt.conductor?.status === "block",
      ),
    ).toBe(true);
    const report = buildReport(config("single", { maxRounds: 0 }), passed);
    for (const scope of [report.summary, ...report.groups, ...report.tasks]) {
      expect(scope.baseline.checksPassedWhileBlocked).toBe(1);
      expect(scope.agenthead.checksPassedWhileBlocked).toBe(1);
    }
    expect(renderMarkdown(report)).toContain("Checks passed while BLOCK");
    const saved = JSON.parse(serializeReport(report)) as Report;
    expect(saved.attempts[0]!.conductor!.calls.at(-1)!.finalMessage).toContain(
      "Inspected the value.",
    );
  });

  it("retains cost on failures, timeouts, token stops, and estimates missing usage", async () => {
    for (const options of [
      { fail: true },
      { timeout: true },
      { missingUsage: true },
    ]) {
      const { adapter } = fake(options);
      const attempts = await runTasks(
        tasks,
        new RoutedAgentAdapter("single", [adapter]),
        config("single", { maxRounds: 0 }),
      );
      for (const attempt of attempts) {
        expect(attempt.cost).toBeGreaterThan(0);
        expect(attempt.conductor!.calls.length).toBeGreaterThan(0);
        if (options.missingUsage)
          expect(attempt.conductor!.estimatedUsage).toBe(true);
        else {
          expect(attempt).toMatchObject({
            passed: false,
            reason: options.timeout ? "timeout" : "agent_error",
          });
          if (options.timeout) {
            expect(attempt.error).toContain("Agent timed out");
            expect(attempt.error).not.toContain("wall-time limit reached");
          }
        }
      }
    }
    const { adapter, calls } = fake();
    const stopped = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { budgetTokens: 1 }),
    );
    expect(calls).toHaveLength(0);
    expect(
      stopped.every(
        (attempt) => !attempt.passed && attempt.conductor?.status === "budget",
      ),
    ).toBe(true);
  });

  it("uses warm task prompts only on explicit opt-out and enforces read-only", async () => {
    const { calls, adapter } = fake({ fix: false });
    await runTasks(
      tasks,
      new RoutedAgentAdapter("single", [adapter]),
      config("single", {
        coldCache: false,
        permissions: "read-only",
        maxRounds: 0,
      }),
    );
    expect(
      calls.every(
        (call) =>
          !call.prompt.includes("Attempt nonce:") &&
          call.permissions === "read-only",
      ),
    ).toBe(true);
  });

  it("sends packs only in AgentHead and applies estimated USD limits through the existing runner", async () => {
    const packed = fake();
    await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [packed.adapter]),
      config("team", { contextBudget: 4000 }),
    );
    expect(
      packed.calls
        .slice(0, 3)
        .every(
          (call) => !call.prompt.includes("AgentHead selected this context"),
        ),
    ).toBe(true);
    // The planner and the first implement call get the pack; the verifier a summary.
    expect(
      packed.calls
        .slice(3, 5)
        .every((call) =>
          call.prompt.includes("AgentHead selected this context"),
        ),
    ).toBe(true);
    expect(packed.calls[5]!.prompt).not.toContain(
      "AgentHead selected this context",
    );
    expect(packed.calls[5]!.prompt).toContain(
      "AgentHead selected context from the repository",
    );
    const capped = fake();
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [capped.adapter]),
      config("team", { runBudget: 0.000001 }),
    );
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.cost).toBeGreaterThan(0.000001);
    const rejected = fake();
    const rejectedAttempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("single", [rejected.adapter]),
      config("single", { budget: 0 }),
    );
    expect(
      rejectedAttempts.every((attempt) => !attempt.passed && attempt.cost > 0),
    ).toBe(true);
  });

  it("validates routes, all model prices, caps and unsupported flags before dispatch", async () => {
    expect(() => parseBenchRouting({ ...teamRouting, typo: true })).toThrow(
      /only plan/,
    );
    expect(() => parseBenchRouting({ plan: teamRouting.plan })).toThrow();
    expect(() =>
      parseBenchRouting({
        ...teamRouting,
        verify: { ...teamRouting.verify, effort: "low" },
      }),
    ).toThrow(/medium or high/);
    expect(() =>
      validateRoutedConfig(config("single", { routing: teamRouting })),
    ).toThrow(/same agent and model/);
    expect(() =>
      validateRoutedConfig(config("team", { routing: singleRouting })),
    ).toThrow(/different agent or model/);
    expect(() =>
      validateRoutedConfig(
        config("single", {
          routing: singleRouting,
          repro: { command: ["node", "{file}"] },
        }),
      ),
    ).toThrow(/--agent team/);
    expect(() =>
      validateRoutedConfig(
        config("team", {
          routing: teamRouting,
          repro: { command: ["node", "{file}"] },
        }),
      ),
    ).not.toThrow();
    const { calls, adapter } = fake();
    for (const extra of [
      { pricing: { "gpt-6.1-sol": pricing["gpt-6.1-sol"]! } },
      { repeats: 51 },
      { maxRounds: 3 },
      { attemptTimeoutMs: 3_600_001 },
      { stopOnPass: true },
      { maxAttempts: 0 },
      { repackIterations: 1 },
      { repackAfterPlan: true, repackIterations: 0 },
      { repackAfterPlan: true, repackIterations: 1.5 },
    ]) {
      await expect(
        runTasks(
          tasks,
          new RoutedAgentAdapter("team", [adapter]),
          config("team", extra),
        ),
      ).rejects.toThrow();
    }
    expect(calls).toHaveLength(0);
    // Core still rejects self-verification; only the explicit control bypasses it.
    const input = {
      task: "Fix a bug",
      taskClass: "bug_fix" as const,
      agents: [{ agent: "codex" }],
    };
    expect(() => benchRoute(input, singleRouting, false)).toThrow(
      /independent verifier/,
    );
    expect(benchRoute(input, singleRouting, true)).toHaveLength(3);
  });

  it("caps fix rounds and retains spend before a per-attempt token stop", async () => {
    const blocked = fake({ alwaysBlock: true });
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [blocked.adapter]),
      config("team"),
    );
    expect(blocked.calls).toHaveLength(14);
    for (const attempt of attempts)
      expect(attempt.conductor).toMatchObject({
        status: "block",
        fixRounds: 2,
        rounds: 3,
      });
    const report = buildReport(config("team"), attempts);
    expect(report.summary.baseline.checksPassedWhileBlocked).toBe(1);
    expect(report.summary.agenthead.checksPassedWhileBlocked).toBe(1);
    const limited = fake();
    const stopped = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [limited.adapter]),
      config("team", { budgetTokens: 120 }),
    );
    for (const attempt of stopped) {
      expect(attempt.reason).toBe("budget");
      expect(attempt.cost).toBeGreaterThan(0);
      expect(attempt.conductor!.calls).toHaveLength(1);
    }
  });

  it.each([undefined, 3600])(
    "runs CLI team/single and compare offline with timeout %s",
    async (timeoutSeconds) => {
      const output: string[] = [];
      vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
        output.push(String(chunk));
        return true;
      });
      const prices = join(directory, "prices.json");
      await writeFile(prices, JSON.stringify(pricing));
      const reports: Report[] = [];
      for (const mode of ["team", "single"] as const) {
        const { adapter, calls } = fake();
        await runCli(
          [
            "run",
            "--agent",
            mode,
            "--routing",
            join(root, `bench-results/routing/${mode}.json`),
            "--pricing",
            prices,
            "--tasks",
            join(directory, "set"),
            "--out",
            join(directory, `${mode}.json`),
            ...(timeoutSeconds === undefined
              ? []
              : ["--attempt-timeout", String(timeoutSeconds)]),
          ],
          { conductorAdapters: [adapter] },
        );
        reports.push(
          JSON.parse(await readFile(join(directory, `${mode}.json`), "utf8")),
        );
        const expectedTimeoutMs = (timeoutSeconds ?? 1800) * 1000;
        expect(reports.at(-1)!.config.attemptTimeoutMs).toBe(expectedTimeoutMs);
        expect(calls).toHaveLength(6);
        for (const call of calls) {
          const perCall = /^Independently/m.test(call.prompt)
            ? 900_000
            : 300_000;
          expect(call.timeoutMs).toBe(Math.min(perCall, expectedTimeoutMs));
        }
      }
      await runCli([
        "compare",
        "--team",
        join(directory, "team.json"),
        "--single",
        join(directory, "single.json"),
        "--out",
        join(directory, "comparison.json"),
      ]);
      const comparison: RoutedComparison = JSON.parse(
        await readFile(join(directory, "comparison.json"), "utf8"),
      );
      expect(comparison.kind).toBe("routed-team-vs-single");
      const markdown = renderRoutedComparison(comparison);
      for (const text of [
        "team Estimated USD/success",
        "single Estimated USD/success",
        "team Success rate",
        "single Wall time (s)",
        "single Fix rounds",
        "team Checks passed while BLOCK",
        "single Checks passed while BLOCK",
        "self-verification",
        "baseline",
        "agenthead",
      ])
        expect(markdown).toContain(text);
      expect(output.join("")).toContain(markdown);
      expect(JSON.parse(serializeReport(comparison))).toEqual(comparison);
      expect(() => buildRoutedComparison(reports[1]!, reports[0]!)).toThrow(
        /requires/,
      );
      expect(() =>
        buildRoutedComparison(reports[0]!, {
          ...reports[1]!,
          config: { ...reports[1]!.config, coldCache: false },
        }),
      ).toThrow(/coldCache/);
      expect(() =>
        buildRoutedComparison(reports[0]!, { ...reports[1]!, tasks: [] }),
      ).toThrow(/task sets/);
      expect(() =>
        buildRoutedComparison(reports[0]!, {
          ...reports[1]!,
          attempts: reports[1]!.attempts.map((attempt) => ({
            ...attempt,
            taskFingerprint: "changed",
          })),
        }),
      ).toThrow(/fingerprints differ/);
      await expect(runCli(["run", "--agent", "team"])).rejects.toThrow(
        /--routing is required/,
      );
    },
  );

  it.each(["team", "single"] as const)(
    "rejects invalid %s timeouts above the routed ceiling",
    async (mode) => {
      const { adapter, calls } = fake();
      for (const attemptTimeoutMs of [0, -1, NaN, Infinity, 3_600_001]) {
        await expect(
          runTasks(
            tasks,
            new RoutedAgentAdapter(mode, [adapter]),
            config(mode, { attemptTimeoutMs }),
          ),
        ).rejects.toThrow(
          "Routed attempt timeout must be positive and at most 3600 seconds",
        );
      }
      expect(calls).toHaveLength(0);
    },
  );
});

describe("leak guard", () => {
  const leakGuard = {
    canary: "agenthead-canary-abc123",
    paths: ["/home/u/.cache/agenthead-bench/swebench"],
  };

  it("records nothing for a clean run", async () => {
    const { adapter } = fake();
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { maxRounds: 0, leakGuard }),
    );
    for (const attempt of attempts)
      expect(attempt.conductor!.contamination).toBeUndefined();
  });

  it("flags output that names the canary or a guarded path", async () => {
    for (const [leak, what] of [
      ["see agenthead-canary-abc123", "the canary"],
      ["cat /home/u/.cache/agenthead-bench/swebench/x", "a grading path"],
    ] as const) {
      const { adapter } = fake({ leak });
      const attempts = await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", {
          maxRounds: 0,
          leakGuard,
          configurations: ["baseline"],
        }),
      );
      expect(attempts[0]!.conductor!.contamination).toEqual([
        `implement output names ${what}`,
      ]);
    }
  });

  it("does not look for a canary nobody asked for", async () => {
    const { adapter } = fake({ leak: "agenthead-canary-abc123" });
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { maxRounds: 0, configurations: ["baseline"] }),
    );
    expect(attempts[0]!.conductor!.contamination).toBeUndefined();
  });

  it("denies Claude's file tools the guarded directories, in the rule syntax for absolute paths", () => {
    const rules = denyRules(["/home/u/cache/"]);
    for (const tool of ["Read", "Grep", "Glob", "Edit", "Write"]) {
      expect(rules).toContain(`${tool}(//home/u/cache/)`);
      expect(rules).toContain(`${tool}(//home/u/cache/**)`);
    }
    expect(denyRules([])).toEqual([]);
  });

  it("adds a --settings argument, or merges into the verifier's", () => {
    const bare = ["-p", "--model", "m"];
    withDenyRules(bare, ["/a"]);
    expect(
      JSON.parse(bare[bare.indexOf("--settings") + 1]!).permissions.deny,
    ).toContain("Read(//a/**)");
    const verifier = [
      "-p",
      "--settings",
      JSON.stringify({
        sandbox: { enabled: true },
        permissions: { deny: ["Bash(x)"] },
      }),
    ];
    withDenyRules(verifier, ["/a"]);
    expect(verifier.filter((arg) => arg === "--settings")).toHaveLength(1);
    const merged = JSON.parse(verifier[verifier.indexOf("--settings") + 1]!);
    expect(merged.sandbox).toEqual({ enabled: true });
    expect(merged.permissions.deny).toEqual(
      expect.arrayContaining(["Bash(x)", "Read(//a/**)", "Edit(//a/**)"]),
    );
    const untouched = ["-p"];
    withDenyRules(untouched, []);
    expect(untouched).toEqual(["-p"]);
  });

  it("denies Bash commands that name the path only when asked (no sandbox), and keeps the file-tool rules", () => {
    expect(
      denyRules(["/home/u/cache/"]).some((r) => r.startsWith("Bash")),
    ).toBe(false);
    const rules = denyRules(["/home/u/cache/"], true);
    expect(rules).toContain("Bash(*/home/u/cache*)");
    expect(rules).toEqual(
      expect.arrayContaining([
        "Read(//home/u/cache/**)",
        "Write(//home/u/cache/**)",
      ]),
    );
    // A path that would break the rule syntax gets no Bash rule.
    expect(denyRules(["/a(b)"], true).some((r) => r.startsWith("Bash"))).toBe(
      false,
    );
    const args = [
      "--settings",
      JSON.stringify({ sandbox: { enabled: false } }),
      "--allowedTools",
      "Bash",
    ];
    withDenyRules(args, ["/a"], true);
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
    expect(settings.sandbox).toEqual({ enabled: false });
    expect(settings.permissions.deny).toContain("Bash(*/a*)");
  });
});

describe("rulePath", () => {
  it("writes absolute POSIX paths with a leading //", () => {
    expect(rulePath("/home/a/cache")).toBe("//home/a/cache");
  });
  it("normalises Windows drive paths to //c/... form", () => {
    expect(rulePath("C:\\Users\\a\\cache")).toBe("//c/Users/a/cache");
    expect(rulePath("D:/x/y")).toBe("//d/x/y");
  });
  it("keeps relative paths relative", () => {
    expect(rulePath("cache\\dir")).toBe("cache/dir");
  });
});

describe("pack roles", () => {
  const kindOf = (prompt: string) =>
    /^Plan this task/m.test(prompt)
      ? "plan"
      : /^Implement the task/m.test(prompt)
        ? "implement"
        : /^Fix the /m.test(prompt)
          ? "fix"
          : "verify";
  const FULL = "AgentHead selected this context";
  const SUMMARY = "AgentHead selected context from the repository";
  /** plan, implement, verify (BLOCK), fix, verify (SHIP) on the AgentHead arm. */
  async function packedRun(extra: Partial<RunConfig> = {}) {
    const { adapter, calls } = fake({ blockOnce: true });
    const [attempt] = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", {
        contextBudget: 4000,
        configurations: ["agenthead"],
        ...extra,
      }),
    );
    return { attempt: attempt!, calls };
  }

  it("sends the full pack to the planner and the first implement call only, by default", async () => {
    const { attempt, calls } = await packedRun();
    expect(calls.map((call) => kindOf(call.prompt))).toEqual([
      "plan",
      "implement",
      "verify",
      "fix",
      "verify",
    ]);
    for (const call of calls) {
      const full =
        kindOf(call.prompt) === "plan" || kindOf(call.prompt) === "implement";
      expect(call.prompt.includes(FULL), kindOf(call.prompt)).toBe(full);
      expect(call.prompt.includes('<file path="value.txt"')).toBe(full);
      expect(call.prompt.includes(SUMMARY)).toBe(!full);
      if (!full) {
        // The summary names the pack's files; the change comes with the prompt.
        expect(call.prompt).toContain('"value.txt"');
        expect(call.prompt).toContain("Changes so far");
      }
    }
    // The fix round has the verifier's findings, not the pack again.
    const fix = calls[3]!.prompt;
    expect(fix).toContain("Verifier findings:");
    expect(fix).not.toContain("<file path=");
    expect(attempt.conductor!.packRoles).toEqual(["plan", "implement"]);
    expect(attempt.conductor!.calls.map((call) => call.fullTask)).toEqual([
      true,
      true,
      false,
      false,
      false,
    ]);
  });

  it("sends the pack to every call with packRoles all, as before, and records nothing extra", async () => {
    const { attempt, calls } = await packedRun({
      packRoles: ["plan", "implement", "fix", "verify"],
    });
    expect(calls.every((call) => call.prompt.includes(FULL))).toBe(true);
    expect(calls.some((call) => call.prompt.includes(SUMMARY))).toBe(false);
    expect(attempt.conductor!.packRoles).toBeUndefined();
    expect(
      attempt.conductor!.calls.every((call) => call.fullTask === undefined),
    ).toBe(true);
  });

  it("can send the pack to fix rounds but not the verifier", async () => {
    const { calls } = await packedRun({
      packRoles: ["plan", "implement", "fix"],
    });
    expect(
      calls.map((call) => [kindOf(call.prompt), call.prompt.includes(FULL)]),
    ).toEqual([
      ["plan", true],
      ["implement", true],
      ["verify", false],
      ["fix", true],
      ["verify", false],
    ]);
  });

  it("leaves the baseline arm and a noop pack exactly as they were", async () => {
    const normalize = (prompt: string) =>
      prompt.replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, "<uuid>");
    const prompts = async (
      extra: Partial<RunConfig>,
      arm: "baseline" | "agenthead",
    ) => {
      const { adapter, calls } = fake({ blockOnce: true });
      const [attempt] = await runTasks(
        tasks,
        new RoutedAgentAdapter("team", [adapter]),
        config("team", { configurations: [arm], ...extra }),
      );
      return {
        attempt: attempt!,
        prompts: calls.map((call) => normalize(call.prompt)),
      };
    };
    const everyCall = ["plan", "implement", "fix", "verify"] as const;
    const baseline = await prompts({}, "baseline");
    const baselineAll = await prompts(
      { packRoles: [...everyCall] },
      "baseline",
    );
    expect(baseline.prompts).toEqual(baselineAll.prompts);
    expect(baseline.prompts.join("\n")).not.toContain("AgentHead selected");
    expect(baseline.prompts.join("\n")).not.toContain("Changes so far");
    expect(baseline.attempt.conductor!.packRoles).toBeUndefined();
    expect(
      baseline.attempt.conductor!.calls.every((c) => c.fullTask === undefined),
    ).toBe(true);
    // The adaptive pack for one six-byte file is a noop: AgentHead sends what baseline does.
    const noop = await prompts({}, "agenthead");
    expect(noop.prompts).toEqual(baseline.prompts);
  });

  it("validates pack roles and the verifier sandbox setting", () => {
    const check = (extra: object) =>
      validateRoutedConfig({ ...config("team"), ...extra } as never);
    expect(() => check({ packRoles: ["plan"] })).not.toThrow();
    expect(() => check({ verifierSandbox: "off" })).not.toThrow();
    expect(() => check({ packRoles: [] })).toThrow("packRoles");
    expect(() => check({ packRoles: ["review"] })).toThrow("packRoles");
    expect(() => check({ verifierSandbox: "maybe" })).toThrow(
      "verifierSandbox",
    );
    // Codex-only routing has no Claude sandbox to turn off.
    expect(() => check({ implementerBash: true })).toThrow("needs bashAllow");
    expect(() =>
      check({ implementerBash: true, bashAllow: ["/x/run-in-image *"] }),
    ).not.toThrow();
    const claude = {
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      effort: "high",
    };
    const claudeTeam = {
      routing: {
        plan: claude,
        implement: claude,
        verify: { ...claude, model: "claude-opus-5-5" },
      },
      pricing: {
        "claude-sonnet-5-5": { input: 1, output: 2, cached: 0 },
        "claude-opus-5-5": { input: 1, output: 2, cached: 0 },
      },
    };
    expect(() =>
      check({
        ...claudeTeam,
        implementerBash: true,
        bashAllow: ["/x/run-in-image *"],
      }),
    ).toThrow("needs --verifier-sandbox off");
    expect(() =>
      check({ ...claudeTeam, implementerBash: true, verifierSandbox: "off" }),
    ).toThrow("needs bashAllow");
    expect(() =>
      check({
        ...claudeTeam,
        implementerBash: true,
        verifierSandbox: "off",
        bashAllow: ["/x/run-in-image *"],
      }),
    ).not.toThrow();
    expect(() => check({ bashAllow: [""] })).toThrow("bashAllow");
  });
});

describe("a verifier that cannot run commands", () => {
  const blind =
    "I couldn't run any checks because every shell command fails before it starts: apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted): Permission denied.\nVERDICT: BLOCK";
  function blindVerifier(messages: (n: number) => string) {
    const { adapter, calls } = fake({ alwaysBlock: true });
    const run = adapter.run.bind(adapter);
    let verifies = 0;
    adapter.run = async (options) => {
      const result = await run(options);
      return options.role === "verify"
        ? { ...result, finalMessage: messages(verifies++) }
        : result;
    };
    return { adapter, calls };
  }

  it("stops the run after three such verify calls and records infra, not a BLOCK or a task failure", async () => {
    const { adapter, calls } = blindVerifier(() => blind);
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { contextBudget: 4000 }),
    );
    // Both arms were planned; the first attempt ends the run.
    expect(attempts).toHaveLength(1);
    const [attempt] = attempts;
    expect(attempt).toMatchObject({ passed: false, reason: "infra" });
    expect(attempt!.error).toContain("Infrastructure failure, not a BLOCK");
    expect(attempt!.conductor!.infra).toMatchObject({
      kind: "verifier_cannot_run_commands",
      calls: 3,
    });
    const verifies = attempt!.conductor!.calls.filter(
      (c) => c.role === "verify",
    );
    expect(verifies).toHaveLength(3);
    expect(
      verifies.every((c) => c.infra === "verifier_cannot_run_commands"),
    ).toBe(true);
    // plan, 3 implement and 3 verify calls: the second arm never started.
    expect(calls).toHaveLength(7);
    // Usage of every call, the last verifier included, is kept.
    expect(attempt!.conductor!.calls.every((c) => !c.estimated)).toBe(true);
  });

  it("stops at once for the next call, without spending it", async () => {
    // maxRounds 2 allows a fourth call; the third blind verify call must end the run first.
    const { adapter, calls } = blindVerifier(() => blind);
    await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { maxRounds: 2, configurations: ["baseline"] }),
    );
    expect(calls.filter((c) => c.role === "verify")).toHaveLength(3);
  });

  it("does not trigger once a verifier has run a command, even if a later one cannot", async () => {
    // The first verify call reports a real failing check; later ones say they could not run.
    const { adapter } = blindVerifier((n) =>
      n === 0
        ? 'The fix is wrong.\nCHECK: {"command":"pytest","exitCode":1,"output":"1 failed"}\nVERDICT: BLOCK'
        : blind,
    );
    const attempts = await runTasks(
      tasks,
      new RoutedAgentAdapter("team", [adapter]),
      config("team", { configurations: ["baseline"] }),
    );
    expect(attempts[0]!.reason).toBeUndefined();
    expect(attempts[0]!.conductor!.infra).toBeUndefined();
    expect(attempts[0]!.conductor!.status).toBe("block");
  });

  it("counts across attempts, so a run that ends attempts early still stops", async () => {
    const adapter = new RoutedAgentAdapter("team", [
      blindVerifier(() => blind).adapter,
    ]);
    const attempts = await runTasks(
      tasks,
      adapter,
      config("team", {
        maxRounds: 0,
        repeats: 3,
        configurations: ["baseline"],
      }),
    );
    // One verify call per attempt: the third ends the run.
    expect(attempts.map((a) => a.reason)).toEqual([
      undefined,
      undefined,
      "infra",
    ]);
  });
});

it("re-packs only the AgentHead arm after planning, including an initial noop", async () => {
  const { adapter, calls } = fake();
  const attempts = await runTasks(
    tasks,
    new RoutedAgentAdapter("team", [adapter]),
    config("team", { maxRounds: 0, repackAfterPlan: true }),
  );
  const baseline = attempts.find(
    (attempt) => attempt.configuration === "baseline",
  )!;
  const agenthead = attempts.find(
    (attempt) => attempt.configuration === "agenthead",
  )!;
  expect(baseline.conductor!.repacks).toBeUndefined();
  expect(agenthead.conductor!.repacks).toHaveLength(1);
  expect(agenthead.conductor!.repacks![0]!.budget).toBe(agenthead.pack!.budget);
  expect(agenthead.conductor!.repacks![0]!.added).toContain("value.txt");
  expect(agenthead.conductor!.calls.map((call) => call.role)).toEqual([
    "plan",
    "implement",
    "verify",
  ]);
  const implement = calls.find(
    (call) =>
      call.role === "implement" && call.prompt.includes("AgentHead selected"),
  );
  expect(implement?.prompt).toContain("broken");
  const review = calls.find(
    (call) =>
      call.role === "verify" && call.prompt.includes("AgentHead selected"),
  );
  expect(review?.prompt).toContain("Full files and views");
  expect(review?.prompt).not.toContain('mode="full"');
  expect(attempts.every((attempt) => attempt.passed)).toBe(true);
});

it("records paired file/function recall and prints it without a paid agent run", async () => {
  const { adapter, calls } = fake();
  const labeled = tasks.map((task) => ({
    ...task,
    recallGold: {
      files: ["value.txt"],
      functions: [{ file: "value.txt", name: "value" }],
    },
  }));
  const cfg = config("team", { maxRounds: 0, repackAfterPlan: true });
  const attempts = await runTasks(
    labeled,
    new RoutedAgentAdapter("team", [adapter]),
    cfg,
  );
  const packed = attempts.find(
    (attempt) => attempt.configuration === "agenthead",
  )!;
  expect(packed.planRecall).toMatchObject({
    oneShot: { files: 0, functions: 0 },
    twoStage: { files: 1, functions: 1 },
  });
  expect(packed.planRecall!.oneShot.budget).toBe(
    packed.planRecall!.twoStage.budget,
  );
  expect(calls).toHaveLength(6);
  expect(calls.every((call) => !call.prompt.includes("recallGold"))).toBe(true);
  const report = buildReport(cfg, attempts);
  expect(serializeReport(report)).toContain('"planRecall"');
  const text = renderMarkdown(report);
  expect(text.split("\n")[0]).not.toContain("Plan retrieval recall");
  expect(text).toContain("one-shot  0%  0%  0%");
  expect(text).toContain("two-stage  100%  100%  100%");
});

it("measures file recall from private solution paths when explicit labels are absent", async () => {
  const solution = join(tasks[0]!.directory!, "solution");
  await mkdir(solution);
  await writeFile(join(solution, "value.txt"), "fixed");
  const { adapter } = fake();
  const attempts = await runTasks(
    tasks,
    new RoutedAgentAdapter("team", [adapter]),
    config("team", {
      maxRounds: 0,
      repackAfterPlan: true,
      configurations: ["agenthead"],
    }),
  );
  expect(attempts[0]!.planRecall).toMatchObject({
    oneShot: { files: 0 },
    twoStage: { files: 1 },
  });
});

it.each(["adaptive", 1000] as const)(
  "keeps bench classification, route input and effort identical with plan repacking on or off (budget %s)",
  async (contextBudget) => {
    const inventory = JSON.parse(
      await readFile(
        join(
          root,
          "packages/bench/tasks/coding/inventory-reservations/task.json",
        ),
        "utf8",
      ),
    ) as { prompt: string };
    const inputTask = { ...tasks[0]!, prompt: inventory.prompt };
    const routing = vi.spyOn(routingConfig, "benchRoute");
    const observed = [];
    for (const repackAfterPlan of [false, true]) {
      const { adapter, calls } = fake();
      const attempts = await runTasks(
        [inputTask],
        new RoutedAgentAdapter("team", [adapter]),
        config("team", {
          maxRounds: 0,
          configurations: ["agenthead"],
          repackAfterPlan,
          contextBudget,
          packSize: "fixed",
        }),
      );
      expect(attempts[0]!.passed).toBe(true);
      const input = routing.mock.calls.at(-1)![0];
      expect(input.taskClass).toBe(classifyTask(input.task).class);
      expect(input.task).not.toBe(inventory.prompt);
      if (typeof contextBudget === "number")
        expect(input.task).toContain("AgentHead selected");
      observed.push({
        input: {
          ...input,
          task: input.task.replace(
            /[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}/g,
            "<nonce>",
          ),
        },
        route: routing.mock.results.at(-1)!.value,
        calls: calls.map(({ model, effort }) => ({ model, effort })),
      });
    }
    expect(routing).toHaveBeenCalledTimes(2);
    expect(observed[1]).toEqual(observed[0]);
  },
);

it("records repack fallback without reporting abandoned context or recall", async () => {
  const original = core.repackAfterPlan;
  const repack = vi
    .spyOn(core, "repackAfterPlan")
    .mockImplementationOnce(original)
    .mockImplementationOnce(() => {
      throw new Error("graph retrieval unavailable");
    });
  const { adapter, calls } = fake();
  const attempts = await runTasks(
    tasks,
    new RoutedAgentAdapter("team", [adapter]),
    config("team", {
      maxRounds: 0,
      configurations: ["agenthead"],
      repackAfterPlan: true,
      repackIterations: 3,
      contextBudget: 1000,
      packSize: "fixed",
    }),
  );
  expect(repack).toHaveBeenCalledTimes(2);
  const attempt = attempts[0]!;
  expect(attempt.passed).toBe(true);
  expect(attempt.conductor!.repackFallback).toEqual({
    iteration: 2,
    reason: "graph retrieval unavailable",
  });
  expect(attempt.conductor!.implementationPack).toBeUndefined();
  expect(attempt.planRecall).toBeUndefined();
  expect(calls).toHaveLength(3);
  expect(calls[1]!.prompt).toContain("AgentHead selected");
  expect(calls[1]!.prompt).toContain("broken");
});
