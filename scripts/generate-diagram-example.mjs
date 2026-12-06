import process from "node:process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildDiagram, GraphStore, renderSvg } from "@agenthead/graph";

// Use the same indexed facts as packing; do not refresh or parse a second time.
const graph = new GraphStore(process.cwd(), { readonly: true });
try {
  const snapshot = graph
    .snapshot()
    .filter(
      ({ file }) =>
        file.startsWith("packages/graph/src/") && !file.endsWith(".test.ts"),
    );
  const view = buildDiagram(snapshot, { kind: "modules", maxNodes: 40 });
  mkdirSync("docs/assets/diagrams", { recursive: true });
  writeFileSync(
    "docs/assets/diagrams/agenthead-graph.svg",
    renderSvg(view),
    "utf8",
  );
  process.stdout.write(JSON.stringify(view.stats) + "\n");
} finally {
  graph.close();
}
