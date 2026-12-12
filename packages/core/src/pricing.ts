export interface Usage {
  /** Total input, including the cached and cache-write subsets. */
  inputTokens: number;
  outputTokens: number;
  /** Reasoning output, when reported; a subset of outputTokens, never charged twice. */
  reasoningTokens?: number;
  /** Input read from a prompt cache. */
  cachedTokens: number;
  /** Input written to a prompt cache; zero when absent. */
  cacheWriteTokens?: number;
  /**
   * USD charged, at their worst case, for calls that failed without
   * reporting usage but may still have been billed, such as timeouts.
   */
  unreportedCost?: number;
}

/** USD per million tokens in each billing category. */
export interface Rates {
  input: number;
  output: number;
  /** Cache reads. */
  cached: number;
  /** Cache writes; the input rate when absent. */
  cacheWrite?: number;
  /**
   * For a local model, whose own rates are zero: the cloud rates its tokens
   * would have cost, so a report can show what running locally saved.
   */
  reference?: Rates;
}

/** Usage with normalized cache and cost fields; reasoning remains optional. */
export type CompleteUsage = Required<Omit<Usage, "reasoningTokens">> &
  Pick<Usage, "reasoningTokens">;

export type PricingTable = Record<string, Rates>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRate(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function parseRates(value: unknown, nested = false): Rates {
  if (
    !isRecord(value) ||
    !isRate(value.input) ||
    !isRate(value.output) ||
    !isRate(value.cached) ||
    (value.cacheWrite !== undefined && !isRate(value.cacheWrite))
  ) {
    throw new Error(
      "Expected nonnegative, finite input, output and cached rates, and an optional cacheWrite rate",
    );
  }
  const { input, output, cached, cacheWrite, reference } = value;
  if (reference !== undefined && nested)
    throw new Error("A reference rate cannot have its own reference");
  return {
    input,
    output,
    cached,
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(reference === undefined
      ? {}
      : { reference: parseRates(reference, true) }),
  };
}

/** Rates for a local model: nothing is billed, but the reference rate prices what it would have cost. */
export function localRates(reference?: Rates): Rates {
  return {
    input: 0,
    output: 0,
    cached: 0,
    ...(reference ? { reference: parseRates(reference, true) } : {}),
  };
}

/** What the usage would cost at the rates' reference (cloud) rates; undefined without one. */
export function equivalentCost(usage: Usage, rates: Rates): number | undefined {
  return rates.reference
    ? calculateCost({ ...usage, unreportedCost: 0 }, rates.reference)
    : undefined;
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

export function calculateCost(usage: Usage, rates: Rates): number {
  const { inputTokens, outputTokens, cachedTokens } = usage;
  const cacheWriteTokens = usage.cacheWriteTokens ?? 0;
  for (const count of [
    inputTokens,
    outputTokens,
    cachedTokens,
    cacheWriteTokens,
  ]) {
    if (!Number.isSafeInteger(count) || count < 0) {
      throw new Error("Token counts must be nonnegative safe integers");
    }
  }
  if (cachedTokens + cacheWriteTokens > inputTokens) {
    throw new Error("Cached and cache-write tokens exceed total input tokens");
  }
  if (
    usage.reasoningTokens !== undefined &&
    (!Number.isSafeInteger(usage.reasoningTokens) ||
      usage.reasoningTokens < 0 ||
      usage.reasoningTokens > outputTokens)
  )
    throw new Error(
      "Reasoning tokens must be a nonnegative subset of output tokens",
    );
  const unreportedCost = usage.unreportedCost ?? 0;
  if (!Number.isFinite(unreportedCost) || unreportedCost < 0) {
    throw new Error("Unreported cost must be a finite non-negative USD amount");
  }
  const { input, output, cached, cacheWrite = input } = parseRates(rates);
  const uncachedTokens = inputTokens - cachedTokens - cacheWriteTokens;
  const cost =
    (uncachedTokens * input +
      outputTokens * output +
      cachedTokens * cached +
      cacheWriteTokens * cacheWrite) /
      1_000_000 +
    unreportedCost;
  if (!Number.isFinite(cost)) throw new Error("Cost exceeds numeric range");
  return cost;
}
