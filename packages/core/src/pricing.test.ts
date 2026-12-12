import { describe, expect, it } from "vitest";
import {
  calculateCost,
  calculateCostEstimate,
  parsePricingTable,
} from "./pricing.js";

const rates = {
  input: 2,
  output: 10,
  cached: 0.1,
  cacheWrite: 2.5,
  cacheWrite5m: 2.5,
  cacheWrite1h: 4,
  priceTableDate: "2026-12-04",
};
const mixed = {
  inputTokens: 1_000_000,
  outputTokens: 100_000,
  reasoningTokens: 50_000,
  cachedTokens: 200_000,
  cacheWriteTokens: 500_000,
  uncachedInputTokens: 300_000,
  cacheWriteTokensByTtl: { "5m": 200_000, "1h": 300_000, unknown: 0 },
};

describe("retention-aware prices", () => {
  it("prices mixed writes, paid reads and reasoning exactly once", () => {
    expect(calculateCostEstimate(mixed, rates)).toEqual({
      cost: 3.32,
      lowerBound: false,
    });
    expect(calculateCost(mixed, rates)).toBe(3.32);
    expect(parsePricingTable({ model: rates }).model).toEqual(rates);
  });

  it("bounds writes with unknown retention without assuming five minutes", () => {
    const estimate = calculateCostEstimate(
      { ...mixed, cacheWriteTokensByTtl: undefined },
      rates,
    );
    expect(estimate).toEqual({
      cost: 2.87,
      lowerBound: true,
    });
    expect(
      calculateCostEstimate(
        { ...mixed, cacheWriteTokensByTtl: undefined },
        { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 },
      ),
    ).toEqual({ cost: 2.87, lowerBound: true });
  });

  it("keeps a bound when only one retention rate is supplied", () => {
    const estimate = calculateCostEstimate(
      { ...mixed, cacheWriteTokensByTtl: undefined },
      { ...rates, cacheWrite5m: undefined },
    );
    expect(estimate.cost).toBe(2.87);
    expect(estimate.lowerBound).toBe(true);
    expect(
      calculateCostEstimate(mixed, { input: 0, output: 0, cached: 0 }),
    ).toEqual({ cost: 0, lowerBound: false });
  });

  it.each([
    ["5m", 2.5, false],
    ["1h", 2.5, true],
  ] as const)(
    "keeps legacy scalar pricing for known %s writes",
    (ttl, cost, lowerBound) => {
      expect(
        calculateCostEstimate(
          {
            inputTokens: 1_000_000,
            outputTokens: 0,
            cachedTokens: 0,
            cacheWriteTokens: 1_000_000,
            cacheWriteTokensByTtl: {
              "5m": 0,
              "1h": 0,
              unknown: 0,
              [ttl]: 1_000_000,
            },
          },
          { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 },
        ),
      ).toEqual({ cost, lowerBound });
    },
  );

  it.each([undefined, { "5m": 0, "1h": 1_000_000, unknown: 0 }])(
    "does not flag a single OpenAI-style write price as a lower bound: %j",
    (cacheWriteTokensByTtl) => {
      expect(
        calculateCostEstimate(
          {
            inputTokens: 1_000_000,
            outputTokens: 0,
            cachedTokens: 0,
            cacheWriteTokens: 1_000_000,
            cacheWriteTokensByTtl,
          },
          { input: 2, output: 10, cached: 0.1, cacheWrite: 2 },
        ),
      ).toEqual({ cost: 2, lowerBound: false });
    },
  );

  it("rejects invalid partitions and mismatched uncached input", () => {
    expect(() =>
      calculateCost(
        { ...mixed, cacheWriteTokensByTtl: { "5m": 1, "1h": 2, unknown: 3 } },
        rates,
      ),
    ).toThrow(/partition/);
    expect(() =>
      calculateCost({ ...mixed, uncachedInputTokens: 0 }, rates),
    ).toThrow(/reconcile/);
    expect(() =>
      parsePricingTable({ model: { ...rates, cacheWrite1h: -1 } }),
    ).toThrow();
  });
});
