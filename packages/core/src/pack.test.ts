import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sha256 } from "./blobs.js";
import {
  adaptiveBudget,
  approximateTokenCounter,
  tokenContentKind,
  buildPack,
  CompressorRegistry,
  DEFAULT_NOOP_BELOW_TOKENS,
  EvidenceStore,
  type EvidenceKind,
  type EvidenceRecord,
  type GraphSignals,
  type PackItem,
  policyFor,
  classifyTask,
  parsePackLayout,
} from "./index.js";
import { splitEdges } from "./layout.js";

const chars = { count: (text: string) => text.length };
const metadata = {
  source: { type: "command", command: "runner", exit_code: 0 },
  provenance: "observed",
  produced_by: "test",
  task_id: "packing",
} as const;

function record(
  id: string,
  text: string,
  overrides: Partial<EvidenceRecord> = {},
): EvidenceRecord {
  return {
    ...metadata,
    id,
    kind: "doc",
    content: text,
    content_hash: sha256(text),
    blob_hash: null,
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
    ...overrides,
  };
}

function included(items: PackItem[]) {
  return items.filter((item) => item.mode !== "omitted");
}

function source(path: string, text: string): EvidenceRecord {
  return record(path, text, {
    kind: "source",
    source: {
      type: "file",
      path,
      start_line: 1,
      end_line: text.split("\n").length,
    },
  });
}

describe("target-first selection", () => {
  it.each([
    ["Fix rate limits", "gatekeeper/limiter.py"],
    ["Fix CSV parsing", "src/csv/parser.ts"],
    ["Fix retry delays", "src/retries.ts"],
    ["Fix order pagination", "src/orderPagination.ts"],
    ["Fix token buckets", "src/token_bucket.py"],
  ])("stems task and path words and splits identifiers: %s", (task, path) => {
    const candidates = [
      source("src/other.ts", "unrelated"),
      source(path, "implementation"),
    ];
    const pack = buildPack({
      task,
      candidates,
      budget: 14,
      tokenCounter: chars,
    });
    expect(included(pack.items).map((item) => item.id)).toEqual([path]);
  });

  it("stems body words as well as paths", () => {
    const pack = buildPack({
      task: "limit",
      candidates: [record("a", "widgets"), record("z", "limiter")],
      budget: 7,
      tokenCounter: chars,
    });
    expect(included(pack.items).map((item) => item.id)).toEqual(["z"]);
  });

  it.each([
    ["order", "ordering"],
    ["filter", "filtering"],
    ["render", "rendered"],
    ["buffer", "buffering"],
    ["user", "users"],
    ["call", "called"],
    ["install", "installed"],
    ["pass", "passed"],
    ["fill", "filled"],
    ["poll", "polling"],
    ["refill", "refilled"],
    ["add", "added"],
    ["buzz", "buzzed"],
    ["stop", "stopped"],
    ["fix", "fixes"],
    ["tax", "taxes"],
    ["box", "boxes"],
    ["bus", "buses"],
    ["buzz", "buzzes"],
    ["pass", "passes"],
    ["case", "cases"],
    ["size", "sizes"],
    ["axe", "axes"],
    ["use", "uses"],
  ])("matches %s and %s in either direction in bodies and paths", (a, b) => {
    for (const [task, term] of [
      [a, b],
      [b, a],
    ] as const) {
      const bodyPack = buildPack({
        task,
        candidates: [record("a", "x".repeat(term.length)), record("z", term)],
        budget: term.length,
        tokenCounter: chars,
      });
      expect(included(bodyPack.items).map((item) => item.id)).toEqual(["z"]);
      const path = `src/${term}.ts`;
      const pathPack = buildPack({
        task,
        candidates: [
          source("src/other.ts", "details"),
          source(path, "details"),
        ],
        budget: 7,
        tokenCounter: chars,
      });
      expect(included(pathPack.items).map((item) => item.id)).toEqual([path]);
    }
  });

  it.each([
    ["time", "timer"],
    ["timer", "time"],
    ["file", "filer"],
    ["rate", "rater"],
    ["axes", "ax"],
    ["uses", "us"],
    ["taxes", "taxi"],
    ["fixes", "fixture"],
  ])("does not confuse %s with %s", (task, unrelated) => {
    const pack = buildPack({
      task,
      candidates: [
        record("a", unrelated.padEnd(8)),
        record("z", task.padEnd(8)),
      ],
      budget: 8,
      tokenCounter: chars,
    });
    expect(included(pack.items).map((item) => item.id)).toEqual(["z"]);
  });

  it("reserves room for two source files before a higher-ranked document", () => {
    const candidates = [
      source("src/a.ts", "cache"),
      source("src/b.ts", "cache"),
      record("guide", "cache", {
        source: {
          type: "file",
          path: "docs/cache.md",
          start_line: 1,
          end_line: 1,
        },
      }),
    ];
    const options = {
      task: "Fix cache",
      candidates,
      budget: 10,
      tokenCounter: chars,
    };
    const pack = buildPack(options);
    expect(included(pack.items).map((item) => item.id)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(pack.omitted.map((item) => item.id)).toEqual(["guide"]);
    expect(pack.pinnedOverflow).toBe(0);
    expect(
      buildPack({ ...options, candidates: [...candidates].reverse() }),
    ).toEqual(pack);
    // Pins still take precedence over reservations.
    const error = record("error", "boom!", { kind: "error" });
    const pinned = buildPack({
      ...options,
      candidates: [...candidates, error],
    });
    expect(pinned.items[0]?.id).toBe("error");
    expect(pinned.usedTokens).toBe(10);
  });

  it("keeps relevant deploy logs full before reserving unrelated source files", () => {
    const log = record(
      "deploy-log",
      "healthcheck timeout after deploy\n".repeat(90),
      {
        kind: "tool_output",
        source: {
          type: "command",
          command: "kubectl logs deploy/api",
          exit_code: 0,
        },
      },
    );
    const candidates = [
      source("src/widget.ts", "const widget = 1;\n".repeat(60)),
      source("src/palette.ts", "const palette = 2;\n".repeat(60)),
      log,
    ];
    const options = {
      task: "Explain why the deploy log shows a healthcheck timeout",
      candidates,
      budget: 1200,
    };
    const pack = buildPack(options);
    expect(pack.candidateTokens).toBeGreaterThan(pack.budget);
    expect(pack.items[0]).toMatchObject({
      id: log.id,
      mode: "full",
      text: log.content,
    });
    expect(pack.usedTokens).toBeLessThanOrEqual(pack.budget);
    expect(
      buildPack({ ...options, candidates: [...candidates].reverse() }),
    ).toEqual(pack);
  });

  it("reserves a graph-relevant source with no lexical overlap before a document", () => {
    const options = {
      task: "Explain cache",
      candidates: [
        source("src/helper.ts", "tools"),
        record("guide", "cache", {
          source: {
            type: "file",
            path: "docs/cache.md",
            start_line: 1,
            end_line: 1,
          },
        }),
      ],
      budget: 5,
      tokenCounter: chars,
    };
    expect(included(buildPack(options).items).map((item) => item.id)).toEqual([
      "guide",
    ]);
    const pack = buildPack({
      ...options,
      graphSignals: {
        resolveTaskFiles: () => ["src/entry.ts"],
        distance: (_, to) => (to === "src/helper.ts" ? 2 : undefined),
        impacted: () => [],
      },
    });
    expect(included(pack.items).map((item) => item.id)).toEqual([
      "src/helper.ts",
    ]);
  });

  it.each(["README.md", "package.json", "pkg/__init__.py"])(
    "keeps %s in input order when everything fits, regardless of relevance",
    (path) => {
      for (const text of ["cache expiry", "unrelated details"]) {
        const candidates = [
          source(path, text),
          record("other", "cache expiry"),
        ];
        const pack = buildPack({
          task: "Fix cache expiry",
          candidates,
          budget: 100,
          tokenCounter: chars,
        });
        expect(pack.items.map((item) => [item.id, item.mode])).toEqual(
          candidates.map((candidate) => [candidate.id, "full"]),
        );
        expect(pack.omitted).toEqual([]);
        expect(pack.usedTokens).toBe(
          candidates.reduce((sum, item) => sum + item.content!.length, 0),
        );
      }
      expect(
        buildPack({
          task: `Change ${path}`,
          candidates: [source(path, "cache expiry")],
          budget: 0,
        }).items[0]?.mode,
      ).toBe("full");
    },
  );

  it.each([
    [
      "Document the new --verbose flag in the usage section",
      "README.md",
      "Usage: tool --verbose",
    ],
    [
      "Upgrade lodash to 4.17.21",
      "package.json",
      '{ "dependencies": { "lodash": "4.17.20" } }',
    ],
  ])("honors a generous explicit budget: %s", (task, path, text) => {
    const pack = buildPack({
      task,
      candidates: [source(path, text)],
      budget: 10000,
    });
    expect(pack.items).toMatchObject([{ id: path, mode: "full", text }]);
    expect(pack.omitted).toEqual([]);
  });

  it.each(["README.md", "package.json", "pkg/__init__.py"])(
    "selects unrelated %s last but still uses remaining space for it",
    (path) => {
      const candidates = [
        source(path, "background"),
        record("z", "unrelated!"),
      ];
      const options = {
        task: "Explain cache",
        candidates,
        tokenCounter: chars,
        // Filler would win on score alone; demotion must take precedence.
        policy: { kindWeights: { source: 10, doc: 0 } },
      };
      const tight = buildPack({ ...options, budget: 10 });
      expect(included(tight.items).map((item) => item.id)).toEqual(["z"]);
      expect(tight.omitted.map((item) => item.id)).toEqual([path]);
      const spare = buildPack({
        ...options,
        candidates: [...candidates, record("large", "x".repeat(80))],
        budget: 20,
      });
      expect(included(spare.items).map((item) => item.id)).toEqual(["z", path]);
    },
  );

  it.each([
    ["cache", "README.md", "cache"],
    ["lodash", "package.json", "lodash"],
    ["cache", "pkg/__init__.py", "cache"],
    ["guide", "docs/guide/README.md", "notes"],
  ])(
    "counts body or path relevance for generic files: %s in %s",
    (task, path, text) => {
      const pack = buildPack({
        task,
        candidates: [record("a", "x".repeat(text.length)), source(path, text)],
        budget: text.length,
        tokenCounter: chars,
      });
      expect(included(pack.items).map((item) => item.id)).toEqual([path]);
    },
  );

  it.each([
    ["Explain installation", "README.md"],
    ["Update dependencies", "package.json"],
    ["Fix package exports", "pkg/__init__.py"],
  ])("keeps generic files for relevant work: %s", (task, path) => {
    expect(
      buildPack({ task, candidates: [source(path, "details")], budget: 100 })
        .items[0]?.mode,
    ).toBe("full");
  });

  it("keeps graph-relevant initializers ahead of filler in a tight budget", () => {
    const pack = buildPack({
      task: "Explain Widget",
      candidates: [record("a", "xxxxx"), source("pkg/__init__.py", "notes")],
      budget: 5,
      tokenCounter: chars,
      graphSignals: {
        resolveTaskFiles: () => ["pkg/__init__.py"],
        distance: (from, to) => (from.includes(to) ? 0 : undefined),
        impacted: () => [],
      },
    });
    expect(pack.items[0]).toMatchObject({
      id: "pkg/__init__.py",
      mode: "full",
    });
  });

  it("uses an injected syntax outline for an oversized secondary source", () => {
    const text = Array.from({ length: 80 }, (_, n) =>
      n === 40 ? "def release_reservation():" : `    value_${n} = ${n}`,
    ).join("\n");
    const pack = buildPack({
      // The task does not match this file, so it is secondary, not a reserved target.
      task: "Tidy logging",
      candidates: [source("inventory.py", text)],
      budget: 250,
      tokenCounter: chars,
      graphSignals: {
        resolveTaskFiles: () => [],
        distance: () => undefined,
        impacted: () => [],
        outline: () =>
          "[Tree-sitter outline; recover for full file]\n41: def release_reservation(): …",
      },
    });
    expect(pack.items[0]).toMatchObject({
      mode: "view",
      text: expect.stringContaining("def release_reservation():"),
    });
    expect(pack.items[0]).toMatchObject({
      text: expect.stringContaining("Tree-sitter outline"),
    });
    expect(pack.usedTokens).toBeLessThanOrEqual(250);
    expect(pack.pinnedOverflow).toBe(0);
  });

  it("keeps the excerpt for a reserved target even when an outline exists", () => {
    const text = Array.from({ length: 80 }, (_, n) =>
      n === 40 ? "def release_reservation():" : `    value_${n} = ${n}`,
    ).join("\n");
    for (const outline of [
      "[Tree-sitter outline]\n41: def release_reservation(): …",
      "x".repeat(400),
    ]) {
      const pack = buildPack({
        task: "Fix releasing reservations",
        candidates: [source("inventory.py", text)],
        budget: 250,
        tokenCounter: chars,
        graphSignals: {
          resolveTaskFiles: () => [],
          distance: () => undefined,
          impacted: () => [],
          outline: () => outline,
        },
      });
      expect(pack.items[0]).toMatchObject({
        mode: "view",
        text: expect.stringMatching(/^\[Source excerpt: lines/),
      });
      expect(pack.items[0]).toMatchObject({
        text: expect.stringContaining("def release_reservation():"),
      });
    }
  });

  it.each(["", "\n", "\n\n"])(
    "falls back to a reserved excerpt with accurate line counts (ending %j)",
    (ending) => {
      const lines = Array.from({ length: 80 }, (_, n) =>
        n === 40 ? "def release_reservation():" : `    value_${n} = ${n}`,
      );
      const text = lines.join("\n") + ending;
      const tokenCounter = {
        count: (view: string, kind?: string) => {
          expect(kind).toBe("code");
          return view.length;
        },
      };
      const candidate = source("inventory.py", text);
      const pack = buildPack({
        task: "Fix releasing reservations",
        candidates: [candidate],
        budget: 250,
        tokenCounter,
        // Excerpts keep target coverage even under an otherwise prohibitive ratio.
        policy: { minSavingsRatio: 1 },
      });
      expect(pack.items[0]).toMatchObject({
        mode: "view",
        text: expect.stringMatching(
          new RegExp(
            `^\\[Source excerpt: lines \\d+-\\d+ of ${80 + (ending === "\n\n" ? 1 : 0)};`,
          ),
        ),
        handle: `sha256:${sha256(text)}:0:${Buffer.byteLength(text)}`,
      });
      const item = pack.items[0]!;
      if (item.mode !== "view") throw new Error("Expected a source excerpt");
      expect(item.text).toContain("def release_reservation():");
      expect(item.tokens).toBe(item.text.length);
      expect(pack.usedTokens).toBeLessThanOrEqual(250);
      expect(pack.pinnedOverflow).toBe(0);
      const range = /lines (\d+)-(\d+)/.exec(item.text)!;
      expect(item.text.slice(item.text.indexOf("\n") + 1)).toBe(
        lines.slice(Number(range[1]) - 1, Number(range[2])).join("\n"),
      );
      // The minimum absolute savings still applies to excerpts.
      expect(
        buildPack({
          task: "Fix releasing reservations",
          candidates: [candidate],
          budget: 250,
          tokenCounter,
          policy: { minSavingsTokens: text.length },
        }).items[0]?.mode,
      ).toBe("omitted");
    },
  );

  it.each([24, 120, 300])(
    "chooses the smaller fitting compressor or outline view (outline length %s)",
    (length) => {
      const candidate = source("cache.ts", "cache implementation\n".repeat(80));
      const outline = "[Tree-sitter outline]".padEnd(length, ".");
      const { view } = new CompressorRegistry(
        {
          get: () => candidate,
          readRaw: () => {
            throw new Error("Inline evidence");
          },
          getOriginal: () => ({
            kind: candidate.kind,
            bytes: Buffer.from(candidate.content!),
            handle: `sha256:${candidate.content_hash}:0:${Buffer.byteLength(candidate.content!)}`,
          }),
        },
        chars,
      ).compress(candidate);
      expect(view.length).toBeGreaterThan(24);
      expect(view.length).toBeLessThan(120);
      const pack = buildPack({
        // A secondary file: the task does not match it.
        task: "Tidy logging",
        candidates: [candidate],
        budget: 200,
        tokenCounter: chars,
        graphSignals: {
          resolveTaskFiles: () => [],
          distance: () => undefined,
          impacted: () => [],
          outline: () => outline,
        },
      });
      expect(pack.items[0]).toMatchObject({
        mode: "view",
        text: length < view.length ? outline : view,
      });
      expect(pack.usedTokens).toBe(Math.min(view.length, length));
    },
  );

  it("fuzzes budgets, Unicode, pins, views, counters, outline failures and input permutations", () => {
    let seed = 63;
    const exercisedOutlines = new Set<number>();
    const random = (max: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % max;
    };
    for (let iteration = 0; iteration < 250; iteration++) {
      const candidates = Array.from({ length: 2 + random(8) }, (_, n) =>
        source(
          `src/limiter_${n}.ts`,
          Array.from(
            { length: 1 + random(20) },
            (_, line) =>
              `const limit_${line} = ${random(100)}; // café 🍎 ${"x".repeat(random(40))}`,
          ).join("\n"),
        ),
      );
      candidates.push(source("README.md", "limit modules overview"));
      candidates.push(source("package.json", '{ "private": true }'));
      if (random(2))
        candidates.push(
          record("error", "failure".repeat(1 + random(15)), { kind: "error" }),
        );
      const tokenCounter = [
        chars,
        approximateTokenCounter,
        {
          count: (text: string) =>
            text.length === 0 ? 0 : Math.ceil(Buffer.byteLength(text) / 2) + 3,
        },
      ][random(3)]!;
      const budget = random(700);
      const outlineMode = iteration % 4;
      const outline = () => {
        exercisedOutlines.add(outlineMode);
        if (outlineMode === 0) throw new Error("Outline provider failed");
        return outlineMode === 1 ? "" : undefined;
      };
      const options = {
        task: "Fix rate limits",
        candidates,
        budget,
        tokenCounter,
        ...(outlineMode === 3
          ? {}
          : {
              graphSignals: {
                resolveTaskFiles: () => [],
                distance: () => undefined,
                impacted: () => [],
                outline,
              },
            }),
      };
      const pack = buildPack(options);
      expect(pack).toEqual(buildPack({ ...options, graphSignals: undefined }));
      expect(pack.usedTokens).toBe(
        pack.items.reduce((sum, item) => sum + item.tokens, 0),
      );
      expect(pack.usedTokens).toBeLessThanOrEqual(budget + pack.pinnedOverflow);
      const pinned = candidates
        .filter((entry) => entry.kind === "error")
        .reduce(
          (sum, entry) =>
            sum + tokenCounter.count(entry.content!, tokenContentKind(entry)),
          0,
        );
      expect(pack.pinnedOverflow).toBe(Math.max(0, pinned - budget));
      expect(pack.items).toHaveLength(candidates.length);
      expect(new Set(pack.items.map((item) => item.id)).size).toBe(
        candidates.length,
      );
      for (const item of included(pack.items))
        expect(item.tokens).toBe(
          tokenCounter.count(
            item.text!,
            tokenContentKind(candidates.find((entry) => entry.id === item.id)!),
          ),
        );
      const reversed = buildPack({
        ...options,
        candidates: [...candidates].reverse(),
      });
      // A fitting pack preserves input order; tight packs use stable ranking.
      expect(reversed).toEqual(
        pack.candidateTokens <= budget
          ? {
              ...pack,
              items: [...pack.items].reverse(),
              positions: [...pack.positions]
                .reverse()
                .map((entry, position) => ({ ...entry, position })),
            }
          : pack,
      );
    }
    expect([...exercisedOutlines].sort()).toEqual([0, 1, 2]);
  });
});

describe("context pack", () => {
  it("leaves fitting items intact, in input order, without running compressors", () => {
    const spy = vi.spyOn(CompressorRegistry.prototype, "compress");
    try {
      const candidates = [
        record("later", "cache trace\n".repeat(50)),
        source("README.md", "unrelated overview"),
        record("first", "cache failed", { kind: "error" }),
      ];
      const before = structuredClone(candidates);
      const tokens = candidates.reduce(
        (sum, item) => sum + item.content!.length,
        0,
      );
      expect(
        buildPack({
          task: "Fix cache",
          candidates,
          budget: tokens,
          tokenCounter: chars,
        }),
      ).toEqual({
        outputStyle: "concise",
        items: candidates.map((item) => ({
          id: item.id,
          mode: "full",
          text: item.content,
          tokens: item.content!.length,
        })),
        usedTokens: tokens,
        omitted: [],
        // Every candidate is sent in full, so this is a pack, not a noop.
        noop: false,
        budget: tokens,
        candidateTokens: tokens,
        pinnedOverflow: 0,
        layout: "ranked",
        positions: candidates.map((item, position) => ({
          id: item.id,
          position,
          role: item.id === "first" ? "pinned" : "evidence",
        })),
      });
      expect(candidates).toEqual(before);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("handles an empty pack and uses the approximate counter by default", () => {
    expect(buildPack({ task: "", candidates: [], budget: 0 })).toEqual({
      outputStyle: "concise",
      items: [],
      usedTokens: 0,
      omitted: [],
      noop: false,
      budget: 0,
      candidateTokens: 0,
      pinnedOverflow: 0,
      layout: "ranked",
      positions: [],
    });
    const pack = buildPack({
      task: "",
      candidates: [record("a", "12345")],
      budget: 2,
    });
    expect(pack.items[0]?.tokens).toBe(approximateTokenCounter.count("12345"));
    expect(pack.items[0]?.mode).toBe("full");
  });

  it("pins decisions, errors, failing tests and named source files, but not docs", () => {
    const candidates = [
      record("decision", "Use cache expiry", { kind: "decision" }),
      record("error", "cache error", { kind: "error" }),
      record("test", "cache failed", {
        kind: "test_result",
        source: { type: "command", command: "tests", exit_code: 1 },
      }),
      record("source", "const expiry = 1;", {
        kind: "source",
        source: {
          type: "file",
          path: "src/cache.ts",
          start_line: 1,
          end_line: 1,
        },
      }),
      record("requirements", "Requirement: cache must expire"),
      record("other", "unrelated background"),
      record("unrelated-decision", "Use blue widgets", { kind: "decision" }),
      record("unrelated-requirement", "Requirement: widgets must be blue"),
    ];
    const pinnedTokens = candidates
      .slice(0, 4)
      .reduce((sum, item) => sum + item.content!.length, 0);
    const pack = buildPack({
      task: "Fix cache expiry in src/cache.ts",
      candidates,
      budget: pinnedTokens,
      tokenCounter: chars,
    });
    expect(
      pack.items
        .slice(0, 4)
        .map((item) => item.id)
        .sort(),
    ).toEqual(["decision", "error", "source", "test"]);
    expect(pack.items.slice(0, 4).every((item) => item.mode === "full")).toBe(
      true,
    );
    expect(pack.usedTokens).toBe(pinnedTokens);
    expect(pack.pinnedOverflow).toBe(0);
    expect(pack.omitted).toHaveLength(4);
  });

  it("reports pinned overflow and omits every unpinned item", () => {
    const candidate = record("error", "failure details\n".repeat(10), {
      kind: "error",
    });
    const pack = buildPack({
      task: "Fix failure",
      candidates: [record("other", "x"), candidate],
      budget: 5,
      tokenCounter: chars,
    });
    expect(pack.items[0]).toEqual({
      id: "error",
      mode: "full",
      text: candidate.content,
      tokens: candidate.content!.length,
    });
    expect(pack.pinnedOverflow).toBe(candidate.content!.length - 5);
    expect(pack.usedTokens).toBe(5 + pack.pinnedOverflow);
    expect(pack.omitted.map((item) => item.id)).toEqual(["other"]);
  });

  it.each([
    ["\u001b[31mFAIL cache.test.ts\u001b[0m", true],
    ["FAILED cache_test.py::test_cache", true],
    ["Tests: 1 failed, 3 passed", true],
    ["AssertionError: expected 1 to equal 2", true],
    ["not ok 1 - cache", true],
    ["# fail 1", true],
    ["Tests: 0 failed, 3 passed", false],
    ["3 passed", false],
  ])("recognizes test failures in %j", (text, pinned) => {
    const pack = buildPack({
      task: "cache",
      budget: 0,
      tokenCounter: chars,
      candidates: [record("test", text, { kind: "test_result" })],
    });
    expect(pack.items[0]?.mode).toBe(pinned ? "full" : "omitted");
    expect(pack.pinnedOverflow).toBe(pinned ? text.length : 0);
  });

  it.each(["src/cache.ts:12", "`cache.ts`", ".\\src\\cache.ts"])(
    "pins named files in %s without pinning a substring match",
    (name) => {
      const candidates = ["cache.ts", "cache.tsx", "other-cache.ts"].map(
        (file) =>
          record(file, "contents", {
            kind: "source",
            source: {
              type: "file",
              path: `src/${file}`,
              start_line: 1,
              end_line: 1,
            },
          }),
      );
      const pack = buildPack({ task: `Change ${name}`, candidates, budget: 0 });
      expect(included(pack.items).map((item) => item.id)).toEqual(["cache.ts"]);
    },
  );

  it("selects by lexical relevance before using the remaining space for lower-value views", () => {
    const important = record("important", "cache cache expiry");
    const background = record("background", "unrelated log entry\n".repeat(40));
    const pack = buildPack({
      task: "cache expiry",
      candidates: [background, important],
      budget: 70,
      tokenCounter: chars,
    });
    expect(pack.items.map((item) => item.mode)).toEqual(["full", "view"]);
    expect(pack.items[0]?.id).toBe("important");
    expect(pack.items[1]).toMatchObject({
      text: expect.stringContaining("×40"),
    });
    expect(pack.usedTokens).toBeLessThanOrEqual(70);
  });

  it("uses recency, duplicate penalties and policy kind weights", () => {
    const candidates = [
      record("duplicate", "same text"),
      record("original", "same text", { extracted_at: "2026-01-02T00:00:00Z" }),
      record("different", "other text"),
    ];
    const pack = buildPack({
      task: "",
      candidates,
      budget: 19,
      tokenCounter: chars,
    });
    expect(included(pack.items).map((item) => item.id)).toEqual([
      "original",
      "different",
    ]);
    expect(pack.omitted.map((item) => item.id)).toEqual(["duplicate"]);
    const kindPack = buildPack({
      task: "",
      budget: 4,
      tokenCounter: chars,
      candidates: [
        record("doc", "docs"),
        record("infer", "idea", { kind: "inference" }),
      ],
      policy: { kindWeights: { inference: 10 } },
    });
    expect(included(kindPack.items).map((item) => item.id)).toEqual(["infer"]);
  });

  it("adds optional graph distance and change impact without changing the fallback", () => {
    const candidates = ["a-unrelated", "y-dependent", "z-dependency"].map(
      (id) =>
        record(id, id.padEnd(60, "."), {
          kind: "source",
          source: {
            type: "file",
            path: `src/${id}.ts`,
            start_line: 1,
            end_line: 1,
          },
        }),
    );
    const graphSignals: GraphSignals = {
      resolveTaskFiles: vi.fn(() => ["src/entry.ts"]),
      distance(from, to) {
        if (from.includes(to)) return 0;
        if (from.includes("src/entry.ts") && to.endsWith("z-dependency.ts"))
          return 1;
        return undefined;
      },
      impacted: vi.fn(() => ["src/entry.ts", "src/y-dependent.ts"]),
    };
    const options = {
      task: "Explain execute",
      candidates,
      budget: 60,
      tokenCounter: chars,
    };
    const fallback = buildPack(options);
    expect(included(fallback.items).map((item) => item.id)).toEqual([
      "a-unrelated",
    ]);
    const dependency = buildPack({ ...options, graphSignals });
    expect(included(dependency.items).map((item) => item.id)).toEqual([
      "z-dependency",
    ]);
    expect(graphSignals.impacted).not.toHaveBeenCalled();
    expect(
      buildPack({
        ...options,
        graphSignals,
        candidates: [...candidates].reverse(),
      }),
    ).toEqual(dependency);

    const impactOnly = {
      ...graphSignals,
      distance: (from: readonly string[], to: string) =>
        from.includes(to) ? 0 : undefined,
    };
    const change = buildPack({
      ...options,
      task: "Refactor execute",
      graphSignals: impactOnly,
    });
    expect(included(change.items).map((item) => item.id)).toEqual([
      "y-dependent",
    ]);
    expect(impactOnly.impacted).toHaveBeenCalledWith(["src/entry.ts"]);
    expect(
      included(
        buildPack({
          ...options,
          graphSignals: impactOnly,
          changedFiles: ["src/entry.ts"],
        }).items,
      ).map((item) => item.id),
    ).toEqual(["y-dependent"]);

    const empty: GraphSignals = {
      resolveTaskFiles: () => [],
      distance: () => undefined,
      impacted: () => [],
    };
    expect(buildPack({ ...options, graphSignals: empty })).toEqual(fallback);
    expect(buildPack({ ...options, changedFiles: ["src/entry.ts"] })).toEqual(
      fallback,
    );
  });

  it("does not query the graph for a fitting pack", () => {
    const unexpected = () => {
      throw new Error("Graph should not be queried");
    };
    expect(
      buildPack({
        task: "Change code.ts",
        candidates: [record("a", "text")],
        budget: 10,
        graphSignals: {
          resolveTaskFiles: unexpected,
          distance: unexpected,
          impacted: unexpected,
        },
      }).items.map((item) => item.mode),
    ).toEqual(["full"]);
  });

  it.each([-1, 0.5, Infinity, NaN])(
    "falls back to no-graph scoring for invalid graph distance %s",
    (distance) => {
      const options = {
        task: "Change entry.ts",
        candidates: [
          record("a", "text", {
            source: {
              type: "file",
              path: "src/other.ts",
              start_line: 1,
              end_line: 1,
            },
          }),
        ],
        budget: 0,
      };
      expect(
        buildPack({
          ...options,
          graphSignals: {
            resolveTaskFiles: () => ["entry.ts"],
            distance: () => distance,
            impacted: () => [],
          },
        }),
      ).toEqual(buildPack(options));
    },
  );

  it.each(["resolveTaskFiles", "impacted", "distance", "impact distance"])(
    "discards all graph scores when %s throws",
    (failure) => {
      const candidates = ["a-unrelated", "z-dependency", "last"].map((id) =>
        record(id, id.padEnd(40, "."), {
          source: {
            type: "file",
            path: `src/${id}.ts`,
            start_line: 1,
            end_line: 1,
          },
        }),
      );
      const options = {
        task: "Refactor entry.ts",
        candidates,
        budget: 40,
        tokenCounter: chars,
      };
      const healthy: GraphSignals = {
        resolveTaskFiles: () => ["src/entry.ts"],
        impacted: () => ["src/z-dependency.ts"],
        distance: (from, to) =>
          from.includes(to)
            ? 0
            : to.endsWith("z-dependency.ts")
              ? 1
              : undefined,
      };
      expect(
        included(buildPack({ ...options, graphSignals: healthy }).items).map(
          (item) => item.id,
        ),
      ).toEqual(["z-dependency"]);
      const fail = () => {
        throw new Error("Graph provider failed");
      };
      const graphSignals: GraphSignals = {
        resolveTaskFiles:
          failure === "resolveTaskFiles" ? fail : healthy.resolveTaskFiles,
        impacted: failure === "impacted" ? fail : healthy.impacted,
        distance(from, to) {
          // Fail after a previous candidate has already earned graph points.
          if (
            to.endsWith("last.ts") &&
            ((failure === "distance" && from.includes("src/entry.ts")) ||
              (failure === "impact distance" &&
                from.includes("src/z-dependency.ts")))
          )
            fail();
          return healthy.distance(from, to);
        },
      };
      const fallback = buildPack(options);
      expect(included(fallback.items).map((item) => item.id)).toEqual([
        "a-unrelated",
      ]);
      for (const order of [candidates, [...candidates].reverse()])
        expect(
          buildPack({ ...options, candidates: order, graphSignals }),
        ).toEqual(fallback);
    },
  );

  it.each(["src", "lib", "index", "test", "tests", "dist", "log", "logs"])(
    "does not boost the common path word %s",
    (word) => {
      const pack = buildPack({
        task: `Explain ${word} caching`,
        candidates: [
          record("a-body", `${word} caching`),
          record("z-path", "unrelated", {
            source: {
              type: "file",
              path: `${word}/other.md`,
              start_line: 1,
              end_line: 1,
            },
          }),
        ],
        budget: 1,
        tokenCounter: { count: () => 1 },
      });
      expect(included(pack.items).map((item) => item.id)).toEqual(["a-body"]);
    },
  );

  it.each(["worker log", "logs/worker.log", "worker.log"])(
    "ranks file path matches above body-only matches for %s",
    (task) => {
      const candidates = [
        record("a-body", `${task} ${"x".repeat(80)}`, {
          extracted_at: "2026-01-02T00:00:00Z",
        }),
        record("z-path", "y".repeat(80), {
          source: {
            type: "file",
            path: "logs/worker.log",
            start_line: 1,
            end_line: 1,
          },
        }),
      ];
      const options = { task, candidates, budget: 100, tokenCounter: chars };
      const pack = buildPack(options);
      expect(included(pack.items).map((item) => item.id)).toEqual(["z-path"]);
      expect(
        buildPack({ ...options, candidates: [...candidates].reverse() }),
      ).toEqual(pack);
    },
  );

  it.each([
    ["question", "What is caching?", ["docs"]],
    ["bug_fix", "Fix caching", ["tests"]],
    ["feature", "Add caching", ["tests"]],
    ["architecture", "Design caching", ["docs"]],
    ["security_review", "Security review of caching", ["docs", "tests"]],
    ["learning", "Teach me caching", ["docs"]],
    ["refactor", "Refactor caching", ["tests"]],
  ] as const)(
    "derives kind weights from the real router's %s retention policy",
    (taskClass, task, expected) => {
      const candidates = [
        record("docs", "notes"),
        record("tests", "green", { kind: "test_result" }),
      ];
      const options = { task, candidates, budget: 5, tokenCounter: chars };
      expect(classifyTask(task).class).toBe(taskClass);
      const pack = buildPack(options);
      expect(pack).toEqual(
        buildPack({
          ...options,
          policy: { kindWeights: policyFor(taskClass).retention },
        }),
      );
      expect(included(pack.items).map((item) => item.id)).toEqual(expected);
    },
  );

  it("pins every evidence kind at full detail for security reviews despite pack overrides", () => {
    const kinds: EvidenceKind[] = [
      "source",
      "tool_output",
      "test_result",
      "doc",
      "decision",
      "error",
      "inference",
    ];
    const candidates = kinds.map((kind) =>
      record(kind, `${kind} background line\n`.repeat(40), { kind }),
    );
    const budget = 5;
    const spy = vi.spyOn(CompressorRegistry.prototype, "compress");
    try {
      const pack = buildPack({
        task: "Security review of caching",
        candidates,
        budget,
        tokenCounter: chars,
        policy: {
          kindWeights: Object.fromEntries(kinds.map((kind) => [kind, 0])),
          minSavingsTokens: 0,
          minSavingsRatio: 0,
        },
      });
      for (const candidate of candidates) {
        expect(pack.items.find((item) => item.id === candidate.id)).toEqual({
          id: candidate.id,
          mode: "full",
          text: candidate.content,
          tokens: candidate.content!.length,
        });
      }
      const total = candidates.reduce(
        (sum, candidate) => sum + candidate.content!.length,
        0,
      );
      expect(pack.items).toHaveLength(candidates.length);
      expect(pack.usedTokens).toBe(total);
      expect(pack.pinnedOverflow).toBe(total - budget);
      expect(pack.omitted).toEqual([]);
      expect(pack.noop).toBe(false);
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it("keeps pinned evidence first and puts the next most important items at both ends", () => {
    const candidates = [
      record("pinned", "failure", { kind: "error" }),
      ...["a", "b", "c", "d", "e"].map((id) => record(id, `${id}...`)),
      record("z", "cannot fit"),
    ];
    const pack = buildPack({
      task: "",
      candidates,
      budget: 27,
      tokenCounter: chars,
    });
    expect(pack.items.map((item) => item.id)).toEqual([
      "pinned",
      "a",
      "c",
      "e",
      "z",
      "d",
      "b",
    ]);
    expect(pack.omitted.map((item) => item.id)).toEqual(["z"]);
  });

  it("skips views whose savings are too small or below the configured ratio", () => {
    const candidate = record("short", "a line\na line\n");
    const pack = buildPack({
      task: "",
      candidates: [candidate],
      budget: 13,
      tokenCounter: chars,
    });
    expect(pack.items[0]?.mode).toBe("omitted");
    expect(
      buildPack({
        task: "",
        candidates: [candidate],
        budget: 13,
        tokenCounter: chars,
        policy: { minSavingsTokens: 1, minSavingsRatio: 0 },
      }).items[0]?.mode,
    ).toBe("view");
    expect(
      buildPack({
        task: "",
        candidates: [candidate],
        budget: 13,
        tokenCounter: chars,
        policy: { minSavingsTokens: 1, minSavingsRatio: 0.9 },
      }).items[0]?.mode,
    ).toBe("omitted");
    expect(
      buildPack({
        task: "",
        candidates: [candidate],
        budget: 14,
        tokenCounter: chars,
      }).items[0]?.mode,
    ).toBe("full");
  });

  it("issues content-addressed byte handles for omitted inline evidence", () => {
    const text = "Résumé 🍎";
    const pack = buildPack({
      task: "",
      candidates: [record("utf8", text)],
      budget: 0,
    });
    expect(pack.omitted).toEqual([
      {
        id: "utf8",
        mode: "omitted",
        tokens: 0,
        handle: `sha256:${sha256(text)}:0:${Buffer.byteLength(text)}`,
      },
    ]);
    expect(pack.items).toEqual(pack.omitted);
    expect(pack.usedTokens).toBe(0);
  });

  it("never exceeds any budget except for reported pinned overflow", () => {
    const candidates = [
      record("error", "failure", { kind: "error" }),
      record("long", "a long repeated line\n".repeat(20)),
      record("small", "short"),
      record("empty", ""),
    ];
    for (let budget = 0; budget <= 450; budget++) {
      const pack = buildPack({
        task: "",
        candidates,
        budget,
        tokenCounter: chars,
      });
      expect(pack.usedTokens).toBe(
        pack.items.reduce((sum, item) => sum + item.tokens, 0),
      );
      expect(pack.usedTokens).toBeLessThanOrEqual(budget + pack.pinnedOverflow);
      expect(pack.pinnedOverflow).toBe(Math.max(0, 7 - budget));
      for (const item of included(pack.items))
        expect(item.tokens).toBe(item.text!.length);
      expect(pack.items).toHaveLength(candidates.length);
      expect(pack.omitted).toEqual(
        pack.items.filter((item) => item.mode === "omitted"),
      );
    }
  });

  it("is deterministic across input permutations, clocks, invalid dates and tied scores", () => {
    const candidates = [
      record("b", "text"),
      record("a", "text"),
      record("invalid", "other", { extracted_at: "invalid" }),
      record("stale", "fresh", { stale: true }),
    ];
    const before = structuredClone(candidates);
    const options = { task: "", candidates, budget: 8, tokenCounter: chars };
    const pack = buildPack(options);
    const now = vi.spyOn(Date, "now").mockReturnValue(0);
    try {
      expect(buildPack(options)).toEqual(pack);
      expect(
        buildPack({ ...options, candidates: [...candidates].reverse() }),
      ).toEqual(pack);
      expect(candidates).toEqual(before);
    } finally {
      now.mockRestore();
    }
  });

  it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])(
    "rejects invalid budget %s",
    (budget) => {
      expect(() => buildPack({ task: "", candidates: [], budget })).toThrow(
        RangeError,
      );
    },
  );

  it("rejects invalid counters, policies and duplicate IDs", () => {
    const options = { task: "", candidates: [record("a", "text")], budget: 1 };
    for (const count of [-1, 0.5, NaN, Infinity]) {
      expect(() =>
        buildPack({ ...options, tokenCounter: { count: () => count } }),
      ).toThrow(RangeError);
    }
    expect(() =>
      buildPack({ ...options, policy: { minSavingsRatio: 2 } }),
    ).toThrow(RangeError);
    expect(() =>
      buildPack({ ...options, policy: { kindWeights: { doc: NaN } } }),
    ).toThrow(RangeError);
    expect(() =>
      buildPack({
        ...options,
        candidates: [options.candidates[0]!, options.candidates[0]!],
      }),
    ).toThrow("Duplicate evidence id");
  });
});

describe("noop decision and adaptive budget", () => {
  const file = (id: string, text: string) =>
    record(id, text, {
      kind: "source",
      source: { type: "file", path: `src/${id}`, start_line: 1, end_line: 1 },
    });

  it("sizes the adaptive budget at one token in twenty, from 1,000 to 4,000", () => {
    expect(
      [0, 6_000, 20_000, 20_001, 40_000, 80_000, 1_000_000].map(adaptiveBudget),
    ).toEqual([1_000, 1_000, 1_000, 1_001, 2_000, 4_000, 4_000]);
    for (const tokens of [-1, 0.5, NaN, Infinity])
      expect(() => adaptiveBudget(tokens)).toThrow(RangeError);
  });

  it("sends no pack for files under the threshold, without compressing them", () => {
    const spy = vi.spyOn(CompressorRegistry.prototype, "compress");
    try {
      const candidates = [
        file("a.ts", "a".repeat(3_000)),
        file("b.ts", "b".repeat(2_999)),
      ];
      expect(DEFAULT_NOOP_BELOW_TOKENS).toBe(6_000);
      expect(
        buildPack({ task: "Fix the parser", candidates, tokenCounter: chars }),
      ).toEqual({
        outputStyle: "concise",
        items: [],
        usedTokens: 0,
        omitted: [],
        noop: true,
        noopReason: "small",
        budget: 1_000,
        candidateTokens: 5_999,
        pinnedOverflow: 0,
        layout: "ranked",
        positions: [],
      });
      expect(spy).not.toHaveBeenCalled();
      // At the threshold, AgentHead packs within the adaptive budget.
      const pack = buildPack({
        task: "Fix the parser",
        candidates: [...candidates, file("c.ts", "c")],
        tokenCounter: chars,
      });
      expect(pack).toMatchObject({
        noop: false,
        budget: 1_000,
        candidateTokens: 6_000,
      });
      expect(pack).not.toHaveProperty("noopReason");
      expect(pack.usedTokens).toBeLessThanOrEqual(1_000);
      expect(pack.omitted.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("takes the threshold from the policy, and applies it to an explicit budget only when asked", () => {
    const candidates = [file("a.ts", "a".repeat(500))];
    const options = { task: "", candidates, tokenCounter: chars };
    // An explicit budget keeps the earlier behaviour by default.
    expect(buildPack({ ...options, budget: 100 }).noop).toBe(false);
    expect(
      buildPack({ ...options, budget: 100, policy: { noopBelowTokens: 501 } }),
    ).toMatchObject({ noop: true, noopReason: "small", budget: 100 });
    // A zero threshold turns the rule off: all 500 tokens fit in 1,000.
    expect(
      buildPack({ ...options, policy: { noopBelowTokens: 0 } }),
    ).toMatchObject({ noop: false, budget: 1_000, usedTokens: 500 });
    expect(
      buildPack({ ...options, policy: { noopBelowTokens: 500 } }).noop,
    ).toBe(false);
  });

  it.each([
    ["a pinned error", record("error", "TypeError: boom", { kind: "error" })],
    ["command output", record("output", "build ok", { kind: "tool_output" })],
  ])(
    "packs small evidence with %s, which reaches the agent only through a pack",
    (_, other) => {
      const pack = buildPack({
        task: "Fix boom",
        candidates: [file("a.ts", "a".repeat(400)), other],
        tokenCounter: chars,
      });
      expect(pack).toMatchObject({ noop: false, budget: 1_000 });
      expect(pack.items.map((item) => [item.id, item.mode])).toEqual([
        ["a.ts", "full"],
        [other.id, "full"],
      ]);
    },
  );

  it("sends no pack when everything it would pin is a file the task names", () => {
    const candidates = [
      file("cache.ts", "c".repeat(2_000)),
      file("notes.md", "n".repeat(5_000)),
    ];
    const task = "Fix expiry in src/cache.ts";
    const options = { task, candidates, tokenCounter: chars };
    expect(buildPack(options)).toMatchObject({
      items: [],
      noop: true,
      noopReason: "named_files",
      budget: 1_000,
      candidateTokens: 7_000,
    });
    // A task that names no candidate pins nothing, so it gets a pack.
    expect(buildPack({ ...options, task: "Fix cache expiry" }).noop).toBe(
      false,
    );
    // Command output reaches the agent only through a pack, so even unpinned
    // output (here a failing `npm test` log) keeps the pack.
    const output = record("output", "o".repeat(22_000), {
      kind: "tool_output",
      source: { type: "command", command: "npm test", exit_code: 1 },
    });
    const withOutput = buildPack({
      ...options,
      candidates: [...candidates, output],
    });
    expect(withOutput.noop).toBe(false);
    expect(withOutput.items.some((item) => item.id === output.id)).toBe(true);
    // A pinned error keeps the pack, but a document with requirements does not.
    const error = record("error", "TypeError: expiry", { kind: "error" });
    expect(
      buildPack({ ...options, candidates: [...candidates, error] }).noop,
    ).toBe(false);
    const rules = record("rules", "Cache expiry must follow the TTL.", {
      source: {
        type: "file",
        path: "docs/rules.md",
        start_line: 1,
        end_line: 1,
      },
    });
    expect(
      buildPack({ ...options, candidates: [...candidates, rules] }).noop,
    ).toBe(true);
    expect(
      buildPack({ ...options, policy: { noopNamedFiles: false } }).noop,
    ).toBe(false);
    expect(buildPack({ ...options, budget: 1_000 }).noop).toBe(false);
    expect(
      buildPack({ ...options, budget: 1_000, policy: { noopNamedFiles: true } })
        .noopReason,
    ).toBe("named_files");
  });

  it("packs a large candidate set within the adaptive budget unless one is given", () => {
    const candidates = Array.from({ length: 30 }, (_, n) =>
      file(`module-${n}.ts`, `export const value${n} = ${n};\n`.padEnd(1_000)),
    );
    const options = {
      task: "Explain module 7",
      candidates,
      tokenCounter: chars,
    };
    const pack = buildPack(options);
    expect(pack).toMatchObject({
      noop: false,
      budget: 1_500,
      candidateTokens: 30_000,
      pinnedOverflow: 0,
    });
    expect(pack.usedTokens).toBeLessThanOrEqual(1_500);
    expect(pack.omitted.length).toBeGreaterThan(0);
    const explicit = buildPack({ ...options, budget: 5_000 });
    expect(explicit.budget).toBe(5_000);
    expect(explicit.usedTokens).toBeGreaterThan(1_500);
  });

  it.each([
    { noopBelowTokens: -1 },
    { noopBelowTokens: 0.5 },
    { noopBelowTokens: NaN },
    { noopNamedFiles: "yes" as unknown as boolean },
  ])("rejects the noop policy %o", (policy) => {
    expect(() =>
      buildPack({ task: "", candidates: [record("a", "text")], policy }),
    ).toThrow("Invalid pack policy");
  });
});

describe("edit context", () => {
  const task = "Fix src/cache.ts";
  const location = {
    type: "file",
    path: "src/cache.ts",
    start_line: 41,
    end_line: 43,
  } as const;
  const candidates = [
    record("notes", "background"),
    record("implementation", "return cached;", {
      kind: "source",
      source: location,
    }),
    record("error", "cache error", { kind: "error" }),
    record("passed", "2 passed", { kind: "test_result" }),
    record("failure", "FAIL cache\nExpected 3, received 2", {
      kind: "test_result",
    }),
  ];

  it.each([0, 10_000])(
    "leads with failures and exact source ranges at budget %i",
    (budget) => {
      const before = structuredClone(candidates);
      const options = { task, candidates, budget, tokenCounter: chars };
      const pack = buildPack({ ...options, includeEditContext: true });
      expect(pack.items.slice(0, 2)).toEqual([
        {
          id: "failure",
          mode: "full",
          text: candidates[4]!.content,
          tokens: candidates[4]!.content!.length,
        },
        {
          id: "implementation",
          mode: "full",
          text: "return cached;",
          tokens: 14,
          source: location,
        },
      ]);
      const baseline = buildPack(options);
      expect(pack.usedTokens).toBe(baseline.usedTokens);
      expect(pack.pinnedOverflow).toBe(baseline.pinnedOverflow);
      expect(pack.omitted).toEqual(baseline.omitted);
      expect(new Set(pack.items.map((item) => item.id)).size).toBe(
        candidates.length,
      );
      expect(candidates).toEqual(before);
      const implementation = pack.items[1]!;
      if (implementation.mode !== "full" || !implementation.source)
        throw new Error("missing source");
      implementation.source.start_line = 1;
      expect(candidates[1]!.source).toEqual(location);
    },
  );

  it("preserves fitting input order and omits edit metadata unless requested", () => {
    const options = { task, candidates, budget: 10_000 };
    const pack = buildPack(options);
    expect(pack.items.map((item) => item.id)).toEqual(
      candidates.map((item) => item.id),
    );
    for (const item of pack.items) expect(item).not.toHaveProperty("source");
    expect(buildPack({ ...options, includeEditContext: false })).toEqual(pack);
  });

  it("does not invent line ranges or promote unpinned source files and passing tests", () => {
    const pack = buildPack({
      task: "Fix cache",
      candidates: [
        source("src/other.ts", "return cached;"),
        record("passed", "3 passed", { kind: "test_result" }),
        record("failure", "FAIL cache at src/cache.ts:20", {
          kind: "test_result",
        }),
      ],
      budget: 10_000,
      includeEditContext: true,
    });
    expect(pack.items.map((item) => item.id)).toEqual([
      "failure",
      "src/other.ts",
      "passed",
    ]);
    for (const item of pack.items) expect(item).not.toHaveProperty("source");
  });

  it("preserves noop behavior even when edit context is requested", () => {
    const options = { task, candidates: [candidates[1]!] };
    expect(buildPack({ ...options, includeEditContext: true })).toEqual(
      buildPack(options),
    );
    expect(buildPack(options).noop).toBe(true);
  });

  it.each([
    ["What is the cache?", "concise"],
    ["Fix the cache", "concise"],
    ["Add a cache", "concise"],
    ["Refactor the cache", "concise"],
    ["Security review of the cache", "detailed"],
    ["Design the cache architecture", "detailed"],
    ["Teach me caching", "detailed"],
  ])("exposes the router's output style for %s", (text, style) => {
    for (const budget of [undefined, 0, 10_000]) {
      expect(
        buildPack({
          task: text,
          candidates: [source("src/cache.ts", "cache")],
          budget,
        }).outputStyle,
      ).toBe(style);
    }
  });
});

describe("stored context packs", () => {
  let project: string;
  let store: EvidenceStore;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "agenthead-pack-"));
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  });

  it("uses registry views and durable handles for both views and omissions", () => {
    const repeated = "a long background message\n".repeat(40);
    const view = store.put({
      ...metadata,
      id: "a",
      kind: "tool_output",
      raw: Buffer.from(repeated),
    });
    const omitted = store.put({
      ...metadata,
      id: "b",
      kind: "doc",
      content: "unique context that will not fit".repeat(20),
    });
    const result = new CompressorRegistry(store, chars).compress(view);
    const pack = buildPack({
      task: "",
      candidates: [omitted, view],
      budget: result.view.length,
      store,
      tokenCounter: chars,
    });
    expect(included(pack.items)).toEqual([
      {
        id: "a",
        mode: "view",
        text: result.view,
        handle: result.handle,
        tokens: result.view.length,
      },
    ]);
    expect(pack.omitted.map((item) => item.id)).toEqual(["b"]);
    store.close();
    store = new EvidenceStore(project);
    for (const item of pack.items) {
      if (item.mode !== "full")
        expect(store.recover(item.handle).toString()).toBe(
          item.id === "a" ? repeated : omitted.content,
        );
    }
    expect(
      buildPack({
        task: "",
        candidates: [omitted, view],
        budget: result.view.length,
        store,
        tokenCounter: chars,
      }),
    ).toEqual(pack);
  });

  it("reads filtered store snapshots instead of caller edits and pins actual failures", () => {
    const failure = store.put({
      ...metadata,
      kind: "test_result",
      content: "FAIL cache\npassword=veryPrivateValue",
    });
    const raw = store.put({
      ...metadata,
      kind: "tool_output",
      raw: Buffer.from("password=veryPrivateValue"),
    });
    const pack = buildPack({
      task: "cache",
      candidates: [{ ...failure, kind: "doc", content: "password=leak" }, raw],
      budget: 0,
      store,
    });
    expect(pack.items[0]?.mode).toBe("full");
    expect(pack.items[0]).toMatchObject({
      text: expect.stringContaining("[REDACTED:credential]"),
    });
    expect(JSON.stringify(pack)).not.toMatch(/veryPrivateValue|password=leak/);
    expect(store.recover(pack.omitted[0]!.handle).toString()).toBe(
      "password=[REDACTED:credential]",
    );
  });

  it("keeps blob-backed source files full when named in the task", () => {
    writeFileSync(join(project, "code.ts"), "const x = 1;");
    const hash = store.archiveRaw(Buffer.from("const x = 1;"));
    const source = store.put({
      ...metadata,
      kind: "source",
      blob_hash: hash,
      source: { type: "file", path: "code.ts", start_line: 1, end_line: 1 },
    });
    const pack = buildPack({
      task: "Change code.ts",
      candidates: [source],
      budget: 0,
      store,
    });
    expect(pack.items[0]).toMatchObject({ mode: "full", text: "const x = 1;" });
    expect(pack.pinnedOverflow).toBeGreaterThan(0);
  });

  it("rejects unresolved blob evidence, missing records and non-text bytes", () => {
    const blob = store.put({
      ...metadata,
      kind: "tool_output",
      raw: Buffer.from([0xff]),
    });
    const options = { task: "", candidates: [blob], budget: 100 };
    expect(() => buildPack(options)).toThrow("requires a store");
    expect(() => buildPack({ ...options, store })).toThrow("UTF-8 text");
    expect(() =>
      buildPack({ ...options, candidates: [record("missing", "text")], store }),
    ).toThrow("does not exist");
  });
});

it.each(["requirement", "must", "shall", "acceptance criteria"])(
  "does not pin a document containing %s",
  (keyword) => {
    const doc = {
      ...source(
        "README.md",
        `The origin callback ${keyword} return false. ` +
          "Unicode café defaults preserve values. ".repeat(200),
      ),
      kind: "doc" as const,
    };
    const pack = buildPack({
      task: "When the origin callback returns false, answer 403",
      candidates: [doc],
      budget: 1500,
    });
    expect(pack.candidateTokens).toBeGreaterThan(1500);
    expect(pack.pinnedOverflow).toBe(0);
    expect(pack.usedTokens).toBeGreaterThan(0);
    expect(pack.usedTokens).toBeLessThanOrEqual(1500);
    expect(pack.items[0]).toMatchObject({
      mode: "view",
      handle: `sha256:${doc.content_hash}:0:${Buffer.byteLength(doc.content!)}`,
    });
  },
);

it("returns a bounded recoverable document excerpt when one prose line exceeds the budget", () => {
  const doc = record(
    "readme",
    "Unicode café defaults preserve values. ".repeat(140),
  );
  const pack = buildPack({
    task: "Explain the README",
    candidates: [doc],
    budget: 1000,
  });
  expect(pack.usedTokens).toBeGreaterThan(0);
  expect(pack.usedTokens).toBeLessThanOrEqual(1000);
  expect(pack.items[0]).toMatchObject({
    mode: "view",
    handle: expect.stringMatching(/^sha256:/),
  });
  expect(pack.items[0]!.mode !== "omitted" && pack.items[0]!.text).toContain(
    "Document excerpt",
  );
});

describe("graph localization option", () => {
  const candidates = ["a", "b", "c"].map((name) =>
    source(`src/${name}.ts`, `export const ${name} = 1; // ${"x".repeat(60)}`),
  );
  const base = {
    task: "Explain the helpers",
    candidates,
    budget: 170,
    tokenCounter: chars,
  };
  const provider = (localize: GraphSignals["localize"]): GraphSignals => ({
    resolveTaskFiles: () => [],
    distance: () => undefined,
    impacted: () => [],
    localize,
  });
  const found = (...files: [string, number][]) => ({
    files: files.map(([file, score]) => ({ file, score, reasons: ["seed"] })),
    symbols: [],
    lines: [],
    stale: [],
  });

  it("is off by default: the provider is not asked and nothing is reported", () => {
    const localize = vi.fn(() => found(["src/c.ts", 1]));
    const pack = buildPack({ ...base, graphSignals: provider(localize) });
    expect(localize).not.toHaveBeenCalled();
    expect(pack.localization).toBeUndefined();
  });

  it("ranks candidates by their localization score and reports the result", () => {
    const localize = vi.fn(() => found(["src/c.ts", 2], ["./src/b.ts", 1]));
    const pack = buildPack({
      ...base,
      graphSignals: provider(localize),
      localize: "graph",
    });
    expect(localize).toHaveBeenCalledWith(
      "Explain the helpers",
      expect.objectContaining({ files: 8, symbols: 15 }),
    );
    expect(included(pack.items).map((item) => item.id)).toEqual([
      "src/c.ts",
      "src/b.ts",
    ]);
    expect(pack.localization).toMatchObject({
      mode: "graph",
      status: "applied",
      files: [{ file: "src/c.ts" }, { file: "./src/b.ts" }],
    });
  });

  it.each([
    ["no provider", undefined, "no_graph"],
    ["a provider without localize", provider(undefined), "unavailable"],
    ["nothing localized", provider(() => undefined), "unavailable"],
    ["no files", provider(() => found()), "unavailable"],
    [
      "a stale graph",
      provider(() => ({ ...found(), stale: ["src/a.ts"] })),
      "stale",
    ],
    [
      "a throwing provider",
      provider(() => {
        throw new Error("boom");
      }),
      "error",
    ],
    ["a bad score", provider(() => found(["src/c.ts", Number.NaN])), "error"],
  ] as const)(
    "falls back to graph-free ranking with %s",
    (_, signals, reason) => {
      const plain = buildPack({ ...base, graphSignals: signals });
      const pack = buildPack({
        ...base,
        graphSignals: signals,
        localize: "graph",
      });
      expect(pack.localization).toEqual({
        mode: "graph",
        status: "fallback",
        reason,
      });
      expect(pack.items).toEqual(plain.items);
      expect(pack.usedTokens).toBe(plain.usedTokens);
    },
  );
});

describe("pack layout", () => {
  // Importance follows task word matches, so the order is easy to read off.
  const words = ["alpha", "beta", "gamma", "delta", "epsilon"];
  const task = words.join(" ");
  const evidence = (ids: readonly string[]) =>
    ids.map((id, index) =>
      record(id, words.slice(0, words.length - index).join(" ")),
    );
  const ids = ["a1", "a2", "a3", "a4", "a5"];
  const candidates = [
    record("failing", "FAIL parser", { kind: "error" }),
    ...evidence(ids),
  ];
  const options = { task, candidates, tokenCounter: chars };

  it("alternates ranks across both ends and keeps pinned items first", () => {
    const whole = buildPack({ ...options, budget: 10_000, layout: "edges" });
    // Rank 1 leads, rank 2 closes, rank 3 is second and so on, so the weakest
    // meet in the middle.
    expect(whole.items.map((item) => item.id)).toEqual([
      "failing",
      "a1",
      "a3",
      "a5",
      "a4",
      "a2",
    ]);
    // Cut to 62 tokens, a2 and a4 no longer fit; the survivors alternate and
    // the omission placeholders sit between the two halves.
    const cut = buildPack({ ...options, budget: 62, layout: "edges" });
    expect(cut.items.map((item) => [item.id, item.mode])).toEqual([
      ["failing", "full"],
      ["a1", "full"],
      ["a5", "full"],
      ["a2", "omitted"],
      ["a4", "omitted"],
      ["a3", "full"],
    ]);
  });

  it("applies the edge order to a pack that fits whole, which ranked leaves in input order", () => {
    const reversed = [...candidates].reverse();
    const ranked = buildPack({
      ...options,
      candidates: reversed,
      budget: 10_000,
    });
    expect(ranked.items.map((item) => item.id)).toEqual(
      reversed.map((item) => item.id),
    );
    const edges = buildPack({
      ...options,
      candidates: reversed,
      budget: 10_000,
      layout: "edges",
    });
    expect(edges.items.map((item) => item.id)).toEqual([
      "failing",
      "a1",
      "a3",
      "a5",
      "a4",
      "a2",
    ]);
    expect(edges.usedTokens).toBe(ranked.usedTokens);
  });

  it("is byte-identical for the same input and across input permutations", () => {
    for (const budget of [10_000, 62, 40]) {
      const build = (list: typeof candidates) =>
        JSON.stringify(
          buildPack({ ...options, candidates: list, budget, layout: "edges" }),
        );
      const first = build(candidates);
      expect(build(candidates)).toBe(first);
      expect(build([...candidates].reverse())).toBe(first);
      expect(build([...candidates.slice(3), ...candidates.slice(0, 3)])).toBe(
        first,
      );
    }
  });

  it("breaks score ties by evidence id", () => {
    const tied = ["d", "b", "e", "a", "c"].map((id) => record(id, "same text"));
    const pack = buildPack({
      task: "",
      candidates: tied,
      budget: 1_000,
      tokenCounter: chars,
      layout: "edges",
    });
    // Identical text costs each a duplicate penalty but ids still order them.
    expect(pack.items.map((item) => item.id)).toEqual([
      "a",
      "c",
      "e",
      "d",
      "b",
    ]);
  });

  it("records every item's position, role and rank in the manifest", () => {
    const pack = buildPack({ ...options, budget: 62, layout: "edges" });
    expect(pack.layout).toBe("edges");
    expect(pack.positions.map((entry) => entry.id)).toEqual(
      pack.items.map((item) => item.id),
    );
    expect(pack.positions.map((entry) => entry.position)).toEqual(
      pack.items.map((_, index) => index),
    );
    expect(pack.positions[0]).toEqual({
      id: "failing",
      position: 0,
      role: "pinned",
    });
    const byId = new Map(pack.positions.map((entry) => [entry.id, entry]));
    expect(byId.get("a1")).toMatchObject({ role: "evidence", rank: 1 });
    expect(byId.get("a3")).toMatchObject({ role: "evidence", rank: 3 });
    expect(byId.get("a2")).toMatchObject({ role: "omitted", rank: 2 });
    for (const item of pack.omitted)
      expect(byId.get(item.id)?.role).toBe("omitted");
    expect(pack.omitted.length).toBeGreaterThan(0);
  });

  it("keeps ranked output unchanged and records its positions too", () => {
    const defaulted = buildPack({ ...options, budget: 62 });
    const ranked = buildPack({ ...options, budget: 62, layout: "ranked" });
    expect(ranked).toEqual(defaulted);
    expect(defaulted.layout).toBe("ranked");
    // A cut pack already alternates, so the two layouts agree on its items.
    expect(
      buildPack({ ...options, budget: 62, layout: "edges" }).items,
    ).toEqual(defaulted.items);
    expect(defaulted.positions.map((entry) => entry.id)).toEqual(
      defaulted.items.map((item) => item.id),
    );
  });

  it("leads with edit context in edges layout too, and does not touch noop packs", () => {
    const pack = buildPack({
      ...options,
      budget: 10_000,
      layout: "edges",
      includeEditContext: true,
    });
    expect(pack.items[0]?.id).toBe("failing");
    expect(
      buildPack({
        task: "Fix the parser",
        candidates: [source("src/parser.ts", "x")],
        layout: "edges",
        tokenCounter: chars,
      }),
    ).toMatchObject({ noop: true, layout: "edges", positions: [] });
  });

  describe("descending control", () => {
    it("lists pinned items, then strict rank order, then omissions", () => {
      const whole = buildPack({
        ...options,
        budget: 10_000,
        layout: "descending",
      });
      expect(whole.items.map((item) => item.id)).toEqual(["failing", ...ids]);
      const cut = buildPack({ ...options, budget: 62, layout: "descending" });
      expect(cut.items.map((item) => [item.id, item.mode])).toEqual([
        ["failing", "full"],
        ["a1", "full"],
        ["a3", "full"],
        ["a5", "full"],
        ["a2", "omitted"],
        ["a4", "omitted"],
      ]);
      expect(cut.usedTokens).toBe(
        buildPack({ ...options, budget: 62, layout: "edges" }).usedTokens,
      );
    });

    it("is byte-identical across runs and input permutations", () => {
      for (const budget of [10_000, 62, 40]) {
        const build = (list: typeof candidates) =>
          JSON.stringify(
            buildPack({
              ...options,
              candidates: list,
              budget,
              layout: "descending",
            }),
          );
        const first = build(candidates);
        expect(build(candidates)).toBe(first);
        expect(build([...candidates].reverse())).toBe(first);
      }
    });

    it("breaks ties by id and records positions, roles and ranks", () => {
      const tied = ["d", "b", "e", "a", "c"].map((id) =>
        record(id, "same text"),
      );
      expect(
        buildPack({
          task: "",
          candidates: tied,
          budget: 1_000,
          tokenCounter: chars,
          layout: "descending",
        }).items.map((item) => item.id),
      ).toEqual(["a", "b", "c", "d", "e"]);
      const pack = buildPack({ ...options, budget: 62, layout: "descending" });
      expect(pack.layout).toBe("descending");
      expect(pack.positions).toEqual([
        { id: "failing", position: 0, role: "pinned" },
        { id: "a1", position: 1, role: "evidence", rank: 1 },
        { id: "a3", position: 2, role: "evidence", rank: 3 },
        { id: "a5", position: 3, role: "evidence", rank: 5 },
        { id: "a2", position: 4, role: "omitted", rank: 2 },
        { id: "a4", position: 5, role: "omitted", rank: 4 },
      ]);
    });
  });

  it("splits ranked items into the two ends and parses the layout name", () => {
    expect(splitEdges([1, 2, 3, 4, 5])).toEqual({
      head: [1, 3, 5],
      tail: [4, 2],
    });
    expect(parsePackLayout("edges")).toBe("edges");
    expect(parsePackLayout("descending")).toBe("descending");
    expect(() => parsePackLayout("middle")).toThrow(RangeError);
  });
});
