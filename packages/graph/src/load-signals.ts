import {
  type GraphSignals,
  type WorkspaceBoundaryOptions,
} from "@agenthead/core";
import { GraphStore } from "./graph-store.js";

export interface LoadGraphSignalsOptions extends WorkspaceBoundaryOptions {
  /** Map evidence paths (for example workspace/src/a.ts) to graph paths. Must be idempotent. */
  mapPath?: (path: string) => string;
}

/** Best-effort, read-only snapshot of an existing, supported graph cache. */
export function loadGraphSignals(
  project: string,
  options: LoadGraphSignalsOptions = {},
): GraphSignals | undefined {
  try {
    const graph = new GraphStore(project, { ...options, readonly: true });
    try {
      const signals = graph.signals();
      const map = options.mapPath;
      if (!map) return signals;
      const mappedRoots = new WeakMap<readonly string[], readonly string[]>();
      const roots = (files: readonly string[]) => {
        if (!mappedRoots.has(files)) mappedRoots.set(files, files.map(map));
        return mappedRoots.get(files)!;
      };
      return {
        resolveTaskFiles: (task) =>
          signals.resolveTaskFiles(
            task.replace(/[\p{L}\p{N}_$@./\\-]+/gu, (path) => map(path)),
          ),
        distance: (from, to) => signals.distance(roots(from), map(to)),
        impacted: (files) => signals.impacted(roots(files)),
        outline: (file, hash) => signals.outline?.(map(file), hash),
        localize: (task, localizeOptions) => {
          if (!signals.localize) return undefined;
          // Candidates arrive under evidence paths and go back out under them.
          const original = new Map<string, string>();
          const mapped = (path: string) => {
            const graphPath = map(path);
            if (!original.has(graphPath)) original.set(graphPath, path);
            return graphPath;
          };
          // Hashes come first: their keys are evidence paths, which win over
          // the graph paths that task resolution may have put in seedFiles.
          let fileHashes: Record<string, string[]> | undefined;
          for (const [path, hashes] of Object.entries(
            localizeOptions?.fileHashes ?? {},
          )) {
            // Two evidence paths can map to one graph path; keep every hash.
            fileHashes ??= {};
            const graphPath = mapped(path);
            fileHashes[graphPath] = [
              ...(fileHashes[graphPath] ?? []),
              ...(typeof hashes === "string" ? [hashes] : hashes),
            ];
          }
          const result = signals.localize(
            task.replace(/[\p{L}\p{N}_$@./\\-]+/gu, (path) => map(path)),
            localizeOptions && {
              ...localizeOptions,
              seedFiles: localizeOptions.seedFiles?.map(mapped),
              seedScores:
                localizeOptions.seedScores &&
                Object.fromEntries(
                  Object.entries(localizeOptions.seedScores).map(
                    ([path, score]) => [mapped(path), score],
                  ),
                ),
              fileHashes,
            },
          );
          // With a mapper, candidates must be addressable by the caller's own
          // paths. A neighbour the caller holds no evidence for has no such
          // path (the mapper only goes one way), so it is dropped rather than
          // shown under a path of a different shape.
          const known = (file: string) => original.has(file);
          const back = (file: string) => original.get(file) ?? file;
          const keep = <T extends { file: string }>(entries: T[]) =>
            entries
              .filter((entry) => original.size === 0 || known(entry.file))
              .map((entry) => ({ ...entry, file: back(entry.file) }));
          return (
            result && {
              files: keep(result.files),
              symbols: keep(result.symbols),
              lines: keep(result.lines),
              stale: result.stale.map(back),
            }
          );
        },
      };
    } finally {
      graph.close();
    }
  } catch {
    // The graph is a rebuildable ranking hint. Storage, schema and snapshot
    // failures must not prevent packing the underlying evidence.
    return undefined;
  }
}
