import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import { parsePricingTable } from "@agenthead/core";
import { buildReport, renderMarkdown, serializeReport } from "./report.js";
import { parseBenchRouting, validateRoutedConfig } from "./routing-config.js";
import type { Attempt, RunConfig } from "./runner.js";
import {
  renderSwebenchMarkdown,
  summarizeSeries,
  type SwebenchRecord,
} from "./swebench-report.js";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const json = (path: string) =>
  JSON.parse(readFileSync(root + path, "utf8")) as unknown;
const examplePricing = () =>
  parsePricingTable(json("bench-results/prices/local-qwen3.8.json"));

function config(
  agent: "team" | "single",
  routing: unknown,
  pricing = examplePricing(),
) {
  return {
    agent,
    model: "routed",
    routing: parseBenchRouting(routing),
    pricing,
  } as unknown as Parameters<typeof validateRoutedConfig>[0];
}

describe("local routing for the benchmarks", () => {
  it("accepts the shipped example routings with the shipped local price file", () => {
    const team = json("bench-results/routing/local-team.json") as Record<
      string,
      { provider?: string; agent: string }
    >;
    expect(team.plan).toMatchObject({ agent: "codex", provider: "ollama" });
    expect(team.implement!.provider).toBe("ollama");
    expect(team.verify!.provider).toBeUndefined();
    expect(team.verify!.agent).toBe("claude-code");
    expect(() => validateRoutedConfig(config("team", team))).not.toThrow();
    const single = json("bench-results/routing/local-single.json") as Record<
      string,
      { provider?: string }
    >;
    expect(Object.values(single).every((t) => t.provider === "ollama")).toBe(
      true,
    );
    expect(() => validateRoutedConfig(config("single", single))).not.toThrow();
  });

  it("refuses a team whose verifier is the same local model, and a single that mixes local and cloud", () => {
    const team = json("bench-results/routing/local-single.json");
    expect(() => validateRoutedConfig(config("team", team))).toThrow(
      /different agent or model/,
    );
    const mixed = json("bench-results/routing/local-team.json");
    expect(() => validateRoutedConfig(config("single", mixed))).toThrow(
      /same agent and model/,
    );
  });

  it("refuses a team whose verifier is the same local weights through another agent or server", () => {
    const routing = json("bench-results/routing/local-team.json") as Record<
      string,
      Record<string, unknown>
    >;
    for (const verify of [
      { ...routing.implement, agent: "claude-code" },
      { ...routing.implement, provider: "lmstudio" },
      { ...routing.implement, agent: "claude-code", provider: "lmstudio" },
    ])
      expect(() =>
        validateRoutedConfig(config("team", { ...routing, verify })),
      ).toThrow(/a local model counts by model name alone/);
    // A different local model is fine; a cloud model of the same name is a different reviewer.
    expect(() =>
      validateRoutedConfig(
        config("team", {
          ...routing,
          verify: {
            agent: "claude-code",
            model: "claude-sonnet-5-5",
            effort: "high",
          },
        }),
      ),
    ).not.toThrow();
  });

  it("needs a zero-rated pricing entry with a reference rate for every local model", () => {
    const routing = json("bench-results/routing/local-team.json");
    const bad = (entry: unknown) =>
      parsePricingTable({
        ...Object.fromEntries(
          Object.entries(examplePricing()).filter(
            ([m]) => m !== "qwen3.8:27b-mlx",
          ),
        ),
        "qwen3.8:27b-mlx": entry,
      });
    const withEntry = (entry: unknown) =>
      validateRoutedConfig(config("team", routing, bad(entry)));
    expect(() => withEntry({ input: 0, output: 0, cached: 0 })).toThrow(
      /reference cloud rate/,
    );
    expect(() =>
      withEntry({
        input: 1,
        output: 0,
        cached: 0,
        reference: { input: 1, output: 1, cached: 1 },
      }),
    ).toThrow(/zero input, output and cached/);
    expect(() =>
      withEntry({
        input: 0,
        output: 0,
        cached: 0,
        reference: { input: 1, output: 1, cached: 1 },
      }),
    ).not.toThrow();
    const missing = parsePricingTable({
      "claude-sonnet-5-5": { input: 1, output: 1, cached: 1 },
    });
    expect(() =>
      validateRoutedConfig(config("team", routing, missing)),
    ).toThrow(/Missing pricing for model 'qwen3.8:27b-mlx'/);
  });

  it("applies core's strict local target validation to bench routing", () => {
    const routing = json("bench-results/routing/local-team.json") as Record<
      string,
      Record<string, unknown>
    >;
    expect(() =>
      parseBenchRouting({
        ...routing,
        plan: { ...routing.plan, baseUrl: "http://example.com" },
      }),
    ).toThrow(/this machine/);
    expect(() =>
      parseBenchRouting({
        ...routing,
        plan: { ...routing.plan, agent: "cursor" },
      }),
    ).toThrow();
  });
});

describe("reports with local calls", () => {
  const runConfig = {
    agent: "team",
    model: "routed-team",
    budget: 25,
    permissions: "workspace-write",
    repeats: 1,
    rates: { input: 0, output: 0, cached: 0 },
    checkTimeoutMs: 1,
    contextBudget: 4000,
    coldCache: false,
    stopOnPass: false,
    editTool: false,
    prefixCache: false,
    runCommand: false,
  } as unknown as RunConfig;
  const localCall = (
    role: string,
    tokensPerSecond: number | undefined,
    extra: object = {},
  ) => ({
    role,
    round: 0,
    agent: "codex",
    model: "qwen3.8:27b-mlx",
    provider: "ollama",
    cost: 0,
    equivalentCost: 0.012,
    usage: {
      inputTokens: 1000,
      outputTokens: 300,
      cachedTokens: 0,
      cacheWriteTokens: 0,
    },
    local: {
      provider: "ollama",
      baseUrl: "http://localhost:11434",
      model: "qwen3.8:27b-mlx",
      queuedMs: 0,
      loadMs: 4000,
      wasLoaded: false,
      generationMs: 6000,
      ...(tokensPerSecond ? { tokensPerSecond } : {}),
    },
    ...extra,
  });
  const cloudCall = {
    role: "verify",
    round: 0,
    agent: "claude-code",
    model: "claude-sonnet-5-5",
    cost: 0.02,
    usage: {
      inputTokens: 500,
      outputTokens: 50,
      cachedTokens: 0,
      cacheWriteTokens: 0,
    },
  };
  const attempt = (calls: object[]): Attempt =>
    ({
      group: "g",
      taskId: "t",
      repeat: 1,
      cost: 0.02,
      passed: true,
      configuration: "agenthead",
      recoveries: 0,
      noop: false,
      wallTimeMs: 1,
      inputTokens: 1500,
      cachedTokens: 0,
      cacheWriteTokens: 0,
      outputTokens: 350,
      unreportedCost: 0,
      turns: 0,
      requests: [],
      conductor: { status: "ship", reason: "", fixRounds: 0, rounds: 1, calls },
    }) as unknown as Attempt;

  it("summarises local and cloud spend apart, with the equivalent cloud cost", () => {
    const report = buildReport(runConfig, [
      attempt([localCall("plan", 50), localCall("implement", 50), cloudCall]),
    ]);
    const local = report.summary.agenthead.local!;
    expect(local).toMatchObject({
      calls: 2,
      failedCalls: 0,
      inputTokens: 2000,
      outputTokens: 600,
      loadMs: 8000,
      generationMs: 12000,
      tokensPerSecond: 50,
      localCost: 0,
    });
    expect(local.cloudCost).toBeCloseTo(0.02);
    expect(local.equivalentCloudCost).toBeCloseTo(0.024);
    expect(report.summary.agenthead.totalCost).toBeCloseTo(0.02);
    expect(report.summary.baseline.local).toBeUndefined();
    const text = renderMarkdown(report);
    expect(text).toContain("Local models, agenthead: 2 local calls (0 failed)");
    expect(text).toContain("local spend 0 USD");
    expect(text).toContain(
      "equivalent cloud cost of the local tokens 0.024 USD at the pricing file's reference rate",
    );
    expect(text).toContain("not money spent");
    expect(serializeReport(report)).toContain('"equivalentCloudCost": 0.024');
  });

  it("says n/a when a local call has no reference rate, and counts failed calls", () => {
    const failed = localCall("plan", undefined, {
      equivalentCost: undefined,
      localFailure: { kind: "server_down", environment: true },
    });
    delete (failed as { equivalentCost?: number }).equivalentCost;
    const report = buildReport(runConfig, [attempt([failed, cloudCall])]);
    expect(report.summary.agenthead.local).toMatchObject({
      failedCalls: 1,
      tokensPerSecond: null,
      equivalentCloudCost: null,
    });
    expect(renderMarkdown(report)).toContain(
      "n/a (a model has no reference rate)",
    );
  });

  it("leaves a cloud-only report exactly as before", () => {
    const report = buildReport(runConfig, [attempt([cloudCall])]);
    expect(report.summary.agenthead.local).toBeUndefined();
    expect(renderMarkdown(report)).not.toContain("Local models");
  });
});

describe("SWE-bench series with local calls", () => {
  const record = (
    calls: SwebenchRecord["calls"],
    cost: number,
  ): SwebenchRecord => ({
    instanceId: "a__b-1",
    repo: "a/b",
    label: "local-team",
    arm: "agenthead",
    repeat: 1,
    status: "resolved",
    resolved: true,
    verifiedSuccess: true,
    cost,
    inputTokens: 1500,
    cachedTokens: 0,
    cacheWriteTokens: 0,
    outputTokens: 350,
    wallTimeMs: 1000,
    calls,
  });
  const local = {
    role: "implement",
    round: 0,
    tokens: 1300,
    inputTokens: 1000,
    outputTokens: 300,
    provider: "ollama",
    equivalentCost: 0.01,
    local: {
      provider: "ollama" as const,
      baseUrl: "http://localhost:11434",
      model: "m",
      queuedMs: 0,
      loadMs: 2000,
      wasLoaded: false,
      generationMs: 5000,
      tokensPerSecond: 60,
    },
  };

  it("keeps cloud spend, local calls and the equivalent apart", () => {
    const series = summarizeSeries("local-team/agenthead", [
      record([local, { role: "verify", round: 0, tokens: 550 }], 0.02),
    ]);
    expect(series.local).toMatchObject({
      calls: 1,
      failedCalls: 0,
      inputTokens: 1000,
      outputTokens: 300,
      loadMs: 2000,
      generationMs: 5000,
      tokensPerSecond: 60,
      cloudCost: 0.02,
      equivalentCloudCost: 0.01,
    });
    expect(
      summarizeSeries("x", [
        record([{ role: "verify", round: 0, tokens: 1 }], 0.02),
      ]).local,
    ).toBeUndefined();
  });

  it("renders the local table with the caveats", () => {
    const series = {
      ...summarizeSeries("local-team/agenthead", [record([local], 0)]),
      pareto: false,
    };
    const text = renderSwebenchMarkdown({
      kind: "swebench-verified",
      runs: [],
      bootstrap: { resamples: 1, seed: 1, method: "x" },
      suspect: [],
      warnings: [],
      series: [series],
      paired: [],
      tasks: [],
      records: [],
    });
    expect(text).toContain(
      "Local models (cloud spend and local spend are kept apart; local calls bill $0)",
    );
    expect(text).toContain(
      "| local-team/agenthead | 1 | 0 | 1000 | 300 | 2.0 | 5.0 | 60 | $0.0000 | $0.0000 | $0.0100 |",
    );
    expect(text).toContain("understates the model's decode speed");
  });
});
