import {
  type GraphSignals,
  type WorkspaceBoundaryOptions,
} from "@atelyohq/cortex-core";
import { GraphStore } from "./graph-store.js";

/** Best-effort, read-only snapshot of an existing, supported graph cache. */
export function loadGraphSignals(
  project: string,
  options: WorkspaceBoundaryOptions = {},
): GraphSignals | undefined {
  try {
    const graph = new GraphStore(project, { ...options, readonly: true });
    try {
      return graph.signals();
    } finally {
      graph.close();
    }
  } catch {
    // The graph is a rebuildable ranking hint. Storage, schema and snapshot
    // failures must not prevent packing the underlying evidence.
    return undefined;
  }
}
