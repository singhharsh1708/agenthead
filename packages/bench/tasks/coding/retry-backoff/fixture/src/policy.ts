export interface RetryPolicy {
  maxRetries: number;
  baseDelayMs: number;
  factor: number;
  maxDelayMs: number;
  /** Shortens a computed delay; it must never lengthen one. */
  jitter: (delayMs: number) => number;
}

/** Wait between half the delay and the whole delay. */
export function equalJitter(delayMs: number): number {
  return delayMs / 2 + Math.random() * (delayMs / 2);
}

export const defaultPolicy: Readonly<RetryPolicy> = Object.freeze({
  maxRetries: 5,
  baseDelayMs: 200,
  factor: 2,
  maxDelayMs: 5000,
  jitter: equalJitter,
});

export function resolvePolicy(
  overrides: Partial<RetryPolicy> = {},
): RetryPolicy {
  const policy = { ...defaultPolicy, ...overrides };
  if (!Number.isInteger(policy.maxRetries) || policy.maxRetries < 0)
    throw new RangeError("maxRetries must be a non-negative integer");
  if (policy.baseDelayMs < 0 || policy.maxDelayMs < policy.baseDelayMs)
    throw new RangeError("Delays must satisfy 0 <= baseDelayMs <= maxDelayMs");
  if (policy.factor < 1) throw new RangeError("factor must be at least 1");
  return policy;
}
