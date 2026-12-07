/**
 * Task-clustered bootstrap, the same method as bench-results/compare.mjs:
 * tasks are drawn with replacement and keep all their repeats, 20,000
 * resamples by default, a Mulberry32 generator seeded with 1, and type-7
 * percentiles. A resample whose statistic is undefined (no successes, say)
 * makes the interval unavailable; resamples are never dropped.
 */

export const BOOTSTRAP_RESAMPLES = 20_000;
export const BOOTSTRAP_SEED = 1;

/** Explicit unsigned 32-bit arithmetic, so results do not depend on the platform. */
export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = Math.imul(state ^ (state >>> 15), state | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 2 ** 32;
  };
}

/** Linear interpolation at (n - 1) * p of sorted values. */
export function quantile(sorted: readonly number[], p: number): number {
  const index = (sorted.length - 1) * p;
  const lower = Math.floor(index);
  const upper = Math.min(lower + 1, sorted.length - 1);
  return sorted[lower]! + (sorted[upper]! - sorted[lower]!) * (index - lower);
}

export interface BootstrapOptions {
  resamples?: number;
  seed?: number;
}

/**
 * 95% interval of `statistic` over resamples of whole tasks. `statistic` gets
 * the drawn tasks (with repeats inside each) and returns undefined when the
 * quantity does not exist for that sample; the interval is then null.
 */
export function clusteredBootstrap<T>(
  tasks: readonly T[],
  statistic: (sample: readonly T[]) => number | undefined,
  {
    resamples = BOOTSTRAP_RESAMPLES,
    seed = BOOTSTRAP_SEED,
  }: BootstrapOptions = {},
): [number, number] | null {
  if (tasks.length === 0) throw new RangeError("Need at least one task");
  if (!Number.isInteger(resamples) || resamples < 2)
    throw new RangeError("resamples must be an integer of at least 2");
  if (!Number.isInteger(seed) || seed < 0 || seed >= 2 ** 32)
    throw new RangeError("seed must be an unsigned 32-bit integer");
  const random = mulberry32(seed);
  const values: number[] = [];
  const sample: T[] = new Array<T>(tasks.length);
  for (let i = 0; i < resamples; i++) {
    for (let draw = 0; draw < tasks.length; draw++)
      sample[draw] = tasks[Math.floor(random() * tasks.length)]!;
    const value = statistic(sample);
    if (value === undefined || !Number.isFinite(value)) return null;
    values.push(value);
  }
  values.sort((a, b) => a - b);
  return [quantile(values, 0.025), quantile(values, 0.975)];
}
