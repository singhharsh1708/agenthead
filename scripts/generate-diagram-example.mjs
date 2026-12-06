import process from "node:process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildDiagram, GraphStore, renderSvg } from "@agenthead/graph";

// Use the same indexed facts as packing; refresh explicitly with graph index.
const graph = new GraphStore(process.cwd(), { readonly: true });
try {
  const snapshot = graph.snapshot();
  mkdirSync("docs/assets/diagrams", { recursive: true });
  for (const kind of ["modules", "overview", "impact"]) {
    const view = buildDiagram(snapshot, {
      kind,
      ...(kind === "impact"
        ? { target: "packages/graph/src/diagrams.ts" }
        : {}),
    });
    writeFileSync(
      `docs/assets/diagrams/agenthead-${kind}.svg`,
      renderSvg(view),
      "utf8",
    );
    process.stdout.write(JSON.stringify({ kind, ...view.stats }) + "\n");
  }
} finally {
  graph.close();
}
