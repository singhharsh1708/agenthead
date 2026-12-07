import {
  ExcludedPathError,
  OutsideProjectError,
  StoreSourceError,
  type GraphSignals,
} from "@agenthead/core";
import { localize } from "./localize.js";
import type { FileGraph } from "./types.js";

type Edges = Map<string, Set<string>>;

/** Snapshot-based ranking signals; traversal is independent of SQLite row order. */
export function createGraphSignals(
  snapshot: readonly FileGraph[],
  normalize: (file: string) => string,
): GraphSignals & {
  dependentDistance(from: readonly string[], to: string): number | undefined;
} {
  const byFile = new Map(snapshot.map((graph) => [graph.file, graph]));
  const dependencies: Edges = new Map(
    snapshot.map(({ file }) => [file, new Set()]),
  );
  const dependents: Edges = new Map(
    snapshot.map(({ file }) => [file, new Set()]),
  );
  const symbols = new Map<string, Set<string>>();
  for (const graph of snapshot) {
    for (const { name, qualifiedName } of graph.symbols) {
      for (const key of [name, qualifiedName]) {
        if (!symbols.has(key)) symbols.set(key, new Set());
        symbols.get(key)!.add(graph.file);
      }
    }
    for (const { target } of graph.imports) {
      if (!target || !dependencies.has(target)) continue;
      dependencies.get(graph.file)!.add(target);
      dependents.get(target)!.add(graph.file);
    }
  }

  function knownFile(file: string): string | undefined {
    try {
      const path = normalize(file.replaceAll("\\", "/"));
      return dependencies.has(path) ? path : undefined;
    } catch (error) {
      if (
        error instanceof ExcludedPathError ||
        error instanceof OutsideProjectError ||
        error instanceof StoreSourceError
      )
        return undefined;
      throw error;
    }
  }

  const roots = (files: readonly string[]) =>
    [
      ...new Set(
        files.flatMap((file) => {
          const path = knownFile(file);
          return path ? [path] : [];
        }),
      ),
    ].sort();

  function walk(edges: Edges, files: readonly string[]): Map<string, number> {
    const queue = roots(files);
    const distances = new Map(queue.map((file) => [file, 0]));
    for (let index = 0; index < queue.length; index++) {
      const file = queue[index]!;
      for (const target of edges.get(file) ?? []) {
        if (distances.has(target)) continue;
        distances.set(target, distances.get(file)! + 1);
        queue.push(target);
      }
    }
    return distances;
  }

  // buildPack asks about many candidates from the same roots. Traverse once.
  const distances = new WeakMap<readonly string[], Map<string, number>>();
  const reverseDistances = new WeakMap<
    readonly string[],
    Map<string, number>
  >();
  return {
    dependentDistance(from, to) {
      const file = knownFile(to);
      if (!file) return undefined;
      if (!reverseDistances.has(from))
        reverseDistances.set(from, walk(dependents, from));
      return reverseDistances.get(from)!.get(file);
    },
    outline(file, hash) {
      const path = knownFile(file);
      const graph = path ? byFile.get(path) : undefined;
      if (!graph || graph.hash !== hash) return undefined;
      const lines = graph.symbols.flatMap((symbol) =>
        symbol.outline
          ? [
              `${"  ".repeat(symbol.outline.depth)}${symbol.line}: ${symbol.outline.signature}`,
            ]
          : [],
      );
      return lines.length
        ? `[Tree-sitter outline; recover for full file]\n${lines.join("\n")}`
        : undefined;
    },
    resolveTaskFiles(task) {
      const names = new Set(
        (task.match(/(?:[A-Za-z]:)?[\p{L}\p{N}_$@./\\-]+/gu) ?? []).map(
          (name) =>
            name.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.$/, ""),
        ),
      );
      const files = new Set<string>();
      for (const name of names) {
        const path = knownFile(name);
        if (path) files.add(path);
        for (const file of dependencies.keys())
          if (name && (file === name || file.endsWith("/" + name)))
            files.add(file);
        for (const file of symbols.get(name) ?? []) files.add(file);
      }
      return [...files].sort();
    },
    distance(fromFiles, toFile) {
      const file = knownFile(toFile);
      if (!file) return undefined;
      if (!distances.has(fromFiles))
        distances.set(fromFiles, walk(dependencies, fromFiles));
      return distances.get(fromFiles)!.get(file);
    },
    impacted(files) {
      return [...walk(dependents, files).keys()].sort();
    },
    localize(task, options) {
      return localize(
        { snapshot, dependencies, dependents, knownFile },
        task,
        options,
      );
    },
  };
}
