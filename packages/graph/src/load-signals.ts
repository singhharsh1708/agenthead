import {
  type GraphSignals,
  type WorkspaceBoundaryOptions,
} from "@singhharsh1708/cortex-core";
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
