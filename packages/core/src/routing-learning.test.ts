import { describe, expect, it } from "vitest";
import {
  benchObservations,
  learnRouting,
  type RoutingObservation,
} from "./routing-learning.js";
import { routeTask } from "./routing.js";

function samples(
  agent: string,
  successes: number,
  count: number,
  cost: number,
  role: RoutingObservation["role"] = "implement",
): RoutingObservation[] {
  return Array.from({ length: count }, (_, i) => ({
    agent,
    model: `${agent}-model`,
    effort: "high",
    taskClass: "feature",
    role,
    success: i < successes,
    cost,
    source: "report.json",
  }));
}
describe("routing learning", () => {
  it("counts failures and their cost, applies minimum samples and an absolute tolerance, then orders by cost/success", () => {
    const data = learnRouting(
      [
        ...samples("best", 10, 10, 2),
        ...samples("cheap", 9, 10, 0.1),
        ...samples("bad", 8, 10, 0.01),
        ...samples("sparse", 1, 1, 0),
        ...samples("never", 0, 10, 0.3),
      ],
      { tolerance: 0.1, minSamples: 3 },
    );
    expect(
      data.config.classes?.feature?.implement?.map((row) => row.agent),
    ).toEqual(["cheap", "best"]);
    expect(data.rows.find((row) => row.agent === "cheap")).toMatchObject({
      attempts: 10,
      successes: 9,
      successRate: 0.9,
      costPerSuccess: expect.closeTo(1 / 9),
      selected: true,
    });
    expect(data.rows.find((row) => row.agent === "never")).toMatchObject({
      costPerSuccess: null,
      selected: false,
      totalCost: expect.closeTo(3),
    });
  });
  it("preserves unrelated config and delegates all author/verifier independence to the existing router", () => {
    const base = {
      roleTimeoutsMs: { verify: 12345 },
      classes: {
        bug_fix: {
          plan: [{ agent: "codex", model: "other", effort: "high" as const }],
        },
      },
    };
    const original = structuredClone(base);
    const data = learnRouting(
      [
        ...samples("claude", 3, 3, 1),
        ...samples("claude", 3, 3, 1, "verify"),
        ...samples("devin", 3, 3, 0, "verify"),
      ],
      { config: base },
    );
    expect(base).toEqual(original);
    expect(data.config.classes?.bug_fix).toEqual(base.classes.bug_fix);
    expect(data.config.roleTimeoutsMs).toEqual(base.roleTimeoutsMs);
    expect(data.config.classes?.feature?.verify).toEqual([
      { agent: "claude-code", model: "claude-model", effort: "high" },
    ]);
    const route = routeTask(
      {
        task: "Add feature",
        taskClass: "feature",
        agents: [{ agent: "claude-code" }, { agent: "codex" }],
      },
      data.config,
    );
    const authors = [route[1]!, ...route[1]!.fallbacks];
    const verifiers = [route[2]!, ...route[2]!.fallbacks];
    expect(
      authors.every((a) =>
        verifiers.every((v) => a.agent !== v.agent || a.model !== v.model),
      ),
    ).toBe(true);
  });
  it("reads ordinary, routed, and nested comparison bench reports without counting routed totals twice", () => {
    const plain = {
      config: { agent: "codex", model: "m", effort: "low" },
      attempts: [
        { taskId: "fix-output", taskClass: "bug_fix", passed: true, cost: 0.5 },
      ],
    };
    expect(benchObservations(plain, "plain").observations[0]).toMatchObject({
      taskClass: "bug_fix",
      role: "implement",
      effort: "low",
      cost: 0.5,
      success: true,
    });
    const routed = {
      config: {
        routing: { plan: { agent: "codex", model: "m", effort: "high" } },
      },
      attempts: [
        {
          taskId: "feature",
          passed: true,
          cost: 999,
          conductor: {
            calls: [
              {
                role: "plan",
                agent: "codex",
                model: "m",
                cost: 1,
                exitCode: 0,
              },
              {
                role: "implement",
                agent: "claude",
                model: "m2",
                effort: "medium",
                cost: 2,
                exitCode: 0,
                round: 0,
              },
              {
                role: "implement",
                agent: "claude",
                model: "m2",
                effort: "medium",
                cost: 3,
                exitCode: 0,
                round: 1,
              },
              {
                role: "verify",
                agent: "codex",
                model: "m3",
                effort: "high",
                cost: 4,
                exitCode: 0,
                verdict: "BLOCK",
              },
              {
                role: "verify",
                agent: "codex",
                model: "m3",
                effort: "high",
                cost: 5,
                exitCode: 0,
                verdict: "SHIP",
              },
            ],
          },
        },
      ],
    };
    const result = benchObservations(
      { kind: "routed-team-vs-single", team: routed, single: plain },
      "comparison",
    );
    expect(result.observations).toHaveLength(6);
    expect(result.observations.map((o) => o.success)).toEqual([
      true,
      false,
      true,
      false,
      true,
      true,
    ]);
    expect(result.observations.reduce((sum, o) => sum + o.cost, 0)).toBe(15.5);
    expect(result.warnings).toHaveLength(1);
  });
  it("does not invent unknown effort, rejects malformed costs/classes, and keeps verification effort safe", () => {
    const report = {
      config: { agent: "codex", model: "m" },
      attempts: [{ taskId: "t", passed: false, cost: 2 }],
    };
    expect(benchObservations(report, "old")).toMatchObject({
      observations: [],
      warnings: expect.any(Array),
    });
    expect(() =>
      benchObservations(
        {
          ...report,
          config: { ...report.config, effort: "high" },
          attempts: [{ ...report.attempts[0], cost: -1 }],
        },
        "invalid",
      ),
    ).toThrow(/cost/);
    expect(() =>
      benchObservations(
        {
          ...report,
          attempts: [{ ...report.attempts[0], taskClass: "wrong" }],
        },
        "invalid",
      ),
    ).toThrow(/taskClass/);
    const data = learnRouting(
      samples("codex", 3, 3, 1, "verify").map((o) => ({ ...o, effort: "low" })),
    );
    expect(data.config.classes).toBeUndefined();
    expect(() => learnRouting([], { tolerance: NaN })).toThrow();
    expect(() => learnRouting([], { minSamples: 0 })).toThrow();
  });
});

it.each([true, false])(
  "scores verifier agreement with passed=%s and skips self-reviews",
  (passed) => {
    const call = {
      agent: "reviewer",
      model: "m",
      effort: "high",
      cost: 1,
      exitCode: 0,
    };
    const report = {
      config: {},
      attempts: [
        {
          taskId: "task",
          taskClass: "feature",
          passed,
          conductor: {
            calls: [
              { ...call, agent: "author", role: "implement", round: 0 },
              { ...call, role: "verify", verdict: "SHIP" },
              { ...call, role: "verify", verdict: "BLOCK" },
            ],
          },
        },
      ],
    };
    const observations = benchObservations(report, "report").observations;
    expect(observations.map((o) => o.success)).toEqual([
      passed,
      passed,
      !passed,
    ]);
    report.attempts[0]!.conductor.calls[0]!.agent = "REVIEWER";
    const self = benchObservations(report, "single").observations;
    expect(self.map((o) => o.role)).toEqual(["implement"]);
    expect(
      learnRouting(self, { minSamples: 1 }).config.classes?.feature?.verify,
    ).toBeUndefined();
  },
);
