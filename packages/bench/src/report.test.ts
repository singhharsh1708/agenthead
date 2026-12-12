import { describe, expect, it } from "vitest";
import { buildReport, renderMarkdown, serializeReport } from "./report.js";
import type { Attempt, Configuration, RunConfig } from "./runner.js";
import type { RoutedTelemetry } from "./routed.js";

const config: RunConfig = {
  agent: "fake",
  model: "fake",
  budget: 25,
  permissions: "workspace-write",
  repeats: 2,
  rates: { input: 1, output: 1, cached: 1 },
  checkTimeoutMs: 60_000,
  contextBudget: 4000,
  coldCache: true,
  stopOnPass: false,
  editTool: false,
  prefixCache: false,
  runCommand: false,
};

function attempt(
  group: string,
  taskId: string,
  repeat: number,
  cost: number,
  passed: boolean,
  configuration: Configuration = "baseline",
): Attempt {
  return {
    group,
    taskId,
    repeat,
    cost,
    passed,
    configuration,
    recoveries: configuration === "agenthead" ? repeat : 0,
    // AgentHead sends no pack in each first repeat.
    noop: configuration === "agenthead" && repeat === 1,
    wallTimeMs: 18,
    inputTokens: cost * 1_000_000,
    cachedTokens: repeat,
    cacheWriteTokens: repeat * 2,
    outputTokens: repeat * 10,
    unreportedCost: 0,
    turns: 0,
    requests: [],
  };
}

describe("benchmark report", () => {
  const attempts = [
    attempt("text", "a", 1, 2, true),
    attempt("text", "a", 2, 8, false),
    attempt("text", "b", 1, 7, true),
    attempt("text", "b", 2, 9, true),
    attempt("json", "c", 1, 10, false),
    attempt("json", "c", 2, 12, false),
    attempt("text", "a", 1, 0.5, true, "agenthead"),
    attempt("text", "a", 2, 1.5, false, "agenthead"),
    attempt("text", "b", 1, 1, false, "agenthead"),
    attempt("text", "b", 2, 2, false, "agenthead"),
    attempt("json", "c", 1, 2, false, "agenthead"),
    attempt("json", "c", 2, 3, false, "agenthead"),
  ];
  const report = buildReport(config, attempts);

  it("serializes the resolved defaults for library configurations", () => {
    const defaults = buildReport(
      {
        ...config,
        coldCache: undefined,
        stopOnPass: undefined,
        editTool: undefined,
        prefixCache: undefined,
      },
      [],
    );
    expect(JSON.parse(serializeReport(defaults)).config).toMatchObject({
      coldCache: true,
      stopOnPass: false,
      editTool: false,
      prefixCache: false,
    });
  });

  it("retains settings, both configurations at every level, and per-attempt telemetry", () => {
    const json = JSON.parse(serializeReport(report));
    expect(Object.keys(json)).toEqual([
      "config",
      "summary",
      "groups",
      "tasks",
      "attempts",
    ]);
    expect(json.config).toEqual(config);
    expect(json.attempts).toEqual(attempts);
    expect(Object.keys(json.summary)).toEqual(["baseline", "agenthead"]);
    expect(json.groups.map((g: { group: string }) => g.group)).toEqual([
      "text",
      "json",
    ]);
    expect(json.tasks.map((t: { taskId: string }) => t.taskId)).toEqual([
      "a",
      "b",
      "c",
    ]);
    for (const entry of [...json.groups, ...json.tasks]) {
      expect(entry).toHaveProperty("baseline.inputTokens");
      expect(entry).toHaveProperty("agenthead.outputTokens");
      expect(entry).toHaveProperty("agenthead.recoveries");
    }
  });

  it("counts repeats, tokens, recoveries and failed spend independently per configuration", () => {
    expect(report.summary).toEqual({
      baseline: {
        attempts: 6,
        successes: 3,
        successRate: 0.5,
        totalCost: 48,
        costPerSuccess: 16,
        inputTokens: 48_000_000,
        outputTokens: 90,
        cachedTokens: 9,
        cacheWriteTokens: 18,
        unreportedCost: 0,
        recoveries: 0,
        noopAttempts: 0,
        wallTimeMs: 108,
        tasks: 3,
        tasksSolved: 2,
      },
      agenthead: {
        attempts: 6,
        successes: 1,
        successRate: 1 / 6,
        totalCost: 10,
        costPerSuccess: 10,
        inputTokens: 10_000_000,
        outputTokens: 90,
        cachedTokens: 9,
        cacheWriteTokens: 18,
        unreportedCost: 0,
        recoveries: 9,
        noopAttempts: 3,
        wallTimeMs: 108,
        tasks: 3,
        tasksSolved: 1,
      },
    });
    expect(report.groups[0]).toEqual({
      group: "text",
      baseline: {
        attempts: 4,
        successes: 3,
        successRate: 0.75,
        totalCost: 26,
        costPerSuccess: 26 / 3,
        inputTokens: 26_000_000,
        outputTokens: 60,
        cachedTokens: 6,
        cacheWriteTokens: 12,
        unreportedCost: 0,
        recoveries: 0,
        noopAttempts: 0,
        wallTimeMs: 72,
      },
      agenthead: {
        attempts: 4,
        successes: 1,
        successRate: 0.25,
        totalCost: 5,
        costPerSuccess: 5,
        inputTokens: 5_000_000,
        outputTokens: 60,
        cachedTokens: 6,
        cacheWriteTokens: 12,
        unreportedCost: 0,
        recoveries: 6,
        noopAttempts: 2,
        wallTimeMs: 72,
      },
    });
    expect(report.tasks[0]).toEqual({
      group: "text",
      taskId: "a",
      baseline: {
        attempts: 2,
        successes: 1,
        successRate: 0.5,
        totalCost: 10,
        costPerSuccess: 10,
        inputTokens: 10_000_000,
        outputTokens: 30,
        cachedTokens: 3,
        cacheWriteTokens: 6,
        unreportedCost: 0,
        recoveries: 0,
        noopAttempts: 0,
        wallTimeMs: 36,
        passedAny: true,
        passedAll: false,
      },
      agenthead: {
        attempts: 2,
        successes: 1,
        successRate: 0.5,
        totalCost: 2,
        costPerSuccess: 2,
        inputTokens: 2_000_000,
        outputTokens: 30,
        cachedTokens: 3,
        cacheWriteTokens: 6,
        unreportedCost: 0,
        recoveries: 3,
        noopAttempts: 1,
        wallTimeMs: 36,
        passedAny: true,
        passedAll: false,
      },
    });
    expect(report.tasks[1]?.baseline.passedAll).toBe(true);
    expect(report.tasks[1]?.agenthead.passedAny).toBe(false);
  });

  it("reports n/a for zero successes, including absent configurations and empty runs", () => {
    for (const configuration of ["baseline", "agenthead"] as const) {
      expect(report.groups[1]?.[configuration].costPerSuccess).toBe("n/a");
      expect(report.tasks[2]?.[configuration]).toMatchObject({
        costPerSuccess: "n/a",
        passedAny: false,
        passedAll: false,
      });
      expect(buildReport(config, []).summary[configuration]).toEqual({
        attempts: 0,
        successes: 0,
        successRate: 0,
        totalCost: 0,
        costPerSuccess: "n/a",
        inputTokens: 0,
        outputTokens: 0,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        unreportedCost: 0,
        recoveries: 0,
        noopAttempts: 0,
        wallTimeMs: 0,
        tasks: 0,
        tasksSolved: 0,
      });
    }
    const partial = buildReport(config, attempts.slice(0, 1));
    expect(partial.summary.baseline.successRate).toBe(1);
    expect(partial.summary.agenthead.costPerSuccess).toBe("n/a");
    expect(partial.tasks[0]?.agenthead.passedAll).toBe(false);
    expect(renderMarkdown(buildReport(config, []))).toContain("n/a");
  });

  it("renders baseline and agenthead in adjacent column blocks with the same metrics", () => {
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("baseline Cost per success (USD)");
    expect(markdown).toContain(
      "agenthead Input tokens | agenthead Output tokens | agenthead Recoveries | agenthead Noop attempts | agenthead Wall time (s)",
    );
    expect(markdown).toContain(
      "| Overall |  |  | 6 | 3 | 50% | 48 | 16 | 48000000 | 90 | 0 | 0 | 0.1 | n/a | n/a |  |  | 6 | 1 | 16.67% | 10 | 10 | 10000000 | 90 | 9 | 3 | 0.1 | n/a | n/a |  |  |",
    );
    expect(markdown).toContain(
      "AgentHead sent no pack (noop) in 3 of 6 attempts; those attempts got baseline's input.",
    );
    expect(markdown).toContain(
      "| Group | text |  | 4 | 3 | 75% | 26 | 8.6666667 |",
    );
    expect(markdown).toContain("| Task | json | c | 2 | 0 | 0% | 22 | n/a |");
    expect(markdown).toContain("baseline 2 of 3; agenthead 1 of 3.");
    const escaped = buildReport(config, [attempt("a|b", "c\nd", 1, 0, false)]);
    expect(renderMarkdown(escaped)).toContain("| Task | a\\|b | c d |");
  });

  it("lists each adapter error after the summary, and nothing when there are none", () => {
    expect(renderMarkdown(report)).not.toContain("Adapter errors");
    const failed = buildReport(config, [
      attempt("text", "a", 1, 0, true),
      {
        ...attempt("text", "a", 2, 0, false, "agenthead"),
        reason: "agent_error",
        error: "provider said | no\nretry later",
      },
    ]);
    expect(renderMarkdown(failed)).toMatch(
      /Tasks solved at least once: .*\n\nAdapter errors:\n\n\| Group \| Task \| Configuration \| Repeat \| Error \|\n\| --- \| --- \| --- \| ---: \| --- \|\n\| text \| a \| agenthead \| 2 \| provider said \\\| no retry later \|\n$/,
    );
  });
});

describe("report JSON", () => {
  it("counts passing attempts with a final BLOCK or unverified once, excluding failed checks and resolved BLOCKs", () => {
    const routedAttempt = (
      passed: boolean,
      status: RoutedTelemetry["status"],
      configuration: Configuration = "baseline",
    ): Attempt => ({
      ...attempt("g", "t", 1, 1, passed, configuration),
      conductor: {
        status,
        reason: "test",
        rounds: 3,
        fixRounds: 2,
        tokensByRole: { plan: 0, implement: 0, verify: 0 },
        estimatedUsage: false,
        verification: "independent",
        calls: [],
      },
    });
    const entries = [
      routedAttempt(true, "block"),
      routedAttempt(true, "unverified"),
      routedAttempt(false, "unverified"),
      routedAttempt(false, "block"),
      routedAttempt(true, "ship"),
      routedAttempt(false, "failed"),
      routedAttempt(false, "budget"),
      routedAttempt(true, "block", "agenthead"),
      routedAttempt(true, "block", "agenthead"),
    ];
    const report = buildReport({ ...config, agent: "team" }, entries);
    for (const scope of [report.summary, ...report.groups, ...report.tasks]) {
      expect(scope.baseline.checksPassedWhileBlocked).toBe(2);
      expect(scope.agenthead.checksPassedWhileBlocked).toBe(2);
    }
    const json = JSON.parse(serializeReport(report)) as typeof report;
    expect(json.summary.agenthead.checksPassedWhileBlocked).toBe(2);
    const lines = renderMarkdown(json).split("\n");
    const headings = lines[0]!.split("|").map((cell) => cell.trim());
    const values = lines[2]!.split("|").map((cell) => cell.trim());
    const baselineColumn = headings.indexOf(
      "baseline Checks passed while BLOCK",
    );
    const agentheadColumn = headings.indexOf(
      "agenthead Checks passed while BLOCK",
    );
    expect(values[baselineColumn]).toBe("2");
    expect(values[agentheadColumn]).toBe("2");
    // Older JSON has neither the optional aggregate nor verifier finalMessage.
    for (const scope of [json.summary, ...json.groups, ...json.tasks])
      for (const side of ["baseline", "agenthead"] as const)
        delete scope[side].checksPassedWhileBlocked;
    const oldValues = renderMarkdown(json)
      .split("\n")[2]!
      .split("|")
      .map((cell) => cell.trim());
    expect(oldValues[baselineColumn]).toBe("n/a");
    expect(oldValues[agentheadColumn]).toBe("n/a");
    expect(
      buildReport(config, [attempt("g", "t", 1, 1, true)]).summary.baseline,
    ).not.toHaveProperty("checksPassedWhileBlocked");
  });

  it("reports verified successes and cost per verified success", () => {
    const routedAttempt = (
      cost: number,
      passed: boolean,
      status: RoutedTelemetry["status"],
      repro?: "verified" | "repro_failed_after",
    ): Attempt => ({
      ...attempt("g", "t", 1, cost, passed),
      conductor: {
        status,
        reason: "test",
        rounds: 1,
        fixRounds: 0,
        tokensByRole: { plan: 0, implement: 0, verify: 0 },
        estimatedUsage: false,
        verification: "independent",
        ...(repro
          ? {
              repro: {
                outcome: repro,
                baseHead: "head",
                baseDigest: "digest",
                regenerations: 0,
              },
            }
          : {}),
        calls: [],
      },
    });
    const report = buildReport({ ...config, agent: "team" }, [
      routedAttempt(1, true, "ship", "verified"),
      // Hidden check passed, but the repro never passed after the change.
      routedAttempt(2, true, "ship", "repro_failed_after"),
      // Reviewer said SHIP, hidden check failed: a false done.
      routedAttempt(3, false, "ship", "verified"),
      routedAttempt(4, true, "block"),
    ]);
    const baseline = report.summary.baseline;
    expect(baseline.successes).toBe(3);
    expect(baseline.verifiedSuccesses).toBe(1);
    expect(baseline.costPerVerifiedSuccess).toBe(10);
    expect(baseline.costPerSuccess).toBeCloseTo(10 / 3);
    const json = JSON.parse(serializeReport(report)) as typeof report;
    expect(json.summary.baseline.costPerVerifiedSuccess).toBe(10);
    const text = renderMarkdown(json);
    expect(text).toContain("baseline Verified successes");
    expect(text).toContain(
      "baseline Estimated cost per verified success (USD)",
    );
    // No verified success: n/a. Unrouted runs have neither field.
    const none = buildReport({ ...config, agent: "team" }, [
      routedAttempt(1, true, "block"),
    ]);
    expect(none.summary.baseline.costPerVerifiedSuccess).toBe("n/a");
    expect(
      buildReport(config, [attempt("g", "t", 1, 1, true)]).summary.baseline,
    ).not.toHaveProperty("verifiedSuccesses");
  });

  it("rounds all configurations' cost fields to 12 significant digits and preserves counts", () => {
    const noisy = [
      attempt("g", "t", 1, 0.1 + 0.2, true),
      attempt("g", "t", 2, 1 / 3, false),
      attempt("g", "t", 1, 0.1 + 0.2, true, "agenthead"),
      attempt("g", "t", 2, 1 / 3, false, "agenthead"),
    ];
    const report = buildReport(config, noisy);
    const json = JSON.parse(serializeReport(report)) as typeof report;
    expect(json.attempts.map((a) => a.cost)).toEqual([
      0.3, 0.333333333333, 0.3, 0.333333333333,
    ]);
    for (const configuration of ["baseline", "agenthead"] as const) {
      expect(json.summary[configuration].totalCost).toBe(0.633333333333);
      expect(json.summary[configuration].costPerSuccess).toBe(0.633333333333);
      expect(json.groups[0]?.[configuration].totalCost).toBe(0.633333333333);
      expect(json.tasks[0]?.[configuration].costPerSuccess).toBe(
        0.633333333333,
      );
    }
    expect(json.attempts[0]?.inputTokens).toBe(noisy[0]?.inputTokens);
    expect(json.config).toEqual(config);
  });

  it("keeps n/a and small costs intact", () => {
    const report = buildReport(config, [attempt("g", "t", 1, 0.000052, false)]);
    const json = JSON.parse(serializeReport(report)) as typeof report;
    expect(json.summary.baseline.costPerSuccess).toBe("n/a");
    expect(json.summary.baseline.totalCost).toBe(0.000052);
  });
});

it("labels bounded costs in ordinary benchmark tables", () => {
  const a = {
    ...attempt("text", "bounded", 1, 2, true),
    costLowerBound: true as const,
    costEstimated: true as const,
  };
  const report = buildReport(config, [a]);
  expect(report.summary.baseline).toMatchObject({
    costLowerBound: true,
    usageLowerBound: true,
  });
  expect(renderMarkdown(report)).toContain("2 (lower bound) | 2 (lower bound)");
  expect(renderMarkdown(report)).toContain("2000000 (lower-bound usage)");
});

it("reports observed MCP call rates, pages, returned tokens and success separately from handoffs", () => {
  const calls = [
    {
      run_id: "one",
      tool: "pack" as const,
      page: "first",
      tokens_returned: 100,
      latency_ms: 1,
      error: false,
    },
    {
      run_id: "one",
      tool: "recover" as const,
      page: "first",
      tokens_returned: 200,
      latency_ms: 1,
      error: false,
    },
    {
      run_id: "one",
      tool: "recover" as const,
      page: "next",
      tokens_returned: 400,
      latency_ms: 1,
      error: false,
    },
  ];
  const report = buildReport(config, [
    { ...attempt("text", "a", 1, 1, true, "agenthead"), toolCalls: calls },
    { ...attempt("text", "a", 2, 1, false, "agenthead"), toolCalls: [] },
  ]);
  expect(report.summary.agenthead.toolUsage?.recover).toEqual({
    observedRuns: 2,
    runsCalling: 1,
    callRate: 0.5,
    calls: 2,
    callsPerRun: 1,
    tokensPerCall: 300,
    successesWhenCalled: 1,
  });
  expect(report.summary.agenthead.toolUsage?.pack.calls).toBe(1);
  const markdown = renderMarkdown(report);
  expect(markdown).toContain("1/2 runs (50%)");
  expect(markdown).toContain("parent-handoff");
  expect(markdown).toContain("Bash/Read output savings are unmeasured");
});
