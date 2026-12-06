import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  buildDiagram,
  diagramLimit,
  GraphStore,
  renderHtml,
  renderMermaid,
  renderSvg,
  type DiagramKind,
} from "@agenthead/graph";
import { emit, openStore, parse, UsageError, type Context } from "./context.js";

export function diagram(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {
    format: { type: "string", default: "mermaid" },
    depth: { type: "string" },
    "max-nodes": { type: "string" },
    out: { type: "string" },
    evidence: { type: "boolean" },
    symbols: { type: "boolean" },
  });
  const [kind, target] = positionals;
  if (
    !["modules", "impact", "overview"].includes(kind ?? "") ||
    positionals.length !== (kind === "impact" ? 2 : 1)
  )
    throw new UsageError(
      "diagram expects modules, impact <path|symbol>, or overview",
    );
  const render = { mermaid: renderMermaid, svg: renderSvg, html: renderHtml };
  if (!Object.hasOwn(render, values.format!))
    throw new UsageError("format must be mermaid, svg or html");
  let depth: number;
  let maxNodes: number;
  try {
    const number = (value: string | undefined) =>
      value === undefined
        ? undefined
        : /^\d+$/.test(value)
          ? Number(value)
          : NaN;
    depth = diagramLimit(number(values.depth), 2, "depth");
    maxNodes = diagramLimit(number(values["max-nodes"]), 80, "max-nodes", 1);
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
  // Same last-indexed facts that packing uses. Never silently refresh or parse.
  const graph = new GraphStore(ctx.cwd, { readonly: true });
  try {
    const snapshot = graph.snapshot();
    const store = values.evidence ? openStore(ctx) : undefined;
    try {
      const view = buildDiagram(snapshot, {
        kind: kind as DiagramKind,
        target,
        depth,
        maxNodes,
        symbols: values.symbols,
        ...(store
          ? {
              evidence: store.fileEvidenceCounts(
                snapshot.map((file) => file.file),
              ),
            }
          : {}),
      });
      const output = render[values.format as keyof typeof render](view);
      if (values.out)
        writeFileSync(resolve(ctx.cwd, values.out), output, "utf8");
      emit(
        ctx,
        values.json,
        {
          ...view,
          format: values.format,
          output,
          ...(values.out ? { out: values.out } : {}),
        },
        values.out
          ? `Wrote ${values.out} (${view.stats.nodes} nodes, ${view.stats.edges} edges).`
          : output.trimEnd(),
      );
    } finally {
      store?.close();
    }
  } finally {
    graph.close();
  }
}
