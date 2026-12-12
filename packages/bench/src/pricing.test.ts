import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { calculateCost, parsePricingTable } from "./pricing.js";

const rates = { input: 2, output: 8, cached: 0.5 };

describe("cost accounting", () => {
  it("charges uncached input, cached input and output at their own rates per million", () => {
    const usage = {
      inputTokens: 1_000_000,
      cachedTokens: 250_000,
      outputTokens: 500_000,
    };
    expect(calculateCost(usage, rates)).toBe(5.625);
  });

  it("supports fractional example prices and zero usage or rates", () => {
    const usage = { inputTokens: 1, outputTokens: 0, cachedTokens: 1 };
    expect(calculateCost(usage, rates)).toBe(0.0000005);
    expect(calculateCost(usage, { input: 0, cached: 0, output: 0 })).toBe(0);
    expect(
      calculateCost(
        { inputTokens: 0, outputTokens: 0, cachedTokens: 0 },
        rates,
      ),
    ).toBe(0);
  });

  it("charges cache writes at their own rate, or the input rate without one", () => {
    const usage = {
      inputTokens: 1_000_000,
      cachedTokens: 250_000,
      cacheWriteTokens: 500_000,
      outputTokens: 0,
    };
    // 250k uncached at 2, 250k read at 0.5 and 500k written at 2.5.
    expect(calculateCost(usage, { ...rates, cacheWrite: 2.5 })).toBe(1.875);
    expect(calculateCost(usage, rates)).toBe(1.625);
  });

  it.each([
    { inputTokens: 2, cachedTokens: 3, outputTokens: 0 },
    { inputTokens: 2, cachedTokens: 0, outputTokens: -1 },
    { inputTokens: 0.1, cachedTokens: 0, outputTokens: 1 },
    { inputTokens: 2, cachedTokens: 1, cacheWriteTokens: 2, outputTokens: 0 },
    { inputTokens: 2, cachedTokens: 0, cacheWriteTokens: -1, outputTokens: 0 },
  ])("rejects inconsistent usage %j", (usage) => {
    expect(() => calculateCost(usage, rates)).toThrow();
  });

  it("charges $4 for a million Sonnet 1-hour writes with the bundled rates", async () => {
    const prices = parsePricingTable(
      JSON.parse(
        await readFile(
          new URL(
            "../../../bench-results/prices/claude-5-5.json",
            import.meta.url,
          ),
          "utf8",
        ),
      ),
    );
    expect(
      calculateCost(
        {
          inputTokens: 1_000_000,
          outputTokens: 0,
          cachedTokens: 0,
          cacheWriteTokens: 1_000_000,
          cacheWriteTokensByTtl: { "5m": 0, "1h": 1_000_000, unknown: 0 },
        },
        prices["claude-sonnet-5-5"]!,
      ),
    ).toBe(4);
  });

  it("loads model-specific rates", () => {
    const table = parsePricingTable({
      modelA: rates,
      modelB: { input: 0, cached: 0, output: 0 },
      modelC: { ...rates, cacheWrite: 2.5 },
    });
    expect(table.modelA).toEqual(rates);
    expect(table.modelB?.output).toBe(0);
    expect(table.modelC?.cacheWrite).toBe(2.5);
  });

  it.each([
    null,
    [],
    {},
    { model: { input: 1, output: 2 } },
    { model: { ...rates, input: -1 } },
    { model: { ...rates, output: "8" } },
    { model: { ...rates, cached: Infinity } },
    { model: { ...rates, cacheWrite: -2 } },
  ])("rejects invalid pricing %j", (invalid) => {
    expect(() => parsePricingTable(invalid)).toThrow();
  });
});
