import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approximateTokenCounter, EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { expect, it } from "vitest";
import {
  packRecord,
  parsePackSize,
  prepareContext,
  PACK_RECORD_OMITTED,
} from "./context.js";

it("uses an existing workspace graph with evidence paths prefixed by workspace/", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-graph-"));
  const workspace = join(project, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  const entry =
    'import { helper } from "./z-helper.js";\nexport const start = helper;\n';
  const helper = "export const helper = 1;\n";
  writeFileSync(join(workspace, "src/entry.ts"), entry);
  writeFileSync(
    join(workspace, "src/a-unrelated.ts"),
    "export const unused = 0;\n",
  );
  writeFileSync(join(workspace, "src/z-helper.ts"), helper);
  const task = { id: "graph", prompt: "Refactor src/entry.ts" };
  const budget =
    approximateTokenCounter.count(entry) +
    approximateTokenCounter.count(helper);
  async function prepare(
    configuration: "agenthead" | "baseline" = "agenthead",
  ) {
    const store = new EvidenceStore(project);
    try {
      return await prepareContext(
        store,
        workspace,
        task,
        configuration,
        budget,
      );
    } finally {
      store.close();
      rmSync(join(project, ".agenthead"), {
        recursive: true,
        force: true,
        maxRetries: 10,
      });
    }
  }
  try {
    const without = await prepare();
    expect(
      without.pack?.items.find((item) => item.id === "src/z-helper.ts")?.mode,
    ).toBe("omitted");
    expect(existsSync(join(workspace, ".agenthead/graph.db"))).toBe(false);
    const graph = new GraphStore(workspace);
    try {
      await graph.index();
    } finally {
      graph.close();
    }
    const withGraph = await prepare();
    expect(
      withGraph.pack?.items.find((item) => item.id === "src/z-helper.ts")?.mode,
    ).toBe("full");
    expect(withGraph.pack?.usedTokens).toBeLessThanOrEqual(budget);
    expect((await prepare("baseline")).pack).toBeUndefined();
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("keeps the named worker log from the incident fixture at 35,000 calibrated tokens", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-incident-pack-"));
  const workspace = join(project, "workspace");
  cpSync(
    new URL("../tasks/dry-run/incident-summary/fixture/", import.meta.url),
    workspace,
    {
      recursive: true,
    },
  );
  const store = new EvidenceStore(project);
  try {
    const task = JSON.parse(
      readFileSync(
        new URL("../tasks/dry-run/incident-trace/task.json", import.meta.url),
        "utf8",
      ),
    ) as { id: string; prompt: string };
    const { pack } = await prepareContext(
      store,
      workspace,
      task,
      "agenthead",
      35_000,
    );
    expect(pack?.noop).toBe(false);
    expect(pack?.usedTokens).toBeLessThanOrEqual(35_000);
    expect(
      pack?.items.find((item) => item.id === "logs/worker.log"),
    ).toMatchObject({
      mode: "full",
      text: expect.stringContaining("request_id=request-0417"),
    });
    expect(
      pack?.items.find((item) => item.id === "logs/gateway.log")?.mode,
    ).not.toBe("full");
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("passes the pack layout to the AgentHead pack and leaves baseline alone", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-layout-"));
  const workspace = join(project, "workspace");
  mkdirSync(workspace, { recursive: true });
  for (const name of ["a", "b", "c", "d", "e"])
    writeFileSync(join(workspace, `${name}.md`), `retry budget ${name}\n`);
  const task = { id: "layout", prompt: "retry budget" };
  const prepare = async (
    layout?: "ranked" | "edges" | "descending",
    configuration: "agenthead" | "baseline" = "agenthead",
  ) => {
    // The evidence ids are paths, so each preparation needs its own store.
    const store = new EvidenceStore(project);
    try {
      return await prepareContext(
        store,
        workspace,
        task,
        configuration,
        5_000,
        undefined,
        layout,
      );
    } finally {
      store.close();
      rmSync(join(project, ".agenthead"), { recursive: true, force: true });
    }
  };
  try {
    const ranked = await prepare();
    const edges = await prepare("edges");
    expect(ranked.pack?.layout).toBe("ranked");
    expect(edges.pack?.layout).toBe("edges");
    // The same contents in a different order, which the input shows.
    expect(edges.pack?.items.map((item) => item.id).sort()).toEqual(
      ranked.pack?.items.map((item) => item.id).sort(),
    );
    expect(edges.pack?.items.map((item) => item.id)).not.toEqual(
      ranked.pack?.items.map((item) => item.id),
    );
    const descending = await prepare("descending");
    expect(descending.pack?.layout).toBe("descending");
    expect(descending.pack?.items.map((item) => item.id)).toEqual(
      descending.pack?.positions.map((entry) => entry.id),
    );
    expect((await prepare("edges", "baseline")).pack).toBeUndefined();
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

it("records what the pack showed as paths and sizes: items, omissions, the decision and the localization", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-record-"));
  const workspace = join(project, "workspace");
  mkdirSync(join(workspace, "src"), { recursive: true });
  const entry =
    'import { helper } from "./z-helper.js";\nexport const start = helper;\n';
  writeFileSync(join(workspace, "src/entry.ts"), entry);
  writeFileSync(
    join(workspace, "src/a-unrelated.ts"),
    "export const unusedSecretText = 0;\n",
  );
  writeFileSync(
    join(workspace, "src/z-helper.ts"),
    "export const helper = 1;\n",
  );
  const graph = new GraphStore(workspace);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  const task = { id: "rec", prompt: "Refactor src/entry.ts" };
  const prepare = async (budget: number | "adaptive", localize?: "graph") => {
    const store = new EvidenceStore(project);
    try {
      return await prepareContext(
        store,
        workspace,
        task,
        "agenthead",
        budget,
        undefined,
        "ranked",
        localize,
      );
    } finally {
      store.close();
      rmSync(join(project, ".agenthead"), {
        recursive: true,
        force: true,
        maxRetries: 10,
      });
    }
  };
  try {
    const cut = await prepare(approximateTokenCounter.count(entry), "graph");
    const record = packRecord(cut.pack!, approximateTokenCounter.count(entry));
    expect(record).toMatchObject({
      budgetMode: "fixed",
      decision: "pack",
      layout: "ranked",
      usedTokens: cut.pack!.usedTokens,
      candidateTokens: cut.pack!.candidateTokens,
    });
    expect(record.reason).toContain("candidate tokens");
    expect(record.items.map((item) => item.path)).toContain("src/entry.ts");
    for (const item of record.items)
      expect(item).toMatchObject({
        mode: expect.stringMatching(/^(full|view)$/),
        tokens: expect.any(Number),
        position: expect.any(Number),
      });
    expect(record.itemsTotal).toBe(record.items.length);
    expect(record.omitted.length).toBe(record.omittedTotal);
    expect(
      [...record.items.map((i) => i.path), ...record.omitted].sort(),
    ).toEqual(["src/a-unrelated.ts", "src/entry.ts", "src/z-helper.ts"]);
    expect(record.localization?.status).toBe("applied");
    // Paths, sizes and scores only: never the files' text.
    expect(JSON.stringify(record)).not.toContain("unusedSecretText");
    expect(JSON.stringify(record)).not.toContain("export const");

    // The adaptive budget on files this small sends nothing, and says why.
    const adaptive = packRecord((await prepare("adaptive")).pack!, "adaptive");
    expect(adaptive).toMatchObject({
      budgetMode: "adaptive",
      decision: "none",
      items: [],
      omitted: [],
    });
    expect(adaptive.reason).toMatch(/none was sent/);
  } finally {
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("caps the paths a pack record lists and keeps the totals", () => {
  const many = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      id: `f${i}.py`,
      mode: "omitted" as const,
      handle: {} as never,
      tokens: 0 as const,
    }));
  const omitted = many(PACK_RECORD_OMITTED + 50);
  const record = packRecord(
    {
      outputStyle: "concise",
      items: omitted,
      usedTokens: 0,
      omitted,
      noop: false,
      budget: 10,
      candidateTokens: 99,
      pinnedOverflow: 0,
      layout: "ranked",
      positions: [],
    } as never,
    "adaptive",
  );
  expect(record.omitted).toHaveLength(PACK_RECORD_OMITTED);
  expect(record.omittedTotal).toBe(PACK_RECORD_OMITTED + 50);
});

it("sizes the AgentHead pack as asked, and records the size, what stopped it and why", async () => {
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-size-"));
  const workspace = join(project, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "cursor.ts"), "export const cursor = 1;\n");
  writeFileSync(join(workspace, "order.ts"), "export const order = 1;\n");
  for (const name of ["alpha", "beta", "gamma", "delta"])
    writeFileSync(join(workspace, `${name}.ts`), `export const ${name} = 2;\n`);
  const task = { id: "size", prompt: "Fix the cursor bug in order paging" };
  const prepare = async (size?: "adaptive" | "fixed" | "minimal") => {
    const store = new EvidenceStore(project);
    try {
      return await prepareContext(
        store,
        workspace,
        task,
        "agenthead",
        100_000,
        undefined,
        undefined,
        undefined,
        size,
      );
    } finally {
      store.close();
      rmSync(join(project, ".agenthead"), { recursive: true, force: true });
    }
  };
  try {
    // Fixed fills the budget, as before: every file is in, and no stop is recorded.
    const fixed = await prepare();
    expect(fixed.pack?.items).toHaveLength(6);
    expect(packRecord(fixed.pack!, 100_000, "fixed")).not.toHaveProperty(
      "size",
    );
    expect(packRecord(fixed.pack!, 100_000, "fixed")).not.toHaveProperty(
      "stop",
    );
    // Adaptive keeps what the task's words match and says why it stopped.
    const adaptive = await prepare("adaptive");
    expect(adaptive.pack?.items.map((item) => item.id).sort()).toEqual([
      "cursor.ts",
      "order.ts",
    ]);
    const record = packRecord(adaptive.pack!, 100_000, "adaptive");
    expect(record).toMatchObject({
      size: "adaptive",
      stop: { mode: "adaptive", reason: "cutoff", kept: 2, dropped: 4 },
      decision: "pack",
    });
    expect(record.reason).toContain("adaptive size stopped on cutoff");
    // Minimal without a graph: the best lexical matches, labelled as such.
    const minimal = await prepare("minimal");
    expect(packRecord(minimal.pack!, 100_000, "minimal")).toMatchObject({
      size: "minimal",
      stop: { mode: "minimal", source: "lexical" },
    });
  } finally {
    rmSync(project, { recursive: true, force: true });
  }
});

it("records a pack that was not sent for want of relevance, and parses the sizes", async () => {
  expect(parsePackSize("minimal")).toBe("minimal");
  expect(() => parsePackSize("tiny")).toThrow("--pack-size must be one of");
  const project = mkdtempSync(join(tmpdir(), "agenthead-bench-size-none-"));
  const workspace = join(project, "workspace");
  mkdirSync(workspace, { recursive: true });
  writeFileSync(join(workspace, "alpha.ts"), "export const alpha = 2;\n");
  const store = new EvidenceStore(project);
  try {
    const { pack } = await prepareContext(
      store,
      workspace,
      { id: "none", prompt: "Explain the zebra crossing" },
      "agenthead",
      100_000,
      undefined,
      undefined,
      undefined,
      "adaptive",
    );
    expect(pack?.noop).toBe(true);
    const record = packRecord(pack!, 100_000, "adaptive");
    expect(record).toMatchObject({ decision: "none", size: "adaptive" });
    expect(record.reason).toContain("no candidate was relevant enough");
  } finally {
    store.close();
    rmSync(project, { recursive: true, force: true });
  }
});

it("keeps the initial pack byte-identical with repacking on and indexes only after planning", async () => {
  const root = mkdtempSync(join(tmpdir(), "bench-initial-"));
  const workspace = join(root, "workspace");
  mkdirSync(workspace);
  writeFileSync(
    join(workspace, "alpha.ts"),
    "export const alpha = 1;\n".repeat(100),
  );
  writeFileSync(
    join(workspace, "beta.ts"),
    "export function betaSymbol() {}\n".repeat(100),
  );
  let store = new EvidenceStore(root);
  try {
    const task = { id: "same", prompt: "repair alpha" };
    const off = await prepareContext(
      store,
      workspace,
      task,
      "agenthead",
      300,
      "workspace/",
      "edges",
    );
    store.close();
    rmSync(join(root, ".agenthead"), { recursive: true, force: true });
    store = new EvidenceStore(root);
    const on = await prepareContext(
      store,
      workspace,
      task,
      "agenthead",
      300,
      "workspace/",
      "edges",
      undefined,
      "fixed",
      true,
    );
    expect(JSON.stringify(on.pack)).toBe(JSON.stringify(off.pack));
    expect(on.input).toBe(off.input);
    expect(existsSync(join(workspace, ".agenthead/graph.db"))).toBe(false);
    const next = await on.repack("Edit betaSymbol()");
    expect(existsSync(join(workspace, ".agenthead/graph.db"))).toBe(true);
    expect(next.pack.layout).toBe("edges");
    expect(next.pack.localization).toBeUndefined();
  } finally {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
