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
