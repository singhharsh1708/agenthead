import { describe, expect, it } from "vitest";
import { clusteredBootstrap, mulberry32, quantile } from "./stats.js";

describe("mulberry32", () => {
  it("is deterministic, uniform on [0, 1) and differs by seed", () => {
    const a = mulberry32(1);
    const b = mulberry32(1);
    const first = Array.from({ length: 5 }, () => a());
    expect(Array.from({ length: 5 }, () => b())).toEqual(first);
    expect(first.every((value) => value >= 0 && value < 1)).toBe(true);
    expect(Array.from({ length: 5 }, mulberry32(2))).not.toEqual(first);
  });

  it("matches the generator in bench-results/compare.mjs for seed 1", () => {
    // First draws of the same generator, taken from compare.mjs.
    const random = mulberry32(1);
    expect([random(), random(), random()]).toEqual([
      0.6270739405881613, 0.002735721180215478, 0.5274470399599522,
    ]);
  });
});

describe("quantile", () => {
  it("interpolates linearly at (n - 1) * p", () => {
    expect(quantile([10, 20, 30, 40], 0)).toBe(10);
    expect(quantile([10, 20, 30, 40], 1)).toBe(40);
    expect(quantile([10, 20, 30, 40], 0.5)).toBe(25);
    expect(quantile([10, 20, 30, 40], 0.025)).toBeCloseTo(10.75, 10);
  });
});

describe("clusteredBootstrap", () => {
  interface Side {
    successes: number;
    totalCost: number;
  }
  interface Pair {
    baseline: Side;
    agenthead: Side;
  }
  const pair = (bs: number, bc: number, as: number, ac: number): Pair => ({
    baseline: { successes: bs, totalCost: bc },
    agenthead: { successes: as, totalCost: ac },
  });
  // The cost-per-success change compare.mjs reports, as a statistic.
  const change = (sample: readonly Pair[]) => {
    const total = (side: "baseline" | "agenthead") =>
      sample.reduce(
        (sum, task) => ({
          successes: sum.successes + task[side].successes,
          totalCost: sum.totalCost + task[side].totalCost,
        }),
        { successes: 0, totalCost: 0 },
      );
    const b = total("baseline");
    const a = total("agenthead");
    if (!b.successes || !a.successes || !b.totalCost) return undefined;
    return (a.totalCost / a.successes / (b.totalCost / b.successes) - 1) * 100;
  };

  it("gives the interval compare.mjs gives for the same tasks, 20,000 resamples and seed 1", () => {
    const tasks = [
      pair(1, 0.5, 2, 0.4),
      pair(2, 0.6, 1, 0.3),
      pair(1, 0.9, 2, 0.7),
      pair(2, 0.2, 2, 0.25),
      pair(1, 0.35, 1, 0.3),
    ];
    // taskPairedBootstrap(tasks) in compare.mjs on these tasks.
    const [low, high] = clusteredBootstrap(tasks, change)!;
    expect(low).toBeCloseTo(-55.90828924162257, 9);
    expect(high).toBeCloseTo(-5.88235294117646, 9);
  });

  it("is unavailable, not silently shortened, when any resample has no success", () => {
    const tasks = [pair(0, 1, 1, 1), pair(1, 1, 1, 1), pair(1, 1, 0, 1)];
    expect(clusteredBootstrap(tasks, change)).toBeNull();
  });

  it("depends on the seed and on nothing else", () => {
    const tasks = Array.from({ length: 25 }, (_, i) => ({ n: (i + 1) ** 2 }));
    const mean = (s: readonly { n: number }[]) =>
      s.reduce((sum, t) => sum + t.n, 0) / s.length;
    const a = clusteredBootstrap(tasks, mean, { seed: 3 });
    expect(clusteredBootstrap(tasks, mean, { seed: 3 })).toEqual(a);
    expect(clusteredBootstrap(tasks, mean, { seed: 4 })).not.toEqual(a);
    const overall = mean(tasks);
    expect(a![0]).toBeLessThan(overall);
    expect(a![1]).toBeGreaterThan(overall);
  });

  it("rejects an empty task set and bad options", () => {
    expect(() => clusteredBootstrap([], () => 1)).toThrow("at least one task");
    expect(() => clusteredBootstrap([1], () => 1, { resamples: 1 })).toThrow();
    expect(() => clusteredBootstrap([1], () => 1, { seed: -1 })).toThrow();
  });
});
