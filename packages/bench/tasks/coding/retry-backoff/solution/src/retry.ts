import type { RetryPolicy } from "./policy.js";

const idempotent = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);
const retryableStatus = new Set([502, 503, 504]);

export interface Outcome {
  status?: number;
  /** The request failed before any response arrived. */
  networkError?: boolean;
}

/** Whether a failed attempt may be retried, before counting attempts. */
export function shouldRetry(method: string, outcome: Outcome): boolean {
  if (outcome.status === 429) return true;
  if (!idempotent.has(method.toUpperCase())) return false;
  return (
    outcome.networkError === true || retryableStatus.has(outcome.status ?? 0)
  );
}

/** Milliseconds a Retry-After header asks for, in seconds or as an HTTP date. */
export function parseRetryAfter(
  value: string,
  now: number,
): number | undefined {
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, date - now);
}

/**
 * How long to wait before retry number `retry` (the first retry is 1).
 * A Retry-After header from the server replaces the computed delay.
 */
export function computeDelay(
  retry: number,
  policy: RetryPolicy,
  retryAfter?: string | null,
  now: number = Date.now(),
): number {
  if (!Number.isInteger(retry) || retry < 1)
    throw new RangeError("Retries count from 1");
  if (retryAfter) {
    const requested = parseRetryAfter(retryAfter, now);
    if (requested !== undefined) return Math.min(requested, policy.maxDelayMs);
  }
  const delay = Math.min(
    policy.maxDelayMs,
    policy.baseDelayMs * policy.factor ** (retry - 1),
  );
  return policy.jitter(delay);
}
