import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EvidenceStore } from "./evidence-store.js";
import { expect, it, vi } from "vitest";
import { sha256 } from "./blobs.js";
import { buildPack, type EvidenceRecord, type GraphSignals } from "./index.js";
import { repackAfterPlan, resolvePlan } from "./repack.js";

function source(id: string, text: string): EvidenceRecord {
  return {
    id,
    kind: "source",
    content: text,
    content_hash: sha256(text),
    blob_hash: null,
    source: { type: "file", path: id, start_line: 1, end_line: 1 },
    extracted_at: "2026-01-01T00:00:00Z",
    stale: false,
    provenance: "observed",
    produced_by: "test",
    task_id: "plan-repack",
  };
}
const alpha = source("src/alpha.ts", "alpha".repeat(8));
const beta = source("src/beta.ts", "betas".repeat(8));
const graph: GraphSignals = {
  resolveTaskFiles: (query) =>
    ["betaSymbol", "src/beta.ts"].includes(query) ? ["src/beta.ts"] : [],
  distance: () => undefined,
  impacted: () => [],
};

it("resolves paths, calls and identifiers without reporting ordinary prose", () => {
  expect(
    resolvePlan(
      "Change `src/beta.ts:12`, betaSymbol(), `missingSymbol` and missing_id; then run checks.",
      graph,
    ),
  ).toEqual({
    resolved: [
      { name: "src/beta.ts", files: ["src/beta.ts"] },
      { name: "betaSymbol", files: ["src/beta.ts"] },
    ],
    plan_unresolved: ["missingSymbol", "missing_id"],
  });
});

it("replaces context at the same budget, localizes task plus plan and dedupes citations", () => {
  const localize = vi.fn(() => ({
    files: [],
    symbols: [],
    lines: [],
    stale: [],
  }));
  const options = {
    task: "alpha",
    candidates: [alpha, beta],
    budget: 40,
    tokenCounter: { count: (text: string) => text.length },
    graphSignals: { ...graph, localize },
    localize: "graph" as const,
  };
  const initial = buildPack(options);
  expect(
    initial.items
      .filter((item) => item.mode !== "omitted")
      .map((item) => item.id),
  ).toEqual([alpha.id]);
  const { pack, evidence } = repackAfterPlan(
    { ...options, candidates: [alpha, beta, beta] },
    initial,
    "Edit betaSymbol in `src/beta.ts` and `missingSymbol`",
  );
  expect(
    pack.items.filter((item) => item.mode !== "omitted").map((item) => item.id),
  ).toEqual([beta.id]);
  expect(evidence).toMatchObject({
    added: [beta.id],
    dropped: [alpha.id],
    plan_unresolved: ["missingSymbol"],
    budget: 40,
    usedTokens: 40,
    pinnedOverflow: 0,
  });
  expect(localize).toHaveBeenCalledWith(
    expect.stringContaining("alpha\n\nPlan:\nEdit betaSymbol"),
    expect.anything(),
  );
});

it("demotes citations that exceed the remaining pin budget", () => {
  const options = {
    task: "alpha",
    candidates: [alpha, beta],
    budget: 1,
    tokenCounter: { count: (text: string) => text.length },
    graphSignals: graph,
  };
  const { pack, evidence } = repackAfterPlan(
    options,
    buildPack(options),
    "Edit `src/beta.ts`",
  );
  expect(pack.positions.find((item) => item.id === beta.id)?.role).not.toBe(
    "pinned",
  );
  expect(pack.budget).toBe(1);
  expect(pack.usedTokens).toBeLessThanOrEqual(1);
  expect(evidence.pinnedOverflow).toBe(0);
});

it.each([
  undefined,
  {
    ...graph,
    resolveTaskFiles: () => {
      throw new Error("offline");
    },
  },
])("falls back when graph resolution is unavailable", (graphSignals) => {
  const options = {
    task: "alpha",
    candidates: [alpha, beta],
    // Exceed the budget so ranking attempts localization and reports fallback.
    budget: 40,
    tokenCounter: { count: (text: string) => text.length },
    graphSignals,
    localize: "graph" as const,
  };
  const { pack, evidence } = repackAfterPlan(
    options,
    buildPack(options),
    "Edit `src/beta.ts` and `newSymbol`",
  );
  expect(evidence.plan_unresolved).toEqual([beta.id, "newSymbol"]);
  expect(pack.items.find((item) => item.id === beta.id)?.mode).toBe("full");
  expect(pack.localization?.status).toBe("fallback");
});

it("keeps an initial noop unchanged without a plan", () => {
  const options = { task: "alpha", candidates: [alpha, beta] };
  const initial = buildPack(options);
  expect(initial.noop).toBe(true);
  const result = repackAfterPlan(options, initial, " ");
  expect(result.pack).toBe(initial);
  expect(result.evidence).toMatchObject({
    resolved: [],
    plan_unresolved: [],
    added: [],
    dropped: [],
    budget: initial.budget,
  });
});

it("keeps explicitly cited evidence IDs even when they are not files", () => {
  const note: EvidenceRecord = {
    ...alpha,
    id: "context-note",
    kind: "doc",
    source: { type: "command", command: "notes", exit_code: 0 },
  };
  const options = {
    task: "task",
    candidates: [note],
    budget: 40,
    tokenCounter: { count: (text: string) => text.length },
  };
  const result = repackAfterPlan(
    options,
    buildPack(options),
    "Use `context-note`",
  );
  expect(result.pack.items).toEqual([
    expect.objectContaining({ id: "context-note", mode: "full" }),
  ]);
  expect(result.evidence.pinnedOverflow).toBe(0);
});

it("never resolves or pins plain prose, even when every word matches the graph", () => {
  const resolveTaskFiles = vi.fn(() => [alpha.id, beta.id]);
  const options = {
    task: "repair",
    candidates: [
      source(alpha.id, "read localize ".repeat(2000)),
      source(beta.id, "update score ".repeat(2000)),
    ],
    budget: 2000,
    graphSignals: { ...graph, resolveTaskFiles },
  };
  const previous = buildPack(options);
  resolveTaskFiles.mockClear();
  const plan =
    "Read the localize function and check how it ranks symbols. Update the score so that the file the task names wins. Add a test and run the checks, e.g. a tie.";
  expect(resolvePlan(plan, options.graphSignals)).toEqual({
    resolved: [],
    plan_unresolved: [],
  });
  expect(resolveTaskFiles).not.toHaveBeenCalled();
  const next = repackAfterPlan(options, previous, plan);
  expect(next.evidence.pinnedOverflow).toBe(0);
  expect(next.pack.usedTokens).toBeLessThanOrEqual(2000);
  expect(next.pack.positions.some((p) => p.role === "pinned")).toBe(false);
});

it("pins backticked citations only while they fit and ranks the rest", () => {
  const options = {
    task: "repair",
    candidates: [alpha, beta],
    budget: 40,
    tokenCounter: { count: (text: string) => text.length },
  };
  const next = repackAfterPlan(
    options,
    buildPack(options),
    "Edit `src/alpha.ts` and `src/beta.ts`",
  );
  expect(next.pack.positions.find((p) => p.id === alpha.id)?.role).toBe(
    "pinned",
  );
  expect(next.pack.positions.find((p) => p.id === beta.id)?.role).not.toBe(
    "pinned",
  );
  expect(next.evidence.pinnedOverflow).toBe(0);
});

it("reserves existing task pins before admitting plan citations", () => {
  const options = {
    task: "Edit src/alpha.ts",
    candidates: [alpha, beta],
    budget: 60,
    tokenCounter: { count: (text: string) => text.length },
  };
  const initial = buildPack(options);
  const next = repackAfterPlan(options, initial, "Edit `src/beta.ts`");
  expect(next.pack.positions.find((p) => p.id === alpha.id)?.role).toBe(
    "pinned",
  );
  expect(next.pack.positions.find((p) => p.id === beta.id)?.role).not.toBe(
    "pinned",
  );
  expect(next.pack.usedTokens).toBeLessThanOrEqual(60);
  expect(next.evidence.pinnedOverflow).toBe(0);
});

it("pins basename citations without a graph and ignores prose parentheses", () => {
  expect(resolvePlan("Run checks (e.g. a tie) then edit file.c")).toEqual({
    resolved: [],
    plan_unresolved: ["file.c"],
  });
  const options = {
    task: "repair",
    candidates: [beta],
    budget: 40,
    tokenCounter: { count: (text: string) => text.length },
  };
  const next = repackAfterPlan(options, buildPack(options), "Edit `beta.ts`");
  expect(next.pack.positions.find((p) => p.id === beta.id)?.role).toBe(
    "pinned",
  );
});

it.each(["Edit betaSymbol()", " "])(
  "redacts graph report metadata, including localization (%s)",
  (plan) => {
    const root = mkdtempSync(join(tmpdir(), "repack-report-"));
    const secret = "AKIAABCDEFGHIJKLMNOP";
    const path = `src/${secret}.ts`;
    const store = new EvidenceStore(root, {
      secretFilter: {
        patterns: [{ type: "private-name", pattern: /internal-name/ }],
      },
    });
    try {
      const record = store.put({
        id: "note",
        kind: "doc",
        content: "context",
        source: { type: "command", command: "notes", exit_code: 0 },
        provenance: "observed",
        produced_by: "test",
        task_id: "test",
      });
      const options = {
        task: "repair",
        candidates: [record],
        store,
        budget: 40,
        layout: "edges" as const,
        localize: "graph" as const,
        graphSignals: {
          ...graph,
          resolveTaskFiles: () => [path],
          localize: () => ({
            files: [
              { file: path, score: 1, reasons: [secret, "internal-name"] },
            ],
            symbols: [],
            lines: [],
            stale: [path],
          }),
        },
      };
      const next = repackAfterPlan(options, buildPack(options), plan);
      const output = JSON.stringify(next);
      expect(output).not.toContain(secret);
      expect(output).not.toContain("internal-name");
      expect(output).toContain("[REDACTED:aws-access-key]");
      expect(output).toContain("[REDACTED:private-name]");
      if (plan.trim())
        expect(next.evidence.resolved[0]?.files).toEqual([store.redact(path)]);
      expect(next.evidence.localization).toEqual(next.pack.localization);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  },
);

it.each(["small", "named_files"])(
  "reserves task pins from an initial %s noop before plan citations",
  (reason) => {
    const options = {
      task: "Fix src/alpha.ts",
      candidates: [alpha, beta],
      budget: 60,
      policy:
        reason === "small"
          ? { noopBelowTokens: 1000 }
          : { noopNamedFiles: true },
      tokenCounter: { count: (text: string) => text.length },
    };
    const initial = buildPack(options);
    expect(initial.noop).toBe(true);
    expect(initial.positions).toEqual([]);
    // CLI adapters spread packs when adding presentation metadata.
    const next = repackAfterPlan(options, { ...initial }, "Edit `src/beta.ts`");
    expect(next.pack.positions.find((p) => p.id === alpha.id)?.role).toBe(
      "pinned",
    );
    expect(next.pack.positions.find((p) => p.id === beta.id)?.role).not.toBe(
      "pinned",
    );
    expect(next.pack.usedTokens).toBeLessThanOrEqual(60);
    expect(next.evidence.pinnedOverflow).toBe(0);
  },
);

it("ignores slash prose and dotted products but accepts quoted references and known extensionless paths", () => {
  const resolveTaskFiles = vi.fn((name: string) =>
    name === "scripts/check" ? [name] : [alpha.id],
  );
  const signals = { ...graph, resolveTaskFiles };
  expect(
    resolvePlan("Check pass/fail in Node.js and Vue.js.", signals),
  ).toEqual({ resolved: [], plan_unresolved: [] });
  expect(
    resolvePlan("Edit scripts/check and `pass/fail` and `Node.js`", signals)
      .resolved,
  ).toEqual([
    { name: "scripts/check", files: ["scripts/check"] },
    { name: "pass/fail", files: [alpha.id] },
    { name: "Node.js", files: [alpha.id] },
  ]);
  expect(
    resolvePlan("Edit scripts/check", undefined, ["scripts/check"])
      .plan_unresolved,
  ).toEqual(["scripts/check"]);
  expect(
    resolvePlan("Edit Node.js", {
      ...graph,
      resolveTaskFiles: () => ["src/Node.js"],
    }).resolved,
  ).toEqual([{ name: "Node.js", files: ["src/Node.js"] }]);
});
