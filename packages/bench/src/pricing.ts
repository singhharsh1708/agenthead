export interface Usage {
  /** Total input, including the cached subset. */
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

/** USD per million tokens in each billing category. */
export interface Rates {
  input: number;
  output: number;
  cached: number;
}

export type PricingTable = Record<string, Rates>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseRates(value: unknown): Rates {
  if (
    !isRecord(value) ||
    !isRate(value.input) ||
    !isRate(value.output) ||
    !isRate(value.cached)
  ) {
    throw new Error(
      "Expected nonnegative, finite input, output and cached rates",
    );
  }
  return { input: value.input, output: value.output, cached: value.cached };
}

export function parsePricingTable(value: unknown): PricingTable {
  if (!isRecord(value) || Object.keys(value).length === 0) {
    throw new Error("Expected a pricing table keyed by model");
  }
  const table: PricingTable = Object.create(null);
  for (const [model, rates] of Object.entries(value)) {
    if (!model.trim())
      throw new Error("Expected a nonempty model name in pricing table");
    table[model] = parseRates(rates);
  }
  return table;
}

/** Synthetic example rates for the offline fake agent. */
export const examplePricing = parsePricingTable({
  fake: { input: 1, output: 2, cached: 0.25 },
});

export function calculateCost(usage: Usage, rates: Rates): number {
  const { inputTokens, outputTokens, cachedTokens } = usage;
  for (const count of [inputTokens, outputTokens, cachedTokens]) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("Token counts must be nonnegative safe integers");
    }
  }
  if (cachedTokens > inputTokens) {
    throw new Error("Cached tokens exceed total input tokens");
  }
  const { input, output, cached } = parseRates(rates);
  const uncachedTokens = inputTokens - cachedTokens;
  const cost =
    (uncachedTokens * input + outputTokens * output + cachedTokens * cached) /
    1_000_000;
  if (!Number.isFinite(cost)) throw new Error("Cost exceeds numeric range");
  return cost;
}
