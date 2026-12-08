import { describe, expect, it, vi } from "vitest";
import { sha256 } from "./blobs.js";
import {
  buildPack,
  DEFAULT_MINIMAL_TOKENS,
  type EvidenceRecord,
  type GraphSignals,
  type PackSizeOptions,
} from "./index.js";

const chars = { count: (text: string) => text.length };

function source(path: string, text: string): EvidenceRecord {
  return {
    id: path,
    kind: "source",
    content: text,
    content_hash: sha256(text),
    blob_hash: null,
    source: {
      type: "file",
      path,
      start_line: 1,
      end_line: text.split("\n").length,
    },
    provenance: "observed",
    produced_by: "test",
    task_id: "size",
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
  };
}

const filler = (count: number) =>
  Array.from({ length: count }, (_, i) =>
    source(`src/module${i}.ts`, `export const value${i} = ${i};`),
  );
const ids = (pack: ReturnType<typeof buildPack>) =>
  pack.items.filter((item) => item.mode !== "omitted").map((item) => item.id);

describe("pack size", () => {
  const task = "Fix the cursor bug in order pagination";
  const relevant = [
    source("src/cursor.ts", "export function cursor() {}"),
    source("src/order.ts", "export function order() {}"),
  ];
  const candidates = [...filler(8), ...relevant];

  it("is unchanged by default: fill sends everything that fits and records no stop", () => {
    const base = { task, candidates, budget: 100_000, tokenCounter: chars };
    const plain = buildPack(base);
    expect(buildPack({ ...base, size: "fill" })).toEqual(plain);
    expect(plain.stop).toBeUndefined();
    expect(plain.items).toHaveLength(candidates.length);
  });

  it("treats the budget as a ceiling and stops below the relevance cutoff", () => {
    const pack = buildPack({
      task,
      candidates,
      budget: 100_000,
      tokenCounter: chars,
      size: "adaptive",
    });
    expect(ids(pack).sort()).toEqual(["src/cursor.ts", "src/order.ts"]);
    expect(pack.usedTokens).toBeLessThan(pack.budget / 100);
    expect(pack.stop).toMatchObject({
      mode: "adaptive",
      reason: "cutoff",
      kept: 2,
      dropped: 8,
    });
    expect(pack.stop!.threshold).toBeGreaterThanOrEqual(3);
    expect(pack.stop!.topScore).toBeGreaterThan(pack.stop!.threshold! - 1);
    expect(pack.omitted).toEqual([]);
  });

  it("stops at the first large score gap when relevance alone would keep going", () => {
    // Path matches score 6 per word: alpha_beta 12, alpha 6, the rest nothing.
    const knee = [
      source("src/alpha_beta.ts", "one"),
      source("src/alpha.ts", "two"),
      source("src/other.ts", "three"),
    ];
    const options = {
      task: "alpha beta",
      candidates: knee,
      budget: 1000,
      tokenCounter: chars,
    };
    const loose = { relCutoff: 0, minScore: 0 };
    const pack = buildPack({
      ...options,
      size: { mode: "adaptive", ...loose },
    });
    expect(ids(pack)).toEqual(["src/alpha_beta.ts"]);
    expect(pack.stop).toMatchObject({ reason: "knee", kept: 1, dropped: 2 });
    // A wider knee lets the second file through, then the cutoff-free tail ends it.
    const wide = buildPack({
      ...options,
      size: { mode: "adaptive", ...loose, kneeGap: 0.9 },
    });
    expect(ids(wide)).toEqual([
      "src/alpha_beta.ts",
      "src/alpha.ts",
      "src/other.ts",
    ]);
    expect(wide.stop!.reason).toBe("all");
  });

  it("returns a near-empty pack, sent as no pack, when nothing clears the cutoff", () => {
    const pack = buildPack({
      task: "Explain why the zebra crossing blinks",
      candidates: filler(6),
      budget: 100_000,
      tokenCounter: chars,
      size: "adaptive",
    });
    expect(pack.noop).toBe(true);
    expect(pack.noopReason).toBe("no_relevant");
    expect(pack.items).toEqual([]);
    expect(pack.stop).toMatchObject({ mode: "adaptive", kept: 0, dropped: 6 });
  });

  it("keeps pinned evidence when nothing else clears the cutoff", () => {
    const failing: EvidenceRecord = {
      ...source("test-output", "FAIL tests/zebra.test.ts"),
      kind: "test_result",
      source: {
        type: "command",
        command: "npm test",
        exit_code: 1,
      },
    };
    const pack = buildPack({
      task: "Explain the zebra crossing",
      candidates: [failing, ...filler(4)],
      budget: 100_000,
      tokenCounter: chars,
      size: "adaptive",
    });
    expect(pack.noop).toBe(false);
    expect(ids(pack)).toEqual(["test-output"]);
    expect(pack.stop).toMatchObject({ kept: 0, dropped: 4 });
  });

  it("still obeys the budget, and says the budget stopped it", () => {
    const many = Array.from({ length: 6 }, (_, i) =>
      source(
        `src/cursor_${i}.ts`,
        `export const cursor${i} = "${"x".repeat(60)}";`,
      ),
    );
    const pack = buildPack({
      task: "cursor",
      candidates: many,
      budget: 150,
      tokenCounter: chars,
      size: "adaptive",
    });
    expect(pack.usedTokens).toBeLessThanOrEqual(150);
    expect(pack.omitted.length).toBeGreaterThan(0);
    expect(pack.stop!.reason).toBe("budget");
  });

  it("rejects invalid size options", () => {
    const options = { task, candidates, budget: 100, tokenCounter: chars };
    const invalid: PackSizeOptions[] = [
      { mode: "adaptive", relCutoff: 2 },
      { mode: "adaptive", kneeGap: 0 },
      { mode: "minimal", minimalTokens: -1 },
      { mode: "minimal", minimalFiles: 0 },
      { mode: "huge" as "fill" },
    ];
    for (const size of invalid)
      expect(() => buildPack({ ...options, size })).toThrow(RangeError);
  });
});

describe("minimal pack size", () => {
  const files = ["a", "b", "c", "d"].map((name) =>
    source(`src/${name}.ts`, `export const ${name} = 1; // ${"x".repeat(60)}`),
  );
  const provider = (
    found: ReturnType<NonNullable<GraphSignals["localize"]>>,
  ): GraphSignals => ({
    resolveTaskFiles: () => [],
    distance: () => undefined,
    impacted: () => [],
    localize: vi.fn(() => found),
  });
  const localized = (...paths: string[]) => ({
    files: paths.map((file, i) => ({
      file,
      score: 10 - i,
      reasons: ["seed"],
    })),
    symbols: [],
    lines: [],
    stale: [],
  });
  const base = {
    task: "Explain the helpers",
    candidates: files,
    budget: 100_000,
    tokenCounter: chars,
    size: "minimal" as const,
  };

  it("keeps only the localized files, and asks for localization itself", () => {
    const graphSignals = provider(localized("src/c.ts", "src/a.ts"));
    const pack = buildPack({ ...base, graphSignals });
    expect(graphSignals.localize).toHaveBeenCalled();
    expect(ids(pack)).toEqual(["src/a.ts", "src/c.ts"]);
    expect(pack.stop).toMatchObject({
      mode: "minimal",
      reason: "minimal",
      source: "graph",
      kept: 2,
      dropped: 2,
    });
    expect(pack.localization?.status).toBe("applied");
  });

  it("caps the evidence at the minimal token budget, never the explicit larger one", () => {
    const pack = buildPack({
      ...base,
      size: { mode: "minimal", minimalTokens: 100 },
      graphSignals: provider(localized("src/a.ts", "src/b.ts", "src/c.ts")),
    });
    expect(pack.budget).toBe(100);
    expect(pack.usedTokens).toBeLessThanOrEqual(100);
    expect(pack.stop!.mode).toBe("minimal");
    expect(DEFAULT_MINIMAL_TOKENS).toBe(1500);
  });

  it("falls back to the best lexical matches without a graph", () => {
    const pack = buildPack({
      ...base,
      task: "Fix the b helper",
      candidates: [
        ...files.slice(0, 1),
        source("src/b.ts", "export const b = 2; // helper"),
        ...files.slice(2),
      ],
    });
    expect(ids(pack)).toEqual(["src/b.ts"]);
    expect(pack.stop).toMatchObject({ mode: "minimal", source: "lexical" });
    expect(pack.localization).toMatchObject({
      status: "fallback",
      reason: "no_graph",
    });
  });

  it("sends no pack when nothing is localized and nothing matches", () => {
    const pack = buildPack({
      ...base,
      task: "Explain the zebra crossing",
    });
    expect(pack.noop).toBe(true);
    expect(pack.noopReason).toBe("no_relevant");
  });
});
