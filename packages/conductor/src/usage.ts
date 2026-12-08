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

/** What a CLI reported for a session on its last call, kept to difference the next one against. */
export interface SessionReport {
  /** As reported, unadjusted: the whole session so far once a call has resumed it. */
  usage: TokenUsage;
  /** The CLI's running USD estimate for the session, when it reports one. */
  costUsd?: number;
}

export interface DifferencedUsage {
  /** This call's own usage. */
  usage: TokenUsage;
  /** The prior report was subtracted. */
  differenced: boolean;
  /** The figures may understate what the call used. */
  lowerBound: boolean;
}

const COST_EPSILON = 1e-9;
const near = (a: number, b: number) =>
  Math.abs(a - b) <= Math.max(1, 0.02 * Math.max(a, b));

/**
 * Whether `usage` is the session's running total, judged against the session
 * total the result's `modelUsage` carries (documented to include a resumed
 * session's earlier spend and subagents): true when they match, false when the
 * total is `usage` plus the earlier report, undefined when neither fits (a
 * subagent's tokens, say).
 */
function usageIsCumulative(
  now: TokenUsage,
  prior: TokenUsage,
  session: TokenUsage,
): boolean | undefined {
  if (
    near(now.outputTokens, session.outputTokens) &&
    near(now.inputTokens, session.inputTokens)
  )
    return true;
  if (
    near(session.outputTokens, now.outputTokens + prior.outputTokens) &&
    near(session.inputTokens, now.inputTokens + prior.inputTokens)
  )
    return false;
  return undefined;
}

/**
 * This call's usage from what a resumed Claude Code run reported. The docs say
 * a resumed run's cost and `modelUsage` cover the whole conversation, earlier
 * runs included, and are silent on whether `usage` does, so this decides, and
 * says when it is guessing.
 *
 * - The cost fell: the CLI did not carry totals over (versions before 2.1.277
 *   started at zero), so the counts are this call's own.
 * - `modelUsage`'s total (`session`) is given and settles it: `usage` equal to
 *   it is cumulative, so the previous report is subtracted; `usage` plus the
 *   previous report equal to it is per call, and is taken as it is. Either way
 *   the figure is exact.
 * - Otherwise: when every count is at least the previous one the report looks
 *   cumulative, so the previous report is subtracted. If the counts were per call
 *   after all this understates, so the result is marked a lower bound. (A cost that
 *   rose shows the CLI carries the session's cost over, not its token counts.)
 * - A count fell without a cost to say otherwise: not cumulative, taken as it is.
 *   With a cost that rose the two disagree, and the result is marked.
 * - Subtracting would leave the cache subsets above the input: taken as it is,
 *   which overstates at worst.
 */
export function differenceUsage(
  now: TokenUsage,
  prior: SessionReport | undefined,
  cost?: number,
  /** `modelUsage` summed over models: the session's total as the CLI reports it. */
  session?: TokenUsage,
): DifferencedUsage {
  if (!prior) return { usage: now, differenced: false, lowerBound: false };
  const costRose =
    cost !== undefined && prior.costUsd !== undefined
      ? cost >= prior.costUsd - COST_EPSILON
      : undefined;
  if (costRose === false)
    return { usage: now, differenced: false, lowerBound: false };
  const cumulative = session
    ? usageIsCumulative(now, prior.usage, session)
    : undefined;
  if (cumulative === false)
    return { usage: now, differenced: false, lowerBound: false };
  const counts = [
    "inputTokens",
    "outputTokens",
    "cachedTokens",
    "cacheWriteTokens",
  ] as const;
  if (counts.some((key) => now[key] < prior.usage[key]))
    return { usage: now, differenced: false, lowerBound: costRose === true };
  const usage: TokenUsage = {
    inputTokens: now.inputTokens - prior.usage.inputTokens,
    outputTokens: now.outputTokens - prior.usage.outputTokens,
    cachedTokens: now.cachedTokens - prior.usage.cachedTokens,
    cacheWriteTokens: now.cacheWriteTokens - prior.usage.cacheWriteTokens,
  };
  if (usage.cachedTokens + usage.cacheWriteTokens > usage.inputTokens)
    return { usage: now, differenced: false, lowerBound: false };
  return {
    usage,
    differenced: true,
    // A rising cost shows the CLI carries the session's cost over, not that it
    // carries the token counts: only modelUsage can say that.
    lowerBound: cumulative !== true,
  };
}
