/** Cache creation counts, partitioned by provider-reported retention. */
export interface CacheWriteTokensByTtl {
  "5m": number;
  "1h": number;
  unknown: number;
}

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
  cacheWriteTokensByTtl?: CacheWriteTokensByTtl;
  /** Absent in older records; otherwise reconciles with the input subsets. */
  uncachedInputTokens?: number;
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
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  /** Revision of the supplied rates, not the date of the run. */
  priceTableDate?: string;
  /**
   * For a local model, whose own rates are zero: the cloud rates its tokens
   * would have cost, so a report can show what running locally saved.
   */
  reference?: Rates;
}

/** Usage with normalized cache and cost fields; reasoning remains optional. */
export type CompleteUsage = Usage &
  Required<Pick<Usage, "cacheWriteTokens" | "unreportedCost">>;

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
    (value.cacheWrite !== undefined && !isRate(value.cacheWrite)) ||
    (value.cacheWrite5m !== undefined && !isRate(value.cacheWrite5m)) ||
    (value.cacheWrite1h !== undefined && !isRate(value.cacheWrite1h)) ||
    (value.priceTableDate !== undefined &&
      (typeof value.priceTableDate !== "string" ||
        !/^\d{4}-\d{2}-\d{2}$/.test(value.priceTableDate)))
  ) {
    throw new Error(
      "Expected nonnegative, finite input, output and cached rates, and an optional cacheWrite rate",
    );
  }
  const {
    input,
    output,
    cached,
    cacheWrite,
    cacheWrite5m,
    cacheWrite1h,
    priceTableDate,
    reference,
  } = value;
  if (reference !== undefined && nested)
    throw new Error("A reference rate cannot have its own reference");
  return {
    input,
    output,
    cached,
    ...(cacheWrite === undefined ? {} : { cacheWrite }),
    ...(cacheWrite5m === undefined ? {} : { cacheWrite5m }),
    ...(cacheWrite1h === undefined ? {} : { cacheWrite1h }),
    ...(priceTableDate === undefined ? {} : { priceTableDate }),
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

export interface CostEstimate {
  cost: number;
  lowerBound: boolean;
}

/** Legacy scalar callers receive the lower end when retention is unknown. */
export function calculateCost(usage: Usage, rates: Rates): number {
  return calculateCostEstimate(usage, rates).cost;
}

export function calculateCostEstimate(
  usage: Usage,
  rates: Rates,
): CostEstimate {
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
  const {
    input,
    output,
    cached,
    cacheWrite = input,
    cacheWrite5m,
    cacheWrite1h,
  } = parseRates(rates);
  const uncachedTokens = inputTokens - cachedTokens - cacheWriteTokens;
  if (
    usage.uncachedInputTokens !== undefined &&
    usage.uncachedInputTokens !== uncachedTokens
  )
    throw new Error("Uncached input does not reconcile with total input");
  const ttl = usage.cacheWriteTokensByTtl ?? {
    "5m": 0,
    "1h": 0,
    unknown: cacheWriteTokens,
  };
  if (
    Object.values(ttl).some((n) => !Number.isSafeInteger(n) || n < 0) ||
    ttl["5m"] + ttl["1h"] + ttl.unknown !== cacheWriteTokens
  )
    throw new Error("Cache write TTL counts must partition cache-write tokens");
  const rate5m = cacheWrite5m ?? cacheWrite;
  const rate1h = cacheWrite1h ?? cacheWrite;
  const unknownRate = Math.min(rate5m, rate1h);
  const writeCost =
    ttl["5m"] * rate5m + ttl["1h"] * rate1h + ttl.unknown * unknownRate;
  // A scalar equal to input is a single write price (e.g. OpenAI or local).
  const singleWritePrice =
    cacheWrite === input &&
    cacheWrite5m === undefined &&
    cacheWrite1h === undefined;
  const missing1h =
    cacheWrite1h === undefined && !singleWritePrice && cacheWrite > 0;
  const lowerBound =
    (ttl["1h"] > 0 && missing1h) ||
    (ttl.unknown > 0 && (missing1h || rate5m !== rate1h));
  const cost =
    (uncachedTokens * input +
      outputTokens * output +
      cachedTokens * cached +
      writeCost) /
      1_000_000 +
    unreportedCost;
  if (!Number.isFinite(cost)) throw new Error("Cost exceeds numeric range");
  return { cost, lowerBound };
}
