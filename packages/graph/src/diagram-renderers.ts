import type { DiagramNode, DiagramView } from "./diagrams.js";

const escape = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
// Encode all punctuation, including Mermaid's directives, delimiters and newlines.
const mermaidLabel = (value: string) =>
  [...value]
    .map((char) =>
      /[\p{L}\p{N} /_.-]/u.test(char) ? char : `#${char.codePointAt(0)};`,
    )
    .join("");
function details(node: DiagramNode): string {
  return [
    node.label,
    `Directory: ${node.group}`,
    `Files: ${node.files.join(", ")}`,
    ...(node.exports.length ? [`Exports: ${node.exports.join(", ")}`] : []),
    ...(node.distance === undefined
      ? []
      : [`Dependency distance: ${node.distance}`]),
    ...(node.evidence
      ? [
          `Evidence: ${node.evidence.count}; recorded stale: ${node.evidence.stale}; latest: ${node.evidence.latest ?? "none"}`,
        ]
      : []),
  ].join("\n");
}

export function renderMermaid(view: DiagramView): string {
  const ids = new Map(view.nodes.map((node, index) => [node.id, `n${index}`]));
  const lines = ["flowchart LR"];
  const groups = [...new Set(view.nodes.map((node) => node.group))];
  for (const [index, group] of groups.entries()) {
    lines.push(`  subgraph g${index}["${mermaidLabel(group)}"]`);
    for (const node of view.nodes.filter((node) => node.group === group)) {
      const label = [
        node.label,
        ...(view.kind === "overview" && node.exports.length
          ? [
              `exports: ${node.exports.slice(0, 5).join(", ")}${node.exports.length > 5 ? ", …" : ""}`,
            ]
          : []),
        ...(node.evidence
          ? [`evidence: ${node.evidence.count}, stale: ${node.evidence.stale}`]
          : []),
      ].join(" | ");
      lines.push(`    ${ids.get(node.id)}["${mermaidLabel(label)}"]`);
    }
    lines.push("  end");
  }
  for (const edge of view.edges)
    lines.push(
      edge.kind === "contains"
        ? `  ${ids.get(edge.from)} -.-> ${ids.get(edge.to)}`
        : `  ${ids.get(edge.from)} -->|${edge.weight}| ${ids.get(edge.to)}`,
    );
  return lines.join("\n") + "\n";
}

interface Point {
  x: number;
  y: number;
}
/** Sugiyama-style: remove DFS back edges for ranking, longest-path layers,
 * then four barycenter sweeps within directory groups. Cycles remain visible. */
function layout(view: DiagramView): Map<string, Point> {
  const outgoing = new Map(
    view.nodes.map((node) => [
      node.id,
      view.edges.filter((edge) => edge.from === node.id).map((edge) => edge.to),
    ]),
  );
  const visited = new Set<string>();
  const order: string[] = [];
  // Iterative DFS avoids stack overflow on deep import chains.
  for (const node of view.nodes) {
    const stack: [string, boolean][] = [[node.id, false]];
    while (stack.length) {
      const [id, done] = stack.pop()!;
      if (done) {
        order.push(id);
        continue;
      }
      if (visited.has(id)) continue;
      visited.add(id);
      stack.push([id, true]);
      for (const target of [...(outgoing.get(id) ?? [])].reverse())
        if (!visited.has(target)) stack.push([target, false]);
    }
  }
  order.reverse();
  const position = new Map(order.map((id, index) => [id, index]));
  const rank = new Map(order.map((id) => [id, 0]));
  for (const id of order)
    for (const target of outgoing.get(id) ?? [])
      if (position.get(target)! > position.get(id)!)
        rank.set(target, Math.max(rank.get(target)!, rank.get(id)! + 1));
  const layers: DiagramNode[][] = [];
  for (const node of view.nodes) (layers[rank.get(node.id)!] ??= []).push(node);
  const rows = new Map<string, number>();
  const updateRows = () => {
    for (const layer of layers)
      layer.forEach((node, index) => rows.set(node.id, index));
  };
  updateRows();
  for (let sweep = 0; sweep < 4; sweep++) {
    const forward = sweep % 2 === 0;
    for (const layer of forward ? layers : [...layers].reverse()) {
      const barycenter = (id: string) => {
        const neighbors = view.edges.flatMap((edge) =>
          forward && edge.to === id
            ? [edge.from]
            : !forward && edge.from === id
              ? [edge.to]
              : [],
        );
        return neighbors.length
          ? neighbors.reduce((sum, neighbor) => sum + rows.get(neighbor)!, 0) /
              neighbors.length
          : rows.get(id)!;
      };
      const scores = new Map(
        layer.map((node) => [node.id, barycenter(node.id)]),
      );
      layer.sort((a, b) =>
        a.group < b.group
          ? -1
          : a.group > b.group
            ? 1
            : scores.get(a.id)! - scores.get(b.id)! ||
              position.get(a.id)! - position.get(b.id)!,
      );
      updateRows();
    }
  }
  return new Map(
    layers.flatMap((layer, column) =>
      layer.map(
        (node, row) =>
          [node.id, { x: 32 + column * 340, y: 64 + row * 124 }] as const,
      ),
    ),
  );
}

export function renderSvg(view: DiagramView): string {
  const points = layout(view);
  const width = Math.max(
    400,
    ...[...points.values()].map((point) => point.x + 310),
  );
  const height = Math.max(
    160,
    ...[...points.values()].map((point) => point.y + 116),
  );
  const lines = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="diagram-title">`,
    `<title id="diagram-title">AgentHead ${escape(view.kind)} diagram</title>`,
    `<desc>${escape(`${view.stats.representedFiles} files; ${view.stats.importCount} resolved imports. Arrows point from importer to dependency; dotted lines contain symbols.`)}</desc>`,
    '<defs><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse"><path d="M 0 0 L 10 5 L 0 10 z" fill="#64748b"/></marker></defs>',
    "<style>text{font-family:ui-monospace,monospace;fill:#172033}.edge{fill:none;stroke:#64748b}.node rect{fill:#f1f5f9;stroke:#94a3b8}.node:hover rect,.node:focus rect{fill:#dbeafe;stroke:#2563eb}.group{font-size:11px;fill:#475569}</style>",
    '<rect width="100%" height="100%" fill="white"/>',
  ];
  for (const edge of view.edges) {
    const from = points.get(edge.from)!;
    const to = points.get(edge.to)!;
    const x1 = from.x + 278;
    const y1 = from.y + 42;
    const x2 = to.x;
    const y2 = to.y + 42;
    const bend = x2 > x1 ? (x1 + x2) / 2 : Math.max(x1, x2) + 24;
    lines.push(
      `<path class="edge" d="M ${x1} ${y1} C ${bend} ${y1}, ${bend} ${y2}, ${x2} ${y2}" stroke-width="${Math.min(5, edge.weight)}"${edge.kind === "contains" ? ' stroke-dasharray="4 4"' : ""} marker-end="url(#arrow)"><title>${escape(`${edge.kind}: ${edge.weight}`)}</title></path>`,
    );
    if (edge.kind === "import")
      lines.push(
        `<text x="${bend}" y="${(y1 + y2) / 2 - 5}" font-size="11">${edge.weight}</text>`,
      );
  }
  for (const node of view.nodes) {
    const { x, y } = points.get(node.id)!;
    const short = (value: string) =>
      escape(value.length > 35 ? value.slice(0, 32) + "…" : value);
    const subtitle = node.evidence
      ? `evidence ${node.evidence.count} · stale ${node.evidence.stale}`
      : node.exports.length
        ? `exports: ${node.exports.join(", ")}`
        : `${node.kind} · ${node.files.length} file(s)${node.distance === undefined ? "" : ` · depth ${node.distance}`}`;
    lines.push(
      `<g class="node" tabindex="0"><title>${escape(details(node))}</title><text class="group" x="${x}" y="${y - 8}">${short(node.group)}</text><rect x="${x}" y="${y}" width="278" height="84" rx="8"/><text x="${x + 12}" y="${y + 30}" font-size="12">${short(node.label)}</text><text x="${x + 12}" y="${y + 58}" font-size="11">${short(subtitle)}</text></g>`,
    );
  }
  lines.push("</svg>");
  return lines.join("\n") + "\n";
}

/** No scripts, fonts, images or stylesheets to fetch. SVG titles provide hover details. */
export function renderHtml(view: DiagramView): string {
  return `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"><title>AgentHead ${escape(view.kind)} diagram</title><style>body{margin:24px;font-family:system-ui;color:#172033}main{overflow:auto;border:1px solid #cbd5e1}svg{display:block}p{color:#475569}</style></head><body><h1>AgentHead ${escape(view.kind)}</h1><p>${view.stats.representedFiles} files · ${view.stats.nodes} nodes · ${view.stats.importCount} resolved imports. Hover or focus a node for details. Arrows point to dependencies.</p><main>${renderSvg(view).replace(' xmlns="http://www.w3.org/2000/svg"', "")}</main></body></html>\n`;
}
