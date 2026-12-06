import { cpSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvidenceStore } from "@agenthead/core";
import {
  buildDiagram,
  GraphStore,
  renderHtml,
  renderMermaid,
  renderSvg,
  type FileGraph,
} from "./index.js";

const fixture = fileURLToPath(
  new URL("../test-fixtures/repo", import.meta.url),
);
let project: string;
let graph: GraphStore;
let snapshot: FileGraph[];
beforeEach(async () => {
  project = mkdtempSync(join(tmpdir(), "agenthead-diagram-"));
  cpSync(fixture, project, { recursive: true });
  graph = new GraphStore(project);
  await graph.index();
  snapshot = graph.snapshot();
});
afterEach(() => {
  graph.close();
  rmSync(project, { recursive: true, force: true });
});
const files = (view: ReturnType<typeof buildDiagram>) =>
  [...new Set(view.nodes.flatMap((node) => node.files))].sort();

describe("diagram projections of the existing graph fixtures", () => {
  it("groups modules and counts import statements, rather than bindings", () => {
    const view = buildDiagram(snapshot, { kind: "modules" });
    expect(view.nodes).toHaveLength(7);
    expect(view.nodes.find((node) => node.label === "main.ts")?.group).toBe(
      "ts",
    );
    expect(
      view.edges.find(
        (edge) =>
          edge.from === "file:py/shop/app.py" &&
          edge.to === "file:py/shop/helpers.py",
      )?.weight,
    ).toBe(3);
    expect(
      view.edges.find(
        (edge) =>
          edge.from === "file:ts/main.ts" && edge.to === "file:ts/math.ts",
      )?.weight,
    ).toBe(1);
    expect(view.stats.importCount).toBe(7);
    expect(view.stats.unresolvedImports).toBe(0);
  });

  it("renders deterministic Mermaid and SVG snapshots without changing data", () => {
    const view = buildDiagram(snapshot, { kind: "modules" });
    expect(renderMermaid(view)).toMatchSnapshot();
    expect(renderSvg(view)).toMatchSnapshot();
    const reversed = buildDiagram([...snapshot].reverse(), { kind: "modules" });
    expect(reversed).toEqual(view);
    expect(renderSvg(reversed)).toBe(renderSvg(view));
    expect(graph.snapshot()).toEqual(snapshot);
  });

  it("projects overview packages with their cached exports and weighted cross-directory edges", () => {
    const view = buildDiagram(snapshot, { kind: "overview" });
    expect(view.nodes.map((node) => node.label)).toEqual(["py", "ts"]);
    expect(view.nodes.find((node) => node.label === "ts")?.exports).toEqual(
      expect.arrayContaining(["Value", "double", "View", "run"]),
    );
    expect(view.edges).toEqual([]);
    const cross = structuredClone(snapshot);
    cross.find((file) => file.file === "ts/main.ts")!.imports[0]!.target =
      "py/shop/helpers.py";
    expect(buildDiagram(cross, { kind: "overview" }).edges).toEqual([
      { from: "dir:ts", to: "dir:py", kind: "import", weight: 1 },
    ]);
  });

  it("prefers main index exports and follows resolved wildcard re-exports, including cycles", async () => {
    writeFileSync(
      join(project, "ts/index.ts"),
      'export { double as twice } from "./math"; export * from "./view";',
    );
    writeFileSync(
      join(project, "ts/view.tsx"),
      'export * from "./index"; export function View() {} export default class Hidden {}',
    );
    await graph.index();
    const view = buildDiagram(graph.snapshot(), { kind: "overview" });
    expect(view.nodes.find((node) => node.label === "ts")?.exports).toEqual([
      "View",
      "twice",
    ]);
  });

  it("uses forward and reverse graph distance with strict impact depth limits", () => {
    for (const [depth, expected] of [
      [0, ["ts/math.ts"]],
      [1, ["ts/legacy.cjs", "ts/main.ts", "ts/math.ts"]],
      [2, ["ts/legacy.cjs", "ts/main.ts", "ts/math.ts", "ts/view.tsx"]],
    ] as const) {
      const view = buildDiagram(snapshot, {
        kind: "impact",
        target: "ts/math.ts",
        depth,
      });
      expect(files(view)).toEqual(expected);
      expect(view.nodes.every((node) => node.distance! <= depth)).toBe(true);
    }
    expect(
      files(
        buildDiagram(snapshot, {
          kind: "impact",
          target: "ts/view.tsx",
          depth: 1,
        }),
      ),
    ).toEqual(["ts/main.ts", "ts/view.tsx"]);
    const symbol = buildDiagram(snapshot, {
      kind: "impact",
      target: "Counter.run",
      depth: 0,
      symbols: true,
    });
    expect(files(symbol)).toEqual(["py/shop/helpers.py", "ts/math.ts"]);
    expect(
      symbol.nodes.some(
        (node) => node.kind === "symbol" && node.label === "Counter.run",
      ),
    ).toBe(true);
    expect(symbol.edges.some((edge) => edge.kind === "contains")).toBe(true);
  });

  it.each([1, 2, 3, 5, 7])(
    "caps nodes at %i without dropping represented files",
    (maxNodes) => {
      for (const kind of ["modules", "impact", "overview"] as const) {
        const options = { kind, target: "double", depth: 20, maxNodes };
        const view = buildDiagram(snapshot, options);
        if (kind === "impact") {
          expect(
            view.nodes
              .filter((node) => node.distance! <= 1)
              .every((node) => node.kind === "file"),
          ).toBe(true);
          expect(view.nodes.length).toBeLessThanOrEqual(
            Math.max(
              maxNodes,
              view.nodes.filter((node) => node.distance! <= 1).length + 1,
            ),
          );
        } else expect(view.nodes.length).toBeLessThanOrEqual(maxNodes);
        expect(files(view)).toEqual(snapshot.map((file) => file.file));
        const ids = new Set(view.nodes.map((node) => node.id));
        expect(
          view.edges.every(
            (edge) =>
              ids.has(edge.from) && ids.has(edge.to) && edge.from !== edge.to,
          ),
        ).toBe(true);
        expect(buildDiagram([...snapshot].reverse(), options)).toEqual(view);
      }
    },
  );

  it("clusters directory depths evenly across packages and is independent of entry ordering", () => {
    const view = buildDiagram(snapshot, { kind: "modules", maxNodes: 6 });
    expect(
      view.nodes
        .filter((node) => node.kind === "cluster")
        .map((node) => node.group),
    ).toEqual(["py/shop"]);
    expect(view.nodes.filter((node) => node.kind === "file")).toHaveLength(4);
    const shuffled = snapshot
      .map((file) => ({
        ...file,
        symbols: [...file.symbols].reverse(),
        imports: [...file.imports].reverse(),
      }))
      .reverse();
    expect(
      buildDiagram(shuffled, { kind: "impact", target: "double", maxNodes: 3 }),
    ).toEqual(
      buildDiagram(snapshot, { kind: "impact", target: "double", maxNodes: 3 }),
    );
  });

  it("collapses peer packages at the same directory depth together", () => {
    const balanced = ["alpha", "beta"].flatMap((name) =>
      Array.from({ length: 4 }, (_, i) => ({
        ...snapshot[0]!,
        file: `packages/${name}/src/file${i}.ts`,
        symbols: [],
        imports: [],
      })),
    );
    const view = buildDiagram(balanced, { kind: "modules", maxNodes: 6 });
    expect(
      view.nodes.map((node) => ({
        kind: node.kind,
        group: node.group,
        files: node.files.length,
      })),
    ).toEqual([
      { kind: "cluster", group: "packages/alpha/src", files: 4 },
      { kind: "cluster", group: "packages/beta/src", files: 4 },
    ]);
  });

  it("folds declarations before clustering and keeps impact anchors and direct edges even below the cap", () => {
    const heavy = structuredClone(snapshot);
    const target = heavy.find((file) => file.file === "ts/math.ts")!;
    const declaration = target.symbols[0]!;
    target.symbols = Array.from({ length: 120 }, (_, i) => ({
      ...declaration,
      name: `symbol${i}`,
      qualifiedName: `symbol${i}`,
      line: i + 1,
    }));
    for (const options of [
      {},
      { maxNodes: 1 },
      { maxNodes: 3, symbols: true },
    ]) {
      const view = buildDiagram(heavy, {
        kind: "impact",
        target: target.file,
        ...options,
      });
      for (const file of ["ts/math.ts", "ts/main.ts", "ts/legacy.cjs"])
        expect(
          view.nodes.find((node) => node.id === `file:${file}`),
        ).toMatchObject({ kind: "file", files: [file] });
      expect(view.edges).toEqual(
        expect.arrayContaining([
          {
            from: "file:ts/main.ts",
            to: "file:ts/math.ts",
            kind: "import",
            weight: 1,
          },
          {
            from: "file:ts/legacy.cjs",
            to: "file:ts/math.ts",
            kind: "import",
            weight: 1,
          },
        ]),
      );
      expect(view.nodes.some((node) => node.kind === "symbol")).toBe(false);
    }
    const expanded = buildDiagram(heavy, {
      kind: "impact",
      target: target.file,
      symbols: true,
    });
    expect(expanded.nodes).toHaveLength(80);
    expect(expanded.edges.some((edge) => edge.kind === "contains")).toBe(true);
  });

  it("merges the least-connected, farthest impact groups first", () => {
    const fixture = (file: string, targets: string[]): FileGraph => ({
      ...snapshot[0]!,
      file,
      symbols: [],
      imports: targets.map((target) => ({
        ...snapshot.find((graph) => graph.imports.length)!.imports[0]!,
        file,
        target,
      })),
    });
    const graphs = [
      fixture("target.ts", ["near.ts"]),
      fixture("near.ts", ["busy/a.ts", "busy/b.ts", "distant/a.ts"]),
      fixture("busy/a.ts", ["busy/b.ts"]),
      fixture("busy/b.ts", []),
      fixture("distant/a.ts", ["distant/b.ts", "remote/a.ts"]),
      fixture("distant/b.ts", []),
      fixture("remote/a.ts", ["remote/b.ts"]),
      fixture("remote/b.ts", []),
    ];
    const view = buildDiagram(graphs, {
      kind: "impact",
      target: "target.ts",
      depth: 5,
      maxNodes: 7,
    });
    expect(
      view.nodes
        .filter((node) => node.kind === "cluster")
        .map((node) => node.group),
    ).toEqual(["remote"]);
    expect(files(view)).toEqual(graphs.map((graph) => graph.file).sort());
    const tied = [
      fixture("target.ts", ["near.ts"]),
      fixture("near.ts", ["close/a.ts", "bridge.ts"]),
      fixture("close/a.ts", ["close/b.ts"]),
      fixture("close/b.ts", []),
      fixture("bridge.ts", ["remote/a.ts"]),
      fixture("remote/a.ts", ["remote/b.ts"]),
      fixture("remote/b.ts", []),
    ];
    expect(
      buildDiagram(tied, {
        kind: "impact",
        target: "target.ts",
        depth: 4,
        maxNodes: 6,
      })
        .nodes.filter((node) => node.kind === "cluster")
        .map((node) => node.group),
    ).toEqual(["remote"]);
  });

  it("places overview dependencies in layers and labels a directory box once", () => {
    const chain = structuredClone(snapshot.slice(0, 3));
    chain.forEach((graph, i) => {
      graph.file = `packages/p${i}/index.ts`;
      graph.imports =
        i < 2
          ? [
              {
                ...snapshot.find((graph) => graph.imports.length)!.imports[0]!,
                file: graph.file,
                target: `packages/p${i + 1}/index.ts`,
              },
            ]
          : [];
    });
    const svg = renderSvg(buildDiagram(chain, { kind: "overview" }));
    const columns = [
      ...svg.matchAll(/<g class="node"[^]*?<rect x="(\d+)"/g),
    ].map((match) => Number(match[1]));
    expect(columns).toEqual([32, 392, 752]);
    const siblings = chain.map((graph, i) => ({
      ...graph,
      file: `src/file${i}.ts`,
      imports: [],
    }));
    const modules = renderSvg(buildDiagram(siblings, { kind: "modules" }));
    expect(modules.match(/class="cluster-box"/g)).toHaveLength(1);
    expect(modules.match(/class="group"/g)).toHaveLength(1);
    expect(modules).toContain(">file0.ts</text>");
    expect(modules).toContain("prefers-color-scheme:light");
    for (const color of ["#0b0d10", "#171d23", "#9ee4ce", "#f5f7f8"])
      expect(modules).toContain(color);
  });

  it("skips graph files excluded by the evidence store while preserving other annotations", () => {
    const store = new EvidenceStore(project, {
      excludedPaths: [/^ts\/math\.ts$/],
    });
    try {
      const evidence = store.fileEvidenceCounts(
        snapshot.map((graph) => graph.file),
      );
      expect(evidence).not.toHaveProperty("ts/math.ts");
      expect(evidence["ts/main.ts"]).toEqual({
        count: 0,
        stale: 0,
        latest: null,
      });
      const view = buildDiagram(snapshot, { kind: "modules", evidence });
      expect(files(view)).toEqual(snapshot.map((graph) => graph.file));
    } finally {
      store.close();
    }
  });

  it("keeps a cycle visible and its layout deterministic", () => {
    const cyclic = structuredClone(snapshot);
    cyclic
      .find((file) => file.file === "ts/math.ts")!
      .imports.push({
        ...cyclic.find((file) => file.file === "ts/main.ts")!.imports[0]!,
        file: "ts/math.ts",
        target: "ts/view.tsx",
      });
    const view = buildDiagram(cyclic, { kind: "modules" });
    expect(view.edges).toHaveLength(6);
    expect(renderSvg(view)).toBe(
      renderSvg(buildDiagram([...cyclic].reverse(), { kind: "modules" })),
    );
    expect(renderSvg(view).match(/class="edge"/g)).toHaveLength(
      view.edges.length,
    );
  });

  it("uses core evidence counts, preserves recorded staleness, and aggregates each file once", () => {
    const store = new EvidenceStore(project);
    try {
      for (const [id, extracted_at] of [
        ["old", "2026-01-01T00:00:00Z"],
        ["new", "2026-01-02T00:00:00Z"],
      ])
        store.put({
          id,
          extracted_at,
          kind: "source",
          content: "export function double() {}",
          source: {
            type: "file",
            path: "ts/math.ts",
            start_line: 1,
            end_line: 1,
          },
          provenance: "observed",
          produced_by: "test",
          task_id: "diagram",
        });
      const before = store.stats();
      const evidence = store.fileEvidenceCounts(
        snapshot.map((file) => file.file),
      );
      expect(evidence["ts/math.ts"]).toEqual({
        count: 2,
        stale: 0,
        latest: "2026-01-02T00:00:00Z",
      });
      writeFileSync(join(project, "ts/math.ts"), "changed");
      expect(
        store.fileEvidenceCounts(["ts/math.ts"])["ts/math.ts"]?.stale,
      ).toBe(0);
      expect(store.stats()).toEqual(before);
      const view = buildDiagram(snapshot, {
        kind: "impact",
        target: "double",
        maxNodes: 1,
        evidence,
      });
      expect(
        view.nodes.find((node) => node.id === "file:ts/math.ts")?.evidence,
      ).toEqual(evidence["ts/math.ts"]);
      store.markStale("ts/math.ts");
      expect(
        store.fileEvidenceCounts(["ts/math.ts"])["ts/math.ts"]?.stale,
      ).toBe(2);
      expect(() => store.fileEvidenceCounts(["../outside.ts"])).toThrow();
      store.addSecretPatterns([
        { type: "diagram-date", pattern: /2026-01-02/g },
      ]);
      expect(
        store.fileEvidenceCounts(["ts/math.ts"])["ts/math.ts"]?.latest,
      ).toBe("[REDACTED:diagram-date]T00:00:00Z");
    } finally {
      store.close();
    }
  });

  it("produces self-contained HTML with escaped hover data and no external URLs", () => {
    const view = buildDiagram(snapshot, { kind: "overview" });
    view.nodes[0]!.label = '<script>alert("x")</script> %%{init: bad}';
    const html = renderHtml(view);
    expect(html).not.toMatch(/https?:\/\/|<script|<link|<img|\son\w+=/i);
    expect(html).toContain("&lt;script&gt;");
    expect(html).toContain("default-src 'none'");
    expect(html).toContain('tabindex="0"');
    expect(renderMermaid(view)).not.toContain("%%{");
  });

  it("handles empty graphs and rejects invalid targets and numeric limits", () => {
    expect(buildDiagram([], { kind: "overview" }).stats.nodes).toBe(0);
    expect(renderSvg(buildDiagram([], { kind: "modules" }))).toContain(
      'viewBox="0 0 400 160"',
    );
    expect(() => buildDiagram(snapshot, { kind: "impact" })).toThrow(/target/);
    expect(() =>
      buildDiagram(snapshot, { kind: "impact", target: "missing" }),
    ).toThrow(/No indexed/);
    for (const maxNodes of [0, -1, 1.5, Infinity, 10001])
      expect(() =>
        buildDiagram(snapshot, { kind: "modules", maxNodes }),
      ).toThrow(/maxNodes/);
    expect(() =>
      buildDiagram(snapshot, { kind: "impact", target: "double", depth: -1 }),
    ).toThrow(/depth/);
  });
});
