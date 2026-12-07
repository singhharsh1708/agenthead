import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createHash } from "node:crypto";
import {
  buildPack,
  type EvidenceRecord,
  type GraphSignals,
  type Localization,
} from "@agenthead/core";
import { afterEach, beforeEach, expect, it } from "vitest";
import { createGraphSignals } from "./graph-signals.js";
import { GraphStore, loadGraphSignals } from "./index.js";

/** A checkout flow whose upstream caller shares no words with the task. */
const filler = (name: string) =>
  Array.from(
    { length: 40 },
    (_, index) => `// ${name} note ${index}: unrelated bookkeeping text`,
  ).join("\n");
const prose = (name: string) =>
  Array.from(
    { length: 40 },
    (_, index) =>
      `// ${name} ${index}: the checkout total is shown to the user`,
  ).join("\n");
const files: Record<string, string> = {
  "src/api/router.ts": `import { validateOrder } from "../domain/validate.js";
export function route(order: number) {
  return validateOrder(order);
}
${filler("router")}
`,
  "src/domain/validate.ts": `import { applyRounding } from "./pricing.js";
export function validateOrder(order: number) {
  return applyRounding(order);
}
${filler("validate")}
`,
  "src/domain/pricing.ts": `export function applyRounding(value: number) {
  return Math.floor(value);
}
${filler("pricing")}
`,
  "src/ui/banner.ts": `export function renderBanner() {
  return "banner";
}
${prose("banner")}
`,
  "src/ui/summary.ts": `export function renderSummary() {
  return "summary";
}
${prose("summary")}
`,
  "src/util/errors.ts": `export function describeError() {
  return "error";
}
${prose("errors")}
`,
};
/** Names the leaf; the callers above it are the gold. */
const task = "Where is applyRounding used for the checkout total";
const gold = "src/api/router.ts";
/** Names the root; the gold is two imports below it. */
const downTask = "route() returns the wrong price";
const downGold = "src/domain/pricing.ts";

let project: string;
let graph: GraphStore | undefined;

beforeEach(() => {
  project = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-localize-")),
  );
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), content);
  }
});
afterEach(() => {
  graph?.close();
  graph = undefined;
  rmSync(project, { recursive: true, force: true, maxRetries: 10 });
});

async function index(): Promise<GraphSignals> {
  graph = new GraphStore(project);
  await graph.index();
  return graph.signals();
}
function record(path: string, content = files[path]!): EvidenceRecord {
  return {
    id: path,
    kind: "source",
    content,
    content_hash: createHash("sha256").update(content).digest("hex"),
    blob_hash: null,
    source: {
      type: "file",
      path,
      start_line: 1,
      end_line: content.split("\n").length,
    },
    provenance: "observed",
    produced_by: "test",
    task_id: "localize",
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
  };
}
const candidates = Object.keys(files).map((path) => record(path));

it("expands from the named symbol along import edges to the gold file", async () => {
  const signals = await index();
  const found = signals.localize!(downTask)!;
  expect(found.files[0]).toMatchObject({
    file: "src/api/router.ts",
    reasons: ["names `route`"],
  });
  const validate = found.files.find(
    (entry) => entry.file === "src/domain/validate.ts",
  )!;
  const pricing = found.files.find((entry) => entry.file === downGold)!;
  expect(validate.reasons).toEqual(["imported by src/api/router.ts"]);
  expect(pricing.reasons).toEqual(["2 hops from src/api/router.ts"]);
  expect(validate.score).toBeGreaterThan(pricing.score);
  expect(pricing.score).toBeGreaterThan(0);
  expect(found.symbols[0]).toMatchObject({
    file: "src/api/router.ts",
    qualifiedName: "route",
    line: 2,
    endLine: 3,
  });
  expect(found.symbols).toContainEqual(
    expect.objectContaining({
      qualifiedName: "validateOrder",
      reasons: ["called by `route`"],
    }),
  );
  expect(found.lines).toContainEqual({
    file: "src/api/router.ts",
    symbol: "route",
    startLine: 2,
    endLine: 2,
    reasons: ["declares `route`"],
  });
  expect(found.stale).toEqual([]);
});

it("walks dependents as well as imports, and stops at the hop limit", async () => {
  const signals = await index();
  const up = signals.localize!(task)!;
  expect(up.files[0]!.file).toBe("src/domain/pricing.ts");
  expect(
    up.files.find((entry) => entry.file === "src/domain/validate.ts")!.reasons,
  ).toContain("imports src/domain/pricing.ts");
  expect(up.files.find((entry) => entry.file === gold)!.reasons).toEqual([
    "2 hops from src/domain/pricing.ts",
  ]);
  const none = signals.localize!(task, { hops: 0 })!;
  expect(none.files.map((entry) => entry.file)).not.toContain(gold);
  expect(
    signals.localize!(downTask, { hops: 0 })!.files.map((entry) => entry.file),
  ).toEqual(["src/api/router.ts"]);
});

it("keeps the requested number of files and symbols", async () => {
  const signals = await index();
  const found = signals.localize!(downTask, { files: 2, symbols: 1 })!;
  expect(found.files).toHaveLength(2);
  expect(found.symbols).toHaveLength(1);
  expect(() => signals.localize!(downTask, { files: 0 })).toThrow(RangeError);
});

it("marks stack-frame lines inside the symbol that holds them", async () => {
  const signals = await index();
  const found = signals.localize!(
    "Crash\n  at applyRounding (src/domain/pricing.ts:2:10)",
  )!;
  expect(found.files[0]!.file).toBe("src/domain/pricing.ts");
  expect(found.files[0]!.reasons).toContain("stack frame in task");
  expect(found.lines).toContainEqual({
    file: "src/domain/pricing.ts",
    symbol: "applyRounding",
    startLine: 1,
    endLine: 2,
    reasons: ["declares `applyRounding`", "stack frame at line 2"],
  });
});

it("is deterministic regardless of snapshot order", async () => {
  await index();
  const snapshot = graph!.snapshot();
  const make = (list: typeof snapshot) =>
    createGraphSignals(list, (file) => file);
  const forward = make(snapshot).localize!(task)!;
  expect(make([...snapshot].reverse()).localize!(task)).toEqual(forward);
  expect(make(snapshot).localize!(task)).toEqual(forward);
  expect(JSON.stringify(forward)).toBe(
    JSON.stringify(make(snapshot).localize!(task)),
  );
});

it("returns nothing when no seed matches, or the graph is stale", async () => {
  const signals = await index();
  expect(signals.localize!("zzz qqq")).toBeUndefined();
  const hashes = Object.fromEntries(
    candidates.map((entry) => [entry.id, entry.content_hash]),
  );
  expect(signals.localize!(task, { fileHashes: hashes })).toBeDefined();
  // One of six files changed on disk since indexing: skip it, keep the rest.
  const some = signals.localize!(task, {
    fileHashes: { ...hashes, [gold]: "0".repeat(64) },
  })!;
  expect(some.stale).toEqual([gold]);
  expect(some.files.map((entry) => entry.file)).not.toContain(gold);
  // Half or more stale: the graph describes other code.
  const most = Object.fromEntries(
    Object.keys(hashes).map((path) => [path, "0".repeat(64)]),
  );
  // No files, and the stale list says why, so callers can tell it from no match.
  expect(signals.localize!(task, { fileHashes: most })).toEqual({
    files: [],
    symbols: [],
    lines: [],
    stale: Object.keys(hashes).sort(),
  });
});

const budget = 2200;
const modeOf = (pack: ReturnType<typeof buildPack>, id: string) =>
  pack.items.find((item) => item.id === id)?.mode;

it("lifts the gold file into a tight pack that otherwise compresses it", async () => {
  const signals = await index();
  const base = buildPack({ task, candidates, budget, graphSignals: signals });
  const localized = buildPack({
    task,
    candidates,
    budget,
    graphSignals: signals,
    localize: "graph",
  });
  expect(modeOf(base, gold)).toBe("view");
  expect(modeOf(localized, gold)).toBe("full");
  expect(base.localization).toBeUndefined();
  expect(localized.localization).toMatchObject({
    mode: "graph",
    status: "applied",
  });
  expect(localized.usedTokens).toBeLessThanOrEqual(budget);
  // Same inputs in another order, same pack.
  expect(
    buildPack({
      task,
      candidates: [...candidates].reverse(),
      budget,
      graphSignals: signals,
      localize: "graph",
    }),
  ).toEqual(localized);
  // The settings are validated, and the object form is the same as the string.
  expect(
    buildPack({
      task,
      candidates,
      budget,
      graphSignals: signals,
      localize: { mode: "graph" },
    }),
  ).toEqual(localized);
  expect(() =>
    buildPack({
      task,
      candidates,
      budget,
      graphSignals: signals,
      localize: { mode: "graph", files: 0 },
    }),
  ).toThrow(RangeError);
});

it("falls back to graph-free ranking without a graph", async () => {
  const plain = buildPack({ task, candidates, budget });
  const none = loadGraphSignals(project);
  expect(none).toBeUndefined();
  const pack = buildPack({
    task,
    candidates,
    budget,
    graphSignals: none,
    localize: "graph",
  });
  expect(pack.localization).toEqual({
    mode: "graph",
    status: "fallback",
    reason: "no_graph",
  });
  expect({ ...pack, localization: undefined }).toEqual({
    ...plain,
    localization: undefined,
  });
});

it("falls back when the indexed graph is stale", async () => {
  const signals = await index();
  // Every file changed after indexing, so each record's bytes differ from the graph's.
  const edited = Object.keys(files).map((path) =>
    record(path, files[path] + "\n// edited\n"),
  );
  const pack = buildPack({
    task,
    candidates: edited,
    budget,
    graphSignals: signals,
    localize: "graph",
  });
  expect(pack.localization).toEqual({
    mode: "graph",
    status: "fallback",
    reason: "stale",
  });
  expect(pack.items).toEqual(
    buildPack({ task, candidates: edited, budget, graphSignals: signals })
      .items,
  );
});

it("falls back when the provider throws or cannot localize", async () => {
  const signals = await index();
  const plain = buildPack({ task, candidates, budget, graphSignals: signals });
  const throwing: GraphSignals = {
    ...signals,
    localize(): Localization {
      throw new Error("boom");
    },
  };
  const bare: GraphSignals = { ...signals, localize: undefined };
  for (const [provider, reason] of [
    [throwing, "error"],
    [bare, "unavailable"],
  ] as const) {
    const pack = buildPack({
      task,
      candidates,
      budget,
      graphSignals: provider,
      localize: "graph",
    });
    expect(pack.localization).toEqual({
      mode: "graph",
      status: "fallback",
      reason,
    });
    expect(pack.items).toEqual(plain.items);
  }
});

it("maps evidence paths through the loader and back", async () => {
  await index();
  graph!.close();
  graph = undefined;
  const signals = loadGraphSignals(project, {
    mapPath: (path) => path.replace(/^workspace\//, ""),
  })!;
  const hashes = Object.fromEntries(
    candidates.map((entry) => [`workspace/${entry.id}`, entry.content_hash]),
  );
  const found = signals.localize!(task, {
    seedFiles: ["workspace/src/domain/pricing.ts"],
    fileHashes: hashes,
  })!;
  expect(found.files.map((entry) => entry.file)).toContain(
    "workspace/src/api/router.ts",
  );
  expect(found.symbols[0]!.file).toBe("workspace/src/domain/pricing.ts");
  const stale = signals.localize!(task, {
    fileHashes: { ...hashes, [`workspace/${gold}`]: "0".repeat(64) },
  })!;
  expect(stale.stale).toEqual([`workspace/${gold}`]);
});

const withLocalization = (extra: EvidenceRecord[], signals: GraphSignals) =>
  buildPack({
    task,
    candidates: [...candidates, ...extra],
    budget,
    graphSignals: signals,
    localize: "graph",
  });

/** Evidence that is not a whole copy of the file it names. */
function partial(
  path: string,
  overrides: Partial<EvidenceRecord> & { start?: number } = {},
): EvidenceRecord {
  const { start = 1, ...rest } = overrides;
  const content = files[path]!.split("\n").slice(0, 2).join("\n");
  return {
    ...record(path, content),
    id: `${path}#excerpt`,
    source: { type: "file", path, start_line: start, end_line: start + 1 },
    ...rest,
  };
}

it("keeps localization applied when a whole file also has an excerpt or a finding", async () => {
  const signals = await index();
  const plain = withLocalization([], signals);
  expect(plain.localization).toMatchObject({ status: "applied" });
  for (const extra of [
    // The last record for a path must not decide whether the graph is stale.
    [partial("src/api/router.ts", { start: 2 })],
    [partial("src/api/router.ts")],
    Object.keys(files).map((path) => partial(path)),
    // A security finding keeps its file source but is not a copy of the file.
    [
      partial("src/api/router.ts", {
        kind: "error",
        source: {
          type: "file",
          path: "src/api/router.ts",
          start_line: 1,
          end_line: 1,
        },
      }),
    ],
    Object.keys(files).map((path) =>
      partial(path, {
        kind: "inference",
        content: "finding",
        content_hash: "0",
      }),
    ),
  ]) {
    const pack = withLocalization(extra, signals);
    expect(pack.localization).toMatchObject({ status: "applied", stale: [] });
    expect(pack.localization).toEqual(plain.localization);
  }
});

it("reports stale when no whole-file copy matches, and not when none is held", async () => {
  const signals = await index();
  const edited = Object.keys(files).map((path) =>
    record(path, files[path] + "\n// edited\n"),
  );
  // Whole copies that differ from the indexed bytes: stale, with the right reason.
  const staleOnly = buildPack({
    task,
    candidates: edited,
    budget,
    graphSignals: signals,
    localize: "graph",
  });
  expect(staleOnly.localization).toEqual({
    mode: "graph",
    status: "fallback",
    reason: "stale",
  });
  // Only excerpts from a later line: nothing is known about staleness, so the
  // graph is used as is.
  const later = buildPack({
    task,
    candidates: Object.keys(files).map((path) => partial(path, { start: 3 })),
    budget: 50,
    graphSignals: signals,
    localize: "graph",
  });
  expect(later.localization).toMatchObject({ status: "applied", stale: [] });
});

it("pools the hashes of every spelling of one path", async () => {
  const signals = await index();
  const edited = record(gold, files[gold] + "\n// edited\n");
  const found = signals.localize!(task, {
    fileHashes: {
      [gold]: [
        edited.content_hash,
        candidates.find((c) => c.id === gold)!.content_hash,
      ],
      "./src/api/router.ts": "0".repeat(64),
    },
  })!;
  expect(found.stale).toEqual([]);
});

it("drops candidates with no evidence when paths are mapped, instead of mixing path shapes", async () => {
  await index();
  graph!.close();
  graph = undefined;
  const signals = loadGraphSignals(project, {
    mapPath: (path) => path.replace(/^workspace\//, ""),
  })!;
  // The caller holds evidence for the leaf only; its callers two hops up are
  // graph files with no evidence, so they have no `workspace/` path to report.
  const leaf = candidates.find((entry) => entry.id === downGold)!;
  const found = signals.localize!(downTask, {
    seedFiles: [`workspace/${downGold}`],
    fileHashes: { [`workspace/${downGold}`]: leaf.content_hash },
  })!;
  expect(found.files.map((entry) => entry.file)).toEqual([
    `workspace/${downGold}`,
  ]);
  for (const entry of [...found.symbols, ...found.lines])
    expect(entry.file.startsWith("workspace/")).toBe(true);
});

it("reads stack frames written as file URLs", async () => {
  const signals = await index();
  const absolute = join(project, "src/domain/pricing.ts");
  for (const frame of [
    `file://${absolute}:2:10`,
    `file://localhost${absolute}:2:10`,
    `at applyRounding (file://${absolute.replaceAll("/", "/")}:2:10)`,
    `file://${absolute.replace("src/domain", "src/%64omain")}:2:10`,
  ]) {
    const found = signals.localize!(`Crash\n  ${frame}`)!;
    expect(found.files[0]!.file, frame).toBe("src/domain/pricing.ts");
    expect(found.files[0]!.reasons).toContain("stack frame in task");
    expect(found.lines.map((line) => line.reasons).flat()).toContain(
      "stack frame at line 2",
    );
  }
});

it("bounds the work on a very long task", async () => {
  const signals = await index();
  const hostile = [
    "a".repeat(2_000_000),
    "a/".repeat(1_000_000),
    "a.b".repeat(700_000),
    "x ".repeat(1_000_000),
  ];
  for (const text of hostile) {
    const started = performance.now();
    signals.localize!(`route() ${text}`);
    expect(performance.now() - started).toBeLessThan(3_000);
  }
  // Text past the cap does not change the answer.
  expect(
    signals.localize!(`${downTask} ${" ".repeat(20_000)} applyRounding`),
  ).toEqual(signals.localize!(downTask));
});

it("composes with the edges layout: localization ranks, the layout orders", async () => {
  const signals = await index();
  const plain = buildPack({
    task,
    candidates,
    budget,
    graphSignals: signals,
    layout: "edges",
  });
  const both = buildPack({
    task,
    candidates,
    budget,
    graphSignals: signals,
    layout: "edges",
    localize: "graph",
  });
  // Localization still lifts the gold file, and the layout still reports where
  // every item sits.
  expect(modeOf(plain, gold)).toBe("view");
  expect(modeOf(both, gold)).toBe("full");
  expect(both.localization).toMatchObject({ mode: "graph", status: "applied" });
  expect(both.layout).toBe("edges");
  expect(both.positions).toHaveLength(both.items.length);
  expect(both.positions.map((position) => position.position)).toEqual(
    both.items.map((_, index) => index),
  );
  const rank = (pack: ReturnType<typeof buildPack>) =>
    pack.positions.find((position) => position.id === gold)!.rank!;
  expect(rank(both)).toBeLessThan(rank(plain));
  // Without localize the pack carries none, and the layout is unaffected by it.
  expect(plain.localization).toBeUndefined();
  expect(
    buildPack({
      task,
      candidates,
      budget,
      graphSignals: signals,
      layout: "edges",
      localize: "graph",
    }),
  ).toEqual(both);
});

it("ranks a pack that fits whole when the layout asks for an order", async () => {
  const signals = await index();
  const whole = 1_000_000;
  const options = { task, candidates, budget: whole, graphSignals: signals };
  // The default layout keeps input order and does not rank, so it reports no
  // localization, as before.
  expect(
    buildPack({ ...options, localize: "graph" }).localization,
  ).toBeUndefined();
  const plain = buildPack({ ...options, layout: "edges" });
  const both = buildPack({ ...options, layout: "edges", localize: "graph" });
  expect(both.localization).toMatchObject({ status: "applied" });
  expect(both.items).toHaveLength(candidates.length);
  expect(both.omitted).toEqual([]);
  const order = (pack: ReturnType<typeof buildPack>) =>
    pack.items.map((item) => item.id);
  // Same contents; localization moves the gold file toward the strong end.
  expect([...order(both)].sort()).toEqual([...order(plain)].sort());
  const place = (pack: ReturnType<typeof buildPack>) =>
    pack.positions.find((p) => p.id === gold)!.rank!;
  expect(place(both)).toBeLessThan(place(plain));
});
