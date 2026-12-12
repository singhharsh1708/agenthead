import { describe, expect, it } from "vitest";
import {
  buildSwebenchReport,
  pairedDifference,
  paretoFrontier,
  renderSwebenchMarkdown,
  summarizeSeries,
  type SwebenchRecord,
} from "./swebench-report.js";

function record(
  instanceId: string,
  arm: "baseline" | "agenthead",
  repeat: number,
  resolved: boolean,
  cost: number,
  extra: Partial<SwebenchRecord> = {},
): SwebenchRecord {
  return {
    instanceId,
    repo: instanceId.split("-")[0]!.replace("__", "/"),
    label: "team",
    arm,
    repeat,
    status: resolved ? "resolved" : "unresolved",
    resolved,
    verifiedSuccess: resolved,
    cost,
    inputTokens: 100,
    cachedTokens: 50,
    cacheWriteTokens: 10,
    cacheWriteTokensByTtl: { "5m": 10, "1h": 0, unknown: 0 },
    outputTokens: 20,
    wallTimeMs: 1000,
    ...extra,
  };
}

// Three instances, two repeats each.
const baseline = [
  record("a__a-1", "baseline", 1, true, 1.0),
  record("a__a-1", "baseline", 2, false, 0.5),
  record("a__a-2", "baseline", 1, false, 0.4),
  record("a__a-2", "baseline", 2, false, 0.6),
  record("b__b-1", "baseline", 1, true, 0.3),
  record("b__b-1", "baseline", 2, true, 0.2),
];
const agenthead = [
  record("a__a-1", "agenthead", 1, true, 0.4),
  record("a__a-1", "agenthead", 2, true, 0.4),
  record("a__a-2", "agenthead", 1, false, 0.3),
  record("a__a-2", "agenthead", 2, true, 0.3),
  record("b__b-1", "agenthead", 1, true, 0.2),
  record("b__b-1", "agenthead", 2, true, 0.2),
];

describe("summarizeSeries", () => {
  const s = summarizeSeries("team/baseline", baseline);

  it("counts tasks, attempts and successes", () => {
    expect([s.tasks, s.attempts, s.resolved]).toEqual([3, 6, 3]);
    expect(s.resolveRate).toBe(0.5);
  });

  it("charges failed attempts to the cost per resolved", () => {
    expect(s.totalCost).toBeCloseTo(3.0, 12);
    expect(s.costPerResolved).toBeCloseTo(1.0, 12);
    expect(s.meanCostPerAttempt).toBeCloseTo(0.5, 12);
  });

  it("sums tokens and time", () => {
    expect([
      s.inputTokens,
      s.cachedTokens,
      s.cacheWriteTokens,
      s.outputTokens,
    ]).toEqual([600, 300, 60, 120]);
    expect(s.wallTimeMs).toBe(6000);
  });

  it("has no cost per resolved when nothing resolved", () => {
    const none = summarizeSeries("x/baseline", [
      record("a__a-1", "baseline", 1, false, 1),
      record("a__a-2", "baseline", 1, false, 1),
    ]);
    expect(none.costPerResolved).toBeNull();
    expect(none.costPerResolvedCi).toBeNull();
    expect(none.resolveRate).toBe(0);
  });

  it("keeps the interval of a rate inside [0, 1] and around it", () => {
    const [low, high] = s.resolveRateCi!;
    expect(low).toBeGreaterThanOrEqual(0);
    expect(high).toBeLessThanOrEqual(1);
    expect(low).toBeLessThanOrEqual(0.5);
    expect(high).toBeGreaterThanOrEqual(0.5);
  });

  it("counts harness errors and contaminated attempts as unresolved and leaves only infrastructure failures out", () => {
    const s = summarizeSeries("x/baseline", [
      record("a__a-1", "baseline", 1, true, 1),
      record("a__a-2", "baseline", 1, false, 1, { status: "error" }),
      record("a__a-3", "baseline", 1, false, 1, { infraFailure: true }),
      record("a__a-4", "baseline", 1, true, 1, {
        contaminated: ["canary in the patch"],
      }),
      record("a__a-5", "baseline", 1, false, 1, { status: "empty_patch" }),
    ]);
    expect([s.errors, s.infraFailures, s.contaminated]).toEqual([1, 1, 1]);
    expect(s.attemptsRun).toBe(5);
    // In the rate: everything but the infrastructure failure. One success.
    expect(s.attempts).toBe(4);
    expect(s.resolved).toBe(1);
    expect(s.resolveRate).toBe(0.25);
    // Spend is real whatever the verdict.
    expect(s.totalCost).toBe(5);
    expect(s.meanCostPerAttempt).toBe(1);
    expect(s.costPerResolved).toBe(5);
  });

  it("does not let a contaminated success count as verified", () => {
    const s = summarizeSeries("x/baseline", [
      record("a__a-1", "baseline", 1, true, 1, { contaminated: ["leak"] }),
    ]);
    expect(s.attempts).toBe(1);
    expect(s.resolved).toBe(0);
    expect(s.verifiedSuccesses).toBe(0);
  });

  it("separates verified successes from resolved", () => {
    const v = summarizeSeries("x/baseline", [
      record("a__a-1", "baseline", 1, true, 2, { verifiedSuccess: false }),
      record("a__a-2", "baseline", 1, true, 2),
    ]);
    expect(v.resolved).toBe(2);
    expect(v.verifiedSuccesses).toBe(1);
    expect(v.costPerVerifiedSuccess).toBe(4);
  });

  it("is repeatable", () => {
    expect(summarizeSeries("team/baseline", baseline)).toEqual(s);
  });
});

describe("paretoFrontier", () => {
  it("drops points that cost more and resolve less", () => {
    expect(
      paretoFrontier([
        { cost: 1, rate: 0.5 },
        { cost: 2, rate: 0.4 },
        { cost: 3, rate: 0.9 },
        { cost: 0.5, rate: 0.1 },
      ]),
    ).toEqual([true, false, true, true]);
  });

  it("keeps identical points and a lone point", () => {
    expect(paretoFrontier([{ cost: 1, rate: 1 }])).toEqual([true]);
    expect(
      paretoFrontier([
        { cost: 1, rate: 1 },
        { cost: 1, rate: 1 },
      ]),
    ).toEqual([true, true]);
  });

  it("drops a point that ties on one axis and loses on the other", () => {
    expect(
      paretoFrontier([
        { cost: 1, rate: 0.5 },
        { cost: 1, rate: 0.6 },
      ]),
    ).toEqual([false, true]);
  });
});

describe("pairedDifference", () => {
  const records = [...baseline, ...agenthead];
  const d = pairedDifference("team/agenthead", "team/baseline", records);

  it("subtracts control from treatment per task set", () => {
    expect(d.tasks).toBe(3);
    // 5 of 6 against 3 of 6.
    expect(d.resolveRateDiffPp).toBeCloseTo((5 / 6 - 3 / 6) * 100, 10);
    // 1.8 / 5 against 3.0 / 3.
    expect(d.costPerResolvedChangePct).toBeCloseTo((1.8 / 5 / 1 - 1) * 100, 10);
  });

  it("gives intervals that contain the estimate here", () => {
    const [low, high] = d.resolveRateDiffCi!;
    expect(low).toBeLessThanOrEqual(d.resolveRateDiffPp);
    expect(high).toBeGreaterThanOrEqual(d.resolveRateDiffPp);
  });

  it("uses only instances both series ran", () => {
    const partial = pairedDifference("team/agenthead", "team/baseline", [
      ...baseline,
      ...agenthead.filter((r) => r.instanceId !== "b__b-1"),
    ]);
    expect(partial.tasks).toBe(2);
  });

  it("counts the instances whose two sides have different numbers of counted attempts", () => {
    const d = pairedDifference("team/agenthead", "team/baseline", [
      ...baseline,
      ...agenthead.filter(
        (r) => !(r.instanceId === "a__a-1" && r.repeat === 2),
      ),
    ]);
    expect(d.unequalAttemptTasks).toBe(1);
    // An infrastructure failure is left out, so that side has one fewer.
    const dropped = pairedDifference("team/agenthead", "team/baseline", [
      ...baseline,
      ...agenthead.map((r) =>
        r.instanceId === "b__b-1" && r.repeat === 2
          ? { ...r, infraFailure: true }
          : r,
      ),
    ]);
    expect(dropped.unequalAttemptTasks).toBe(1);
    expect(
      pairedDifference("team/agenthead", "team/baseline", [
        ...baseline,
        ...agenthead,
      ]).unequalAttemptTasks,
    ).toBe(0);
  });

  it("refuses series that share no instance", () => {
    expect(() =>
      pairedDifference("team/agenthead", "team/baseline", [
        record("a__a-1", "agenthead", 1, true, 1),
        record("a__a-2", "baseline", 1, true, 1),
      ]),
    ).toThrow("No instances in both");
  });
});

describe("buildSwebenchReport", () => {
  const report = buildSwebenchReport(
    [...baseline, ...agenthead],
    [{ seed: 1 }],
  );

  it("states the Bash tool policy at the top, once per distinct policy", () => {
    const policy = "implementer and verifier Bash: wrapper only.";
    const markdown = renderSwebenchMarkdown(
      buildSwebenchReport(
        [...baseline, ...agenthead],
        [
          { label: "team", toolPolicy: policy },
          { label: "team", toolPolicy: policy },
          { label: "plain" },
        ],
      ),
    );
    expect(markdown.split("\n").slice(0, 4).join("\n")).toContain(
      `**Tool policy** (team: ${policy})`,
    );
    expect(markdown.match(/\*\*Tool policy\*\*/g)).toHaveLength(1);
    expect(renderSwebenchMarkdown(report)).not.toContain("Tool policy");
  });

  it("has one series per run label and arm, with a paired row per label", () => {
    expect(report.series.map((s) => s.series)).toEqual([
      "team/agenthead",
      "team/baseline",
    ]);
    expect(report.paired).toHaveLength(1);
    expect(report.paired[0]!.treatment).toBe("team/agenthead");
  });

  it("marks the pack arm as the frontier here: cheaper and better", () => {
    expect(
      report.series.find((s) => s.series === "team/agenthead")!.pareto,
    ).toBe(true);
    expect(
      report.series.find((s) => s.series === "team/baseline")!.pareto,
    ).toBe(false);
  });

  it("records the bootstrap settings and every attempt", () => {
    expect(report.bootstrap).toMatchObject({ resamples: 20_000, seed: 1 });
    expect(report.records).toHaveLength(12);
    expect(report.tasks.map((t) => t.instanceId)).toEqual([
      "a__a-1",
      "a__a-2",
      "b__b-1",
    ]);
    expect(report.tasks[1]!.results["team/baseline"]).toMatchObject({
      attempts: 2,
      resolved: 0,
    });
  });

  it("renders every table", () => {
    const markdown = renderSwebenchMarkdown(report);
    expect(markdown).toContain("# SWE-bench Verified");
    expect(markdown).toContain("| team/baseline | 3 | 6 | 3 | 50.0% |");
    expect(markdown).toContain("Pack against no pack");
    expect(markdown).toContain("Pareto: cost against resolve rate");
    expect(markdown).toContain("| a__a-2 |");
    expect(markdown).toContain("20,000 resamples, seed 1");
    expect(markdown).toContain("official SWE-bench harness");
  });

  it("reports special cases, unequal pairs and a suspect series in the markdown", () => {
    const report = buildSwebenchReport([
      ...baseline,
      ...agenthead.map((r) =>
        r.instanceId === "a__a-2" && r.repeat === 2
          ? { ...r, contaminated: ["leak"] }
          : r.instanceId === "b__b-1" && r.repeat === 2
            ? { ...r, infraFailure: true }
            : r,
      ),
    ]);
    expect(report.suspect).toEqual(["team/agenthead"]);
    const markdown = renderSwebenchMarkdown(report);
    expect(markdown.split("\n")[2]).toContain(
      "SUSPECT: team/agenthead has 1 contaminated attempt.",
    );
    expect(markdown).toContain(
      "| Series | Contaminated (unresolved) | Harness error (unresolved) | Infrastructure failure (left out) |",
    );
    expect(markdown).toContain("| team/agenthead | 1 | 0 | 1 |");
    expect(markdown).toContain("different numbers of counted attempts");
    expect(markdown).toContain("| Unequal attempts |");
  });

  it("has no suspect series when nothing was contaminated", () => {
    const report = buildSwebenchReport([...baseline, ...agenthead]);
    expect(report.suspect).toEqual([]);
    expect(renderSwebenchMarkdown(report)).not.toContain("SUSPECT");
  });

  it("does not pair a label that ran only one arm", () => {
    const one = buildSwebenchReport(baseline);
    expect(one.paired).toEqual([]);
    expect(one.series[0]!.pareto).toBe(true);
  });
});

describe("run health in the report", () => {
  const budget = (extra: Partial<SwebenchRecord> = {}) => ({
    conductorStatus: "budget",
    stoppedOnBudget: true as const,
    verifiedSuccess: false,
    ...extra,
  });
  // Five attempts in one series; `stopped` of them end on the budget.
  const series = (stopped: number, extra: Partial<SwebenchRecord> = {}) =>
    Array.from({ length: 5 }, (_, i) =>
      record(
        `a__a-${i}`,
        "agenthead",
        1,
        i % 2 === 0,
        1,
        i < stopped ? budget(extra) : {},
      ),
    );

  it("counts budget stops, and those that still carry a resolved patch", () => {
    const [s] = buildSwebenchReport(series(3)).series;
    expect(s).toMatchObject({
      attemptsRun: 5,
      budgetStops: 3,
      // Instances 0 and 2 are resolved; 1 is not.
      budgetStopsResolved: 2,
      verifiedSuccesses: 1,
    });
  });

  it("warns when more than 20% of attempts stopped on the budget", () => {
    const report = buildSwebenchReport(series(2));
    expect(report.warnings).toHaveLength(1);
    expect(report.warnings[0]).toContain(
      "team/agenthead: 2 of 5 attempts (40.0%)",
    );
    expect(report.warnings[0]).toContain("--budget-tokens");
    expect(renderSwebenchMarkdown(report)).toContain(
      "> **Warning:** team/agenthead",
    );
    // Exactly 20% is not more than 20%.
    expect(buildSwebenchReport(series(1)).warnings).toEqual([]);
    expect(buildSwebenchReport(series(0)).warnings).toEqual([]);
  });

  it("lists budget stops, resolved ones apart, in the table", () => {
    const md = renderSwebenchMarkdown(buildSwebenchReport(series(2)));
    expect(md).toContain("Stopped on budget with a resolved patch");
    expect(md).toContain("| team/agenthead | 2 | 1 | 0 | 0 | 0 |");
    expect(md).toContain("not a verified success");
  });

  it("flags cost that is a lower bound, and unverified patches", () => {
    const report = buildSwebenchReport([
      record("a__a-1", "agenthead", 1, true, 1, {
        costEstimated: true,
        costLowerBound: true,
        unverifiedPatch: true,
      }),
      record("a__a-2", "agenthead", 1, false, 1, { costLowerBound: true }),
      record("a__a-3", "agenthead", 1, false, 1),
    ]);
    const [s] = report.series;
    expect(s).toMatchObject({
      costLowerBoundAttempts: 2,
      unverifiedPatches: 1,
      budgetStops: 0,
    });
    expect(report.warnings.join("\n")).toContain(
      "the cost of 2 attempts is a lower bound",
    );
    expect(renderSwebenchMarkdown(report)).toContain(
      "| team/agenthead | 0 | 0 | 1 | 0 | 2 |",
    );
  });

  it.each([undefined, { "5m": 0, "1h": 0, unknown: 10 }])(
    "labels old cortex costs with missing or unknown write TTL: %j",
    (cacheWriteTokensByTtl) => {
      const report = buildSwebenchReport([
        record("cortex-1", "agenthead", 1, true, 1, {
          cacheWriteTokensByTtl,
        }),
      ]);
      expect(report.series[0]?.costLowerBoundAttempts).toBe(1);
      const md = renderSwebenchMarkdown(report);
      expect(md).toContain("$1.0000 (lower bound)");
      expect(md).toContain(
        "Legacy records priced cache writes at the 5-minute rate, and Claude Code writes 1-hour caches, so their costs are understated.",
      );
    },
  );

  it("does not label a record without cache writes solely for missing TTL", () => {
    const report = buildSwebenchReport([
      record("cortex-1", "agenthead", 1, true, 1, {
        cacheWriteTokens: 0,
        cacheWriteTokensByTtl: undefined,
      }),
    ]);
    expect(report.series[0]?.costLowerBoundAttempts).toBe(0);
    expect(renderSwebenchMarkdown(report)).not.toContain(
      "$1.0000 (lower bound)",
    );
  });

  it("is quiet for a healthy run, and notices pass through", () => {
    const quiet = buildSwebenchReport(baseline);
    expect(quiet.warnings).toEqual([]);
    expect(renderSwebenchMarkdown(quiet)).not.toContain("Warning");
    expect(
      buildSwebenchReport(baseline, [], ["shard stopped early"]).warnings,
    ).toEqual(["shard stopped early"]);
  });
});

describe("cache share, tokens per resolved, session reuse and pack size", () => {
  const call = (
    role: string,
    round: number,
    inputTokens: number,
    cachedTokens: number,
    extra: object = {},
  ) => ({
    role,
    round,
    tokens: inputTokens,
    inputTokens,
    cachedTokens,
    cacheWriteTokens: 0,
    outputTokens: 0,
    ...extra,
  });
  const packOf = (decision: "pack" | "none", used: number, stop?: object) =>
    ({
      decision,
      usedTokens: used,
      ...(stop ? { stop } : {}),
    }) as never;
  const records = [
    record("a__a-1", "agenthead", 1, true, 1, {
      inputTokens: 1000,
      cachedTokens: 600,
      cacheWriteTokens: 100,
      outputTokens: 100,
      calls: [
        call("plan", 0, 200, 0),
        call("implement", 0, 300, 100),
        call("implement", 1, 400, 300, {
          session: { requested: true, resumed: true, differenced: true },
        }),
        call("verify", 0, 100, 0, { usageLowerBound: true }),
        // An older line with no per-call usage counts for nothing here.
        { role: "verify", round: 0, tokens: 5 },
      ],
      pack: packOf("pack", 800, { reason: "cutoff", kept: 2, dropped: 9 }),
    }),
    record("a__a-1", "agenthead", 2, false, 1, {
      inputTokens: 1000,
      cachedTokens: 200,
      cacheWriteTokens: 300,
      outputTokens: 100,
      calls: [
        call("implement", 1, 600, 100, {
          session: { requested: true, resumed: false, fresh: "lost" },
        }),
      ],
      pack: packOf("none", 0),
    }),
  ];
  const s = summarizeSeries("team/agenthead", records);

  it("reports the cache-read share of input, writes included in the input", () => {
    expect(s.cache.cacheReadShare).toBeCloseTo(800 / 2000, 12);
    expect(s.cache.cacheWriteShare).toBeCloseTo(400 / 2000, 12);
  });

  it("reports the share by kind of call, the first implement call apart from fix rounds", () => {
    const by = s.cache.cacheReadShareByCall;
    expect(by.plan).toBe(0);
    expect(by.implement).toBeCloseTo(100 / 300, 12);
    expect(by.fix).toBeCloseTo((300 + 100) / (400 + 600), 12);
    expect(by.verify).toBe(0);
    expect(
      summarizeSeries("x", [record("a__a-1", "baseline", 1, true, 1)]).cache
        .cacheReadShareByCall.fix,
    ).toBeNull();
  });

  it("gives tokens per resolved with and without cache reads, and none when nothing resolved", () => {
    // One resolved of two: all input plus output over it.
    expect(s.cache.tokensPerResolved).toBe(2200);
    expect(s.cache.newTokensPerResolved).toBe(2200 - 800);
    const none = summarizeSeries("x", [
      record("a__a-1", "baseline", 1, false, 1),
    ]);
    expect(none.cache.tokensPerResolved).toBeNull();
    expect(none.cache.newTokensPerResolved).toBeNull();
  });

  it("counts reuse requested and confirmed apart, and the calls that may understate", () => {
    expect(s.sessions).toEqual({
      requested: 2,
      confirmed: 1,
      differenced: 1,
      lowerBound: 1,
      fixCalls: 2,
    });
    expect(summarizeSeries("x", baseline).sessions).toBeUndefined();
  });

  it("summarizes the pack the size chose: how many were sent, how large, and why they stopped", () => {
    expect(s.packSize).toEqual({
      attempts: 2,
      sent: 1,
      meanTokens: 800,
      byReason: { cutoff: 1, "none sent": 1 },
    });
    expect(summarizeSeries("x", baseline).packSize).toBeUndefined();
  });

  it("states each run's pack size in the header, and that the adaptive thresholds are uncalibrated", () => {
    const report = buildSwebenchReport(records, [
      { label: "a", packSize: "adaptive" },
      { label: "b", packSize: "fixed" },
      { label: "c", packSize: "minimal" },
      { label: "old" },
    ]);
    const md = renderSwebenchMarkdown(report);
    expect(md).toContain(
      "**Pack size** (a: adaptive, which stops adding evidence",
    );
    expect(md).toContain("uncalibrated first guesses");
    expect(md).toContain(
      "minimum score 3, cutoff 0.3 of the top score, knee gap 0.4",
    );
    expect(md).toContain("**Pack size** (b: fixed, which fills the budget)");
    expect(md).toContain("**Pack size** (c: minimal");
    // A run from before the setting existed says nothing.
    expect(md).not.toContain("(old:");
  });

  it("renders them, and tolerates records from before they existed", () => {
    const md = renderSwebenchMarkdown(
      buildSwebenchReport([...records, ...baseline]),
    );
    expect(md).toContain("## Cache and tokens per resolved");
    expect(md).toContain(
      "| team/agenthead | 40.0% (lower-bound usage) | 20.0% (lower-bound usage) |",
    );
    expect(md).toContain("| team/baseline | 50.0% |");
    expect(md).toContain("| team/agenthead | 2 | 2 | 1 | 1 | 1 |");
    expect(md).toContain(
      "| team/agenthead | 2 | 1 | 800 | cutoff 1, none sent 1 |",
    );
  });
});

it("keeps mixed TTL writes apart from observed reads and labels every affected cost column", () => {
  const report = buildSwebenchReport([
    record("a__a-1", "agenthead", 1, true, 2, {
      cacheWriteTokensByTtl: { "5m": 3, "1h": 7, unknown: 0 },
      costLowerBound: true,
      calls: [
        { role: "implement", round: 1, tokens: 120, usageLowerBound: true },
      ],
    }),
    record("a__a-1", "baseline", 1, true, 1),
  ]);
  const series = report.series.find((s) => s.series === "team/agenthead")!;
  expect(series.cache.cacheWriteTokensByTtl).toEqual({
    "5m": 3,
    "1h": 7,
    unknown: 0,
  });
  expect(series.cache.cacheReadShare).toBe(0.5);
  expect(series.cache.usageLowerBound).toBe(true);
  const markdown = renderSwebenchMarkdown(report);
  expect(markdown).toContain("Write 5m | Write 1h | Write unknown");
  expect(markdown).toContain("3 (lower-bound usage) | 7 (lower-bound usage)");
  expect(markdown).toContain("$2.0000 (lower bound)");
  expect(markdown).toContain("+100.0% (lower-bound costs)");
  expect(markdown).toContain("50.0% (lower-bound usage)");
  expect(markdown).toContain("observed, paid work");
  expect(report.tasks[0]?.results["team/agenthead"]?.costLowerBound).toBe(true);
});

it("keeps required-check runs separate and counts unverified without losing resolved patches or cost", () => {
  const report = buildSwebenchReport([
    record("a__a-1", "agenthead", 1, true, 1),
    record("a__a-1", "agenthead", 1, true, 2, {
      label: "team-required-checks",
      requiredChecks: true,
      conductorStatus: "unverified",
      verifiedSuccess: false,
    }),
    record("a__a-2", "agenthead", 1, false, 3, {
      label: "team-required-checks",
      requiredChecks: true,
      conductorStatus: "unverified",
      verifiedSuccess: false,
    }),
  ]);
  expect(report.series).toHaveLength(2);
  expect(
    report.series.find(
      (series) => series.series === "team-required-checks/agenthead",
    ),
  ).toMatchObject({
    unverified: 2,
    resolved: 1,
    verifiedSuccesses: 0,
    totalCost: 5,
    attempts: 2,
  });
  const md = renderSwebenchMarkdown(report);
  expect(md).toContain("Required checks unverified");
  expect(md).toContain(
    "| team-required-checks/agenthead | 0 | 0 | 0 | 2 | 0 |",
  );
});
