import { describe, expect, it, vi, afterEach } from "vitest";
import {
  differenceUsage,
  fingerprintPrompt,
  parseClaudeUsage,
} from "./usage.js";

const mixed = {
  input_tokens: 100,
  output_tokens: 10,
  cache_read_input_tokens: 200,
  cache_creation_input_tokens: 500,
  cache_creation: {
    ephemeral_5m_input_tokens: 200,
    ephemeral_1h_input_tokens: 300,
  },
};
const prior = { usage: parseClaudeUsage(mixed), costUsd: 1 };

afterEach(() => vi.useRealTimers());

describe("usage cursors", () => {
  it("retains the provider's TTL partition", () => {
    expect(prior.usage).toMatchObject({
      inputTokens: 800,
      uncachedInputTokens: 100,
      cacheWriteTokensByTtl: { "5m": 200, "1h": 300, unknown: 0 },
    });
    expect(() =>
      parseClaudeUsage({ ...mixed, cache_creation_input_tokens: 100 }),
    ).toThrow();
  });

  it("differences cumulative partitions without double counting a third call", () => {
    const second = {
      usage: parseClaudeUsage({
        ...mixed,
        input_tokens: 200,
        output_tokens: 20,
        cache_read_input_tokens: 400,
        cache_creation_input_tokens: 1000,
        cache_creation: {
          ephemeral_5m_input_tokens: 400,
          ephemeral_1h_input_tokens: 600,
        },
      }),
      costUsd: 2,
    };
    const delta = differenceUsage(undefined, prior, second);
    expect(delta.usage).toMatchObject({
      inputTokens: 800,
      outputTokens: 10,
      cacheWriteTokensByTtl: { "5m": 200, "1h": 300, unknown: 0 },
    });
    expect(delta.costUsd).toBe(1);
    const third = {
      usage: parseClaudeUsage({
        ...mixed,
        input_tokens: 300,
        output_tokens: 30,
        cache_read_input_tokens: 600,
        cache_creation_input_tokens: 1500,
        cache_creation: {
          ephemeral_5m_input_tokens: 600,
          ephemeral_1h_input_tokens: 900,
        },
      }),
      costUsd: 3,
    };
    expect(differenceUsage(undefined, second, third).usage).toEqual(
      delta.usage,
    );
  });

  it("omits reported cost when neither source gives token usage", () => {
    expect(
      differenceUsage(undefined, { costUsd: 1 }, { costUsd: 1.5 }),
    ).toEqual({
      usage: undefined,
      differenced: false,
      lowerBound: true,
    });
  });

  it.each([1, 1.5])(
    "omits cost for unchanged session counters, even if reported cost is %s",
    (costUsd) => {
      const delta = differenceUsage(undefined, prior, { ...prior, costUsd });
      expect(delta).toEqual({
        usage: undefined,
        differenced: true,
        lowerBound: true,
      });
      expect(delta).not.toHaveProperty("costUsd");
    },
  );

  it("marks reset and missing counters as bounds, without inventing free input", () => {
    expect(
      differenceUsage(prior.usage, prior, { usage: prior.usage, costUsd: 0.5 }),
    ).toMatchObject({ lowerBound: true });
    expect(differenceUsage(undefined, prior, undefined)).toMatchObject({
      usage: undefined,
      lowerBound: true,
    });
    expect(differenceUsage(prior.usage, prior, undefined)).toMatchObject({
      usage: prior.usage,
      lowerBound: true,
    });
  });
});

describe("local prefix explanation candidates", () => {
  it("records only hashes and byte lengths and identifies the first changed segment", () => {
    const first = fingerprintPrompt([
      { name: "task", text: "private task" },
      { name: "plan", text: "é" },
    ]);
    const next = fingerprintPrompt(
      [
        { name: "task", text: "private task" },
        { name: "plan", text: "new" },
      ],
      first,
    );
    expect(first.segments[1]?.bytes).toBe(2);
    expect(next.firstChangedSegment).toBe("plan");
    expect(JSON.stringify(next)).not.toContain("private task");
    expect(first.segments[0]?.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("uses strict TTL boundaries with a mocked clock", () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const first = fingerprintPrompt([{ name: "task", text: "same" }]);
    for (const [ms, five, hour] of [
      [299_999, true, true],
      [300_000, false, true],
      [3_599_999, false, true],
      [3_600_000, false, false],
    ] as const) {
      vi.setSystemTime(ms);
      expect(
        fingerprintPrompt([{ name: "task", text: "same" }], first).withinTtl,
      ).toEqual({ "5m": five, "1h": hour });
    }
  });
});
