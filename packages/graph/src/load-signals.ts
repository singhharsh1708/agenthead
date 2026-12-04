import { existsSync } from "node:fs";
import {
  WorkspaceBoundary,
  type GraphSignals,
  type WorkspaceBoundaryOptions,
} from "@atelyohq/cortex-core";
import { GraphStore } from "./graph-store.js";

/** Use an existing index without indexing sources or creating a new database. */
export function loadGraphSignals(
  project: string,
  options: WorkspaceBoundaryOptions = {},
): GraphSignals | undefined {
  const boundary = new WorkspaceBoundary(project, options);
  if (!existsSync(boundary.resolveStorage(".cortex/graph.db")))
    return undefined;
  const graph = new GraphStore(project, options);
  try {
    return graph.signals();
  } finally {
    graph.close();
  }
}
