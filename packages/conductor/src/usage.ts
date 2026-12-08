export interface TokenUsage {
  /** Total input, including cache reads and writes. */
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  /** A subset of outputTokens. */
  reasoningTokens?: number;
}

export function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function tokens(
  usage: Record<string, unknown>,
  name: string,
  optional = false,
): number {
  const count = usage[name] ?? (optional ? 0 : undefined);
  if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0)
    throw new Error("Codex reported invalid token usage");
  return count;
}

/** Codex's input includes cache subsets; reasoning is already part of output. */
export function parseCodexUsage(value: unknown): TokenUsage {
  const usage = object(value);
  if (!usage) throw new Error("Codex turn.completed did not report usage");
  return {
    inputTokens: tokens(usage, "input_tokens"),
    cachedTokens: tokens(usage, "cached_input_tokens", true),
    cacheWriteTokens: tokens(usage, "cache_write_input_tokens", true),
    outputTokens: tokens(usage, "output_tokens"),
    reasoningTokens: tokens(usage, "reasoning_output_tokens", true),
  };
}

/** Claude reports uncached input separately from cache reads and writes. */
export function parseClaudeUsage(value: unknown): TokenUsage {
  const usage = object(value);
  if (!usage) throw new Error("Claude did not report usage");
  const count = (name: string, optional = false) => {
    const value = usage[name] ?? (optional ? 0 : undefined);
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new Error("Claude reported invalid token usage");
    return value;
  };
  const cachedTokens = count("cache_read_input_tokens", true);
  const cacheWriteTokens = count("cache_creation_input_tokens", true);
  return {
    inputTokens: count("input_tokens") + cachedTokens + cacheWriteTokens,
    outputTokens: count("output_tokens"),
    cachedTokens,
    cacheWriteTokens,
  };
}

/**
 * What Claude Code reported for a session on its last call, kept to difference
 * the next call against: the SESSION totals (`modelUsage` summed over models,
 * and `total_cost_usd`), which a resumed run carries forward. Measured on
 * Claude Code 2.1.328: on a resumed call `usage` is that call's own, while
 * `modelUsage` and `total_cost_usd` are session totals.
 */
export interface SessionReport {
  /** `modelUsage` summed: input includes cache reads and writes. */
  usage: TokenUsage;
  /** `total_cost_usd` as reported: the session's running total. */
  costUsd?: number;
}

export interface DifferencedUsage {
  /** This call's usage. */
  usage: TokenUsage | undefined;
  /** The previous session totals were subtracted from the current ones. */
  differenced: boolean;
  /** The figures may understate what the call used: no source gave them. */
  lowerBound: boolean;
  /** This call's cost: the session's cost now minus the previous one. */
  costUsd?: number;
}

const COUNTS = [
  "inputTokens",
  "outputTokens",
  "cachedTokens",
  "cacheWriteTokens",
] as const;

/**
 * This call's usage on a resumed Claude Code session: the session totals now
 * (`modelUsage`) minus the totals stored from the previous call, which counts
 * what `usage` leaves out (a side call the CLI makes per invocation) and a
 * subagent's tokens. It is never below `usage`, the call's own count, in any
 * field.
 *
 * - No `modelUsage` now or before (an older CLI, or the first call): `usage`
 *   as it is, never subtracted.
 * - A session total that fell (the CLI did not carry totals over): `usage`.
 * - Neither `usage` nor session totals: nothing to report, a lower bound.
 * - The cost is the session's cost now minus the previous one, when both are
 *   known and the cost did not fall.
 */
export function differenceUsage(
  /** The call's own `usage`, when the result has it. */
  usage: TokenUsage | undefined,
  prior: SessionReport | undefined,
  now: SessionReport | undefined,
): DifferencedUsage {
  const costUsd =
    now?.costUsd !== undefined &&
    prior?.costUsd !== undefined &&
    now.costUsd >= prior.costUsd
      ? now.costUsd - prior.costUsd
      : undefined;
  const withCost = (
    r: Omit<DifferencedUsage, "costUsd">,
  ): DifferencedUsage => ({
    ...r,
    ...(costUsd === undefined ? {} : { costUsd }),
  });
  const grown =
    prior && now && COUNTS.every((key) => now.usage[key] >= prior.usage[key]);
  if (!prior || !now || !grown)
    return withCost({
      usage,
      differenced: false,
      lowerBound: usage === undefined,
    });
  const diff: TokenUsage = {
    inputTokens: now.usage.inputTokens - prior.usage.inputTokens,
    outputTokens: now.usage.outputTokens - prior.usage.outputTokens,
    cachedTokens: now.usage.cachedTokens - prior.usage.cachedTokens,
    cacheWriteTokens: now.usage.cacheWriteTokens - prior.usage.cacheWriteTokens,
  };
  const clamped: TokenUsage = usage
    ? {
        inputTokens: Math.max(diff.inputTokens, usage.inputTokens),
        outputTokens: Math.max(diff.outputTokens, usage.outputTokens),
        cachedTokens: Math.max(diff.cachedTokens, usage.cachedTokens),
        cacheWriteTokens: Math.max(
          diff.cacheWriteTokens,
          usage.cacheWriteTokens,
        ),
      }
    : diff;
  // Clamping one field up can leave the cache subsets above the input.
  if (clamped.cachedTokens + clamped.cacheWriteTokens > clamped.inputTokens)
    return withCost({
      usage: usage ?? diff,
      differenced: false,
      lowerBound: usage === undefined,
    });
  return withCost({ usage: clamped, differenced: true, lowerBound: false });
}
