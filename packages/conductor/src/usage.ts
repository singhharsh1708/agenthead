import { createHash } from "node:crypto";
import type { CacheWriteTokensByTtl } from "@agenthead/core";

export interface TokenUsage {
  /** Total input, including cache reads and writes. */
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheWriteTokens: number;
  cacheWriteTokensByTtl?: CacheWriteTokensByTtl;
  uncachedInputTokens?: number;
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
  const creation = object(usage.cache_creation);
  const ttl = creation
    ? {
        "5m": tokens(creation, "ephemeral_5m_input_tokens", true),
        "1h": tokens(creation, "ephemeral_1h_input_tokens", true),
        unknown: 0,
      }
    : undefined;
  if (ttl) {
    ttl.unknown = cacheWriteTokens - ttl["5m"] - ttl["1h"];
    if (ttl.unknown < 0)
      throw new Error("Cache TTL counts exceed cache writes");
  }
  return {
    ...(ttl
      ? {
          cacheWriteTokensByTtl: ttl,
          uncachedInputTokens: count("input_tokens"),
        }
      : {}),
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
 * - Missing or falling session totals: `usage`, labelled a lower bound.
 * - Neither source: nothing to report, never an invented zero-input call.
 * - The cost is the session's cost now minus the previous one, when both are
 *   known and the cost did not fall.
 */
export function differenceUsage(
  /** The call's own `usage`, when the result has it. */
  usage: TokenUsage | undefined,
  prior: Partial<SessionReport> | undefined,
  now: Partial<SessionReport> | undefined,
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
    ...(r.usage === undefined || costUsd === undefined ? {} : { costUsd }),
  });
  const grown =
    prior?.usage &&
    now?.usage &&
    COUNTS.every((key) => now.usage![key] >= prior.usage![key]);
  if (
    !prior?.usage ||
    !now?.usage ||
    !grown ||
    (now.costUsd !== undefined &&
      prior.costUsd !== undefined &&
      now.costUsd < prior.costUsd)
  )
    return withCost({
      usage,
      differenced: false,
      lowerBound: true,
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
      lowerBound: true,
    });
  // The session totals may omit retention even when the call reports it.
  const beforeTtl = prior.usage.cacheWriteTokensByTtl;
  const nowTtl = now.usage.cacheWriteTokensByTtl;
  if (
    beforeTtl &&
    nowTtl &&
    ["5m", "1h", "unknown"].every(
      (key) =>
        nowTtl[key as keyof CacheWriteTokensByTtl] >=
        beforeTtl[key as keyof CacheWriteTokensByTtl],
    )
  ) {
    const ttl = {
      "5m": nowTtl["5m"] - beforeTtl["5m"],
      "1h": nowTtl["1h"] - beforeTtl["1h"],
      unknown: nowTtl.unknown - beforeTtl.unknown,
    };
    if (ttl["5m"] + ttl["1h"] + ttl.unknown === clamped.cacheWriteTokens)
      clamped.cacheWriteTokensByTtl = ttl;
  } else if (
    usage?.cacheWriteTokensByTtl &&
    usage.cacheWriteTokens <= clamped.cacheWriteTokens
  ) {
    clamped.cacheWriteTokensByTtl = {
      ...usage.cacheWriteTokensByTtl,
      unknown:
        usage.cacheWriteTokensByTtl.unknown +
        clamped.cacheWriteTokens -
        usage.cacheWriteTokens,
    };
  }
  if (
    now.usage.reasoningTokens !== undefined &&
    prior.usage.reasoningTokens !== undefined
  )
    clamped.reasoningTokens = Math.min(
      clamped.outputTokens,
      Math.max(
        0,
        now.usage.reasoningTokens - prior.usage.reasoningTokens,
        usage?.reasoningTokens ?? 0,
      ),
    );
  if (
    clamped.reasoningTokens === undefined &&
    usage?.reasoningTokens !== undefined
  )
    clamped.reasoningTokens = Math.min(
      clamped.outputTokens,
      usage.reasoningTokens,
    );
  if (clamped.inputTokens === 0)
    return withCost({ usage: undefined, differenced: true, lowerBound: true });
  return withCost({
    usage: clamped,
    differenced: true,
    lowerBound: COUNTS.some((key) => clamped[key] !== diff[key]),
  });
}

export interface PromptFingerprint {
  segments: { name: string; sha256: string; bytes: number }[];
  recordedAt: number;
  firstChangedSegment?: string;
  elapsedMs?: number;
  /** Local timing only; never an observed provider cache hit. */
  withinTtl?: { "5m": boolean; "1h": boolean };
}

/** Hash only the rendered segments we own; never persist their text. */
export function fingerprintPrompt(
  segments: readonly { name: string; text: string }[],
  prior?: PromptFingerprint,
  now = Date.now(),
): PromptFingerprint {
  const hashed = segments.map(({ name, text }) => ({
    name,
    sha256: createHash("sha256").update(text).digest("hex"),
    bytes: Buffer.byteLength(text),
  }));
  const changed = prior
    ? hashed.findIndex(
        (segment, i) =>
          segment.name !== prior.segments[i]?.name ||
          segment.sha256 !== prior.segments[i]?.sha256,
      )
    : -1;
  const elapsedMs = prior ? Math.max(0, now - prior.recordedAt) : undefined;
  return {
    segments: hashed,
    recordedAt: now,
    ...(prior && (changed >= 0 || hashed.length !== prior.segments.length)
      ? {
          firstChangedSegment:
            hashed[changed]?.name ?? prior.segments[hashed.length]!.name,
        }
      : {}),
    ...(elapsedMs === undefined
      ? {}
      : {
          elapsedMs,
          withinTtl: { "5m": elapsedMs < 300_000, "1h": elapsedMs < 3_600_000 },
        }),
  };
}
