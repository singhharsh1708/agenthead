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

  it.each([
    { inputTokens: 2, cachedTokens: 3, outputTokens: 0 },
    { inputTokens: 2, cachedTokens: 0, outputTokens: -1 },
    { inputTokens: 0.1, cachedTokens: 0, outputTokens: 1 },
  ])("rejects inconsistent usage %j", (usage) => {
    expect(() => calculateCost(usage, rates)).toThrow();
  });

  it("loads model-specific rates", () => {
    const table = parsePricingTable({
      modelA: rates,
      modelB: { input: 0, cached: 0, output: 0 },
    });
    expect(table.modelA).toEqual(rates);
    expect(table.modelB?.output).toBe(0);
  });

  it.each([
    null,
    [],
    {},
    { model: { input: 1, output: 2 } },
    { model: { ...rates, input: -1 } },
    { model: { ...rates, output: "8" } },
    { model: { ...rates, cached: Infinity } },
  ])("rejects invalid pricing %j", (invalid) => {
    expect(() => parsePricingTable(invalid)).toThrow();
  });
});
