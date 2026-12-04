import { describe, expect, it } from "vitest";
import { buildReport, renderMarkdown, serializeReport } from "./report.js";
import type { Attempt, RunConfig } from "./runner.js";

const config: RunConfig = {
  agent: "fake",
  model: "fake",
  budget: 25,
  permissions: "workspace-write",
  repeats: 2,
  rates: { input: 1, output: 1, cached: 1 },
  checkTimeoutMs: 60_000,
};

function attempt(
  group: string,
  taskId: string,
  repeat: number,
  cost: number,
  passed: boolean,
): Attempt {
  return {
    group,
    taskId,
    repeat,
    cost,
    passed,
    wallTimeMs: 18,
    inputTokens: cost * 1_000_000,
    cachedTokens: 0,
    outputTokens: 0,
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
  ];
  const report = buildReport(config, attempts);
  const noSuccesses = {
    attempts: 2,
    successes: 0,
    successRate: 0,
    totalCost: 22,
    costPerSuccess: "n/a",
  };

  it("retains run settings and detailed attempts in the JSON report", () => {
    const json = JSON.parse(JSON.stringify(report));
    expect(json.config).toEqual(config);
    expect(json.attempts).toEqual(attempts);
  });

  it("counts each repeat and spends from failed attempts in each summary", () => {
    expect(report.summary).toEqual({
      attempts: 6,
      successes: 3,
      successRate: 0.5,
      totalCost: 48,
      costPerSuccess: 16,
      tasks: 3,
      tasksSolved: 2,
    });
    expect(report.groups).toEqual([
      {
        group: "text",
        attempts: 4,
        successes: 3,
        successRate: 0.75,
        totalCost: 26,
        costPerSuccess: 26 / 3,
      },
      { group: "json", ...noSuccesses },
    ]);
    expect(report.tasks).toEqual([
      {
        group: "text",
        taskId: "a",
        attempts: 2,
        successes: 1,
        successRate: 0.5,
        totalCost: 10,
        costPerSuccess: 10,
        passedAny: true,
        passedAll: false,
      },
      {
        group: "text",
        taskId: "b",
        attempts: 2,
        successes: 2,
        successRate: 1,
        totalCost: 16,
        costPerSuccess: 8,
        passedAny: true,
        passedAll: true,
      },
      {
        group: "json",
        taskId: "c",
        ...noSuccesses,
        passedAny: false,
        passedAll: false,
      },
    ]);
  });

  it("reports n/a for zero successes across the entire run", () => {
    expect(buildReport(config, attempts.slice(-2)).summary).toEqual({
      ...noSuccesses,
      tasks: 1,
      tasksSolved: 0,
    });
    expect(buildReport(config, []).summary).toEqual({
      attempts: 0,
      successes: 0,
      successRate: 0,
      totalCost: 0,
      costPerSuccess: "n/a",
      tasks: 0,
      tasksSolved: 0,
    });
  });

  it("renders each level in Markdown with percentages and undefined ratios", () => {
    const markdown = renderMarkdown(report);
    expect(markdown).toContain(
      "Cost per success (USD) | Passed any | Passed all |",
    );
    expect(markdown).toContain(
      "| Overall |  |  | 6 | 3 | 50% | 48 | 16 |  |  |",
    );
    expect(markdown).toContain(
      "| Group | text |  | 4 | 3 | 75% | 26 | 8.6666667 |  |  |",
    );
    expect(markdown).toContain(
      "| Task | text | a | 2 | 1 | 50% | 10 | 10 | yes | no |",
    );
    expect(markdown).toContain(
      "| Task | text | b | 2 | 2 | 100% | 16 | 8 | yes | yes |",
    );
    expect(markdown).toContain(
      "| Task | json | c | 2 | 0 | 0% | 22 | n/a | no | no |",
    );
    expect(markdown).toContain(
      "Cost per success = total cost of all attempts / successful attempts.",
    );
    expect(markdown).toContain("Tasks solved at least once: 2 of 3.");
  });
});

describe("report JSON", () => {
  it("rounds cost fields to 12 significant digits and leaves the rest alone", () => {
    const noisy = [
      attempt("g", "t", 1, 0.1 + 0.2, true),
      attempt("g", "t", 2, 1 / 3, false),
    ];
    const report = buildReport(config, noisy);
    expect(report.summary.totalCost).not.toBe(0.633333333333);
    const json = JSON.parse(serializeReport(report)) as typeof report;
    expect(json.attempts.map((a) => a.cost)).toEqual([0.3, 0.333333333333]);
    expect(json.summary.totalCost).toBe(0.633333333333);
    expect(json.summary.costPerSuccess).toBe(0.633333333333);
    expect(json.groups[0]?.totalCost).toBe(0.633333333333);
    expect(json.tasks[0]?.costPerSuccess).toBe(0.633333333333);
    expect(json.attempts[0]?.inputTokens).toBe(noisy[0]?.inputTokens);
    expect(json.config).toEqual(config);
  });

  it("keeps n/a and small costs intact", () => {
    const report = buildReport(config, [attempt("g", "t", 1, 0.000052, false)]);
    const json = JSON.parse(serializeReport(report)) as typeof report;
    expect(json.summary.costPerSuccess).toBe("n/a");
    expect(json.summary.totalCost).toBe(0.000052);
  });
});
