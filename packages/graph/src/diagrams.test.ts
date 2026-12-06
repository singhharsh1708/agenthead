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
    expect(view.nodes.find((node) => node.label === "ts/main.ts")?.group).toBe(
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
        expect(view.nodes.length).toBeLessThanOrEqual(maxNodes);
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

  it("clusters smaller directories before larger ones and is independent of entry ordering", () => {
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
      expect(view.nodes[0]?.evidence).toEqual(evidence["ts/math.ts"]);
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
