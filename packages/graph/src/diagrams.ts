import { createHash } from "node:crypto";
import type { FileGraph } from "./types.js";
import { createGraphSignals } from "./graph-signals.js";

export type DiagramKind = "modules" | "impact" | "overview";
export interface EvidenceAnnotation {
  count: number;
  stale: number;
  latest: string | null;
}
export interface DiagramOptions {
  kind: DiagramKind;
  target?: string;
  depth?: number;
  maxNodes?: number;
  /** Add contained declarations after file clustering, within the remaining budget. */
  symbols?: boolean;
  /** Detached metadata from EvidenceStore.fileEvidenceCounts. */
  evidence?: Readonly<Record<string, EvidenceAnnotation>>;
}
export interface DiagramNode {
  id: string;
  label: string;
  kind: "file" | "symbol" | "directory" | "cluster";
  group: string;
  files: string[];
  exports: string[];
  distance?: number;
  evidence?: EvidenceAnnotation;
}
export interface DiagramEdge {
  from: string;
  to: string;
  kind: "import" | "contains";
  weight: number;
}
export interface DiagramView {
  kind: DiagramKind;
  target?: string;
  nodes: DiagramNode[];
  edges: DiagramEdge[];
  stats: {
    indexedFiles: number;
    representedFiles: number;
    nodes: number;
    edges: number;
    importCount: number;
    unresolvedImports: number;
    clusteredNodes: number;
  };
}
const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const directory = (file: string) =>
  file.includes("/") ? file.slice(0, file.lastIndexOf("/")) : ".";
const top = (file: string) => {
  const parts = file.split("/");
  return parts[0] === "packages" && parts.length > 2
    ? parts.slice(0, 2).join("/")
    : parts.length > 1
      ? parts[0]!
      : ".";
};
export function diagramLimit(
  value: number | undefined,
  fallback: number,
  name: string,
  minimum = 0,
): number {
  const result = value ?? fallback;
  if (!Number.isSafeInteger(result) || result < minimum || result > 10000)
    throw new RangeError(`${name} must be an integer from ${minimum} to 10000`);
  return result;
}

// Read only cached syntax: no source extraction in the diagram pipeline.
function cachedExports(graph: FileGraph): string[] {
  return [
    ...graph.symbols
      .filter(
        (symbol) =>
          /^export\s/.test(symbol.outline?.signature ?? "") ||
          (graph.language === "python" &&
            !symbol.name.startsWith("_") &&
            symbol.name === symbol.qualifiedName),
      )
      .map((symbol) =>
        /^export default\s/.test(symbol.outline?.signature ?? "")
          ? "default"
          : symbol.name,
      ),
    ...graph.imports
      .filter((entry) => entry.kind === "export")
      .flatMap((entry) => entry.bindings.map((binding) => binding.local)),
  ];
}

/** Pure projection of GraphStore.snapshot(): never reads source or invokes a parser. */
export function buildDiagram(
  snapshot: readonly FileGraph[],
  options: DiagramOptions,
): DiagramView {
  if (!["modules", "impact", "overview"].includes(options.kind))
    throw new Error("Unknown diagram kind");
  const depth = diagramLimit(options.depth, 2, "depth");
  const cap = diagramLimit(options.maxNodes, 80, "maxNodes", 1);
  const graphs = [...snapshot].sort((a, b) => compare(a.file, b.file));
  const signals = createGraphSignals(graphs, (path) =>
    path.replaceAll("\\", "/").replace(/^\.\//, ""),
  );
  const target = options.target?.replaceAll("\\", "/").replace(/^\.\//, "");
  if (options.kind === "impact" && !target)
    throw new Error("Impact diagrams require a target path or symbol");
  // Exact paths/symbol names: do not tokenize a target containing spaces or punctuation.
  const roots = graphs
    .filter(
      (graph) =>
        graph.file === target ||
        graph.symbols.some(
          (symbol) => symbol.name === target || symbol.qualifiedName === target,
        ),
    )
    .map((graph) => graph.file);
  if (options.kind === "impact" && !roots.length)
    throw new Error(`No indexed path or symbol matches ${target}`);
  const distances = new Map(
    graphs.map(({ file }) => {
      const values = [
        signals.distance(roots, file),
        signals.dependentDistance(roots, file),
      ].filter((value): value is number => value !== undefined);
      return [file, values.length ? Math.min(...values) : Infinity];
    }),
  );
  const selected = graphs.filter(
    ({ file }) => options.kind !== "impact" || distances.get(file)! <= depth,
  );
  let nodes: DiagramNode[] = [];
  const fileNodes = new Map<string, string>();
  const rawEdges: DiagramEdge[] = [];
  for (const graph of selected) {
    const id =
      options.kind === "overview"
        ? `dir:${top(graph.file)}`
        : `file:${graph.file}`;
    fileNodes.set(graph.file, id);
    let node = nodes.find((entry) => entry.id === id);
    if (!node) {
      node = {
        id,
        label:
          options.kind === "overview"
            ? top(graph.file)
            : graph.file.split("/").at(-1)!,
        kind: options.kind === "overview" ? "directory" : "file",
        group: options.kind === "overview" ? "." : directory(graph.file),
        files: [],
        exports: [],
        ...(options.kind === "impact"
          ? { distance: distances.get(graph.file)! }
          : {}),
      };
      nodes.push(node);
    }
    node.files.push(graph.file);
    node.exports.push(...cachedExports(graph));
  }

  if (options.kind === "overview") {
    const names = new Map(
      graphs.map((graph) => [graph.file, new Set(cachedExports(graph))]),
    );
    // A monotone fixed point expands resolved wildcard re-exports, including cycles.
    let changed = true;
    while (changed) {
      changed = false;
      for (const graph of graphs)
        for (const entry of graph.imports) {
          if (entry.kind !== "export" || entry.bindings.length || !entry.target)
            continue;
          const exports = names.get(graph.file)!;
          for (const name of names.get(entry.target) ?? [])
            if (name !== "default" && !exports.has(name)) {
              exports.add(name);
              changed = true;
            }
        }
    }
    for (const node of nodes) {
      const entries = node.files.filter((file) =>
        /(?:^|\/)index\.(?:[cm]?[jt]s|tsx|jsx)$/.test(file),
      );
      if (!entries.length) continue;
      const shallowest = Math.min(
        ...entries.map((file) => file.split("/").length),
      );
      node.exports = entries
        .filter((file) => file.split("/").length === shallowest)
        .flatMap((file) => [...names.get(file)!]);
    }
  }
  for (const graph of selected)
    for (const entry of graph.imports) {
      const from = fileNodes.get(graph.file);
      const to = entry.target ? fileNodes.get(entry.target) : undefined;
      if (from && to) rawEdges.push({ from, to, kind: "import", weight: 1 });
    }
  const aliases = new Map(nodes.map((node) => [node.id, node.id]));
  const originalCount = nodes.length;
  // Symbols are folded into their file's cached exports before any clustering.
  // Protect the impact anchors and their immediate imports/dependents even when
  // they alone exceed the requested budget: the cap must not erase the question.
  const protectedNode = (node: DiagramNode) =>
    options.kind === "impact" && (node.distance ?? Infinity) <= 1;
  const merge = (group: string, members: DiagramNode[]) => {
    const chosen = [...members].sort((a, b) => compare(a.id, b.id));
    const id = `cluster:${createHash("sha256")
      .update(JSON.stringify(chosen.map((node) => node.id)))
      .digest("hex")}`;
    const files = [...new Set(chosen.flatMap((node) => node.files))].sort(
      compare,
    );
    const cluster: DiagramNode = {
      id,
      label: `${files.length} files`,
      kind: "cluster",
      group,
      files,
      exports: chosen.flatMap((node) => node.exports),
    };
    const levels = chosen.flatMap((node) =>
      node.distance === undefined ? [] : [node.distance],
    );
    if (levels.length) cluster.distance = Math.min(...levels);
    const ids = new Set(chosen.map((node) => node.id));
    for (const [key, value] of aliases)
      if (ids.has(value)) aliases.set(key, id);
    nodes = [...nodes.filter((node) => !ids.has(node.id)), cluster];
  };
  const atDepth = (group: string, level: number) =>
    level === 0 ? "." : group.split("/").slice(0, level).join("/");
  if (options.kind !== "impact") {
    // Apply each directory depth across the entire view before going shallower.
    // This avoids expanding one package while collapsing all of its peers.
    const deepest = Math.max(
      0,
      ...nodes.map((node) =>
        node.group === "." ? 0 : node.group.split("/").length,
      ),
    );
    for (let level = deepest; nodes.length > cap && level >= 0; level--) {
      const groups = new Map<string, DiagramNode[]>();
      for (const node of nodes) {
        if (
          level > 0 &&
          (node.group === "." || node.group.split("/").length < level)
        )
          continue;
        const group = atDepth(node.group, level);
        groups.set(group, [...(groups.get(group) ?? []), node]);
      }
      for (const [group, members] of groups)
        if (members.length > 1) merge(group, members);
    }
  } else {
    const degree = new Map(nodes.map((node) => [node.id, new Set<string>()]));
    for (const edge of rawEdges) {
      degree.get(edge.from)!.add(edge.to);
      degree.get(edge.to)!.add(edge.from);
    }
    while (nodes.length > cap) {
      const groups = new Map<string, DiagramNode[]>();
      for (const node of nodes.filter((node) => !protectedNode(node))) {
        let group = node.group;
        while (true) {
          groups.set(group, [...(groups.get(group) ?? []), node]);
          if (group === ".") break;
          group = directory(group);
        }
      }
      const connectivity = (members: DiagramNode[]) =>
        members.reduce(
          (sum, node) =>
            sum +
            [...aliases]
              .filter(([, id]) => id === node.id)
              .reduce((total, [id]) => total + (degree.get(id)?.size ?? 0), 0),
          0,
        );
      const farthest = (members: DiagramNode[]) =>
        Math.min(...members.map((node) => node.distance!));
      const candidates = [...groups]
        .filter(([, members]) => members.length > 1)
        .sort(
          (a, b) =>
            connectivity(a[1]) - connectivity(b[1]) ||
            farthest(b[1]) - farthest(a[1]) ||
            b[0].split("/").length - a[0].split("/").length ||
            compare(a[0], b[0]),
        );
      if (!candidates.length) break;
      merge(...candidates[0]!);
    }
  }
  const clusteredNodes = originalCount - nodes.length;
  // Optional detail must never force a file (especially the target) to cluster.
  if (options.kind === "impact" && options.symbols) {
    const expanded = selected
      .filter(
        (graph) => aliases.get(`file:${graph.file}`) === `file:${graph.file}`,
      )
      .sort(
        (a, b) =>
          distances.get(a.file)! - distances.get(b.file)! ||
          compare(a.file, b.file),
      );
    for (const graph of expanded) {
      for (const symbol of [...graph.symbols].sort(
        (a, b) =>
          a.line - b.line ||
          a.column - b.column ||
          compare(a.qualifiedName, b.qualifiedName),
      )) {
        if (nodes.length >= cap) break;
        const id = `symbol:${graph.file}:${symbol.line}:${symbol.column}:${symbol.qualifiedName}`;
        nodes.push({
          id,
          label: symbol.qualifiedName,
          kind: "symbol",
          group: directory(graph.file),
          files: [graph.file],
          exports: [],
          distance: distances.get(graph.file)!,
        });
        aliases.set(id, id);
        rawEdges.push({
          from: `file:${graph.file}`,
          to: id,
          kind: "contains",
          weight: 1,
        });
      }
    }
  }
  for (const node of nodes) {
    node.exports = [...new Set(node.exports)].sort(compare);
    if (options.evidence) {
      const annotations = node.files.flatMap((file) =>
        options.evidence?.[file] ? [options.evidence[file]!] : [],
      );
      const latest =
        annotations
          .flatMap((entry) => (entry.latest ? [entry.latest] : []))
          .sort(compare)
          .at(-1) ?? null;
      node.evidence = {
        count: annotations.reduce((sum, entry) => sum + entry.count, 0),
        stale: annotations.reduce((sum, entry) => sum + entry.stale, 0),
        latest,
      };
    }
  }
  const edges = new Map<string, DiagramEdge>();
  for (const edge of rawEdges) {
    const from = aliases.get(edge.from)!;
    const to = aliases.get(edge.to)!;
    if (from === to) continue;
    const key = JSON.stringify([from, to, edge.kind]);
    const existing = edges.get(key);
    if (existing) existing.weight += edge.weight;
    else edges.set(key, { ...edge, from, to });
  }
  const orderedEdges = [...edges.values()].sort(
    (a, b) =>
      compare(a.from, b.from) || compare(a.to, b.to) || compare(a.kind, b.kind),
  );
  return {
    kind: options.kind,
    ...(target && options.kind === "impact" ? { target } : {}),
    nodes: nodes.sort(
      (a, b) => compare(a.group, b.group) || compare(a.id, b.id),
    ),
    edges: orderedEdges,
    stats: {
      indexedFiles: graphs.length,
      representedFiles: selected.length,
      nodes: nodes.length,
      edges: orderedEdges.length,
      importCount: rawEdges.filter((edge) => edge.kind === "import").length,
      unresolvedImports: selected.reduce(
        (sum, graph) =>
          sum + graph.imports.filter((entry) => !entry.target).length,
        0,
      ),
      clusteredNodes,
    },
  };
}
