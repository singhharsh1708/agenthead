import { createHash } from "node:crypto";
import type {
  Localization,
  LocalizeOptions,
  WorkspaceBoundaryOptions,
} from "@agenthead/core";
import { GraphStore } from "./graph-store.js";

export type ProjectLocalization =
  | { status: "ok"; localization: Localization }
  | {
      status: "fallback";
      /**
       * no_graph: no readable graph cache. stale: indexed files changed on
       * disk. no_match: the graph holds nothing for the task.
       */
      reason: "no_graph" | "stale" | "no_match";
    };

/**
 * Localize a task against a project's existing graph, read-only. The graph is
 * a rebuildable hint, so a missing, unreadable or stale one is a fallback with
 * a reason rather than an error. Stale means the bytes on disk no longer match
 * what was indexed; run `agenthead graph index` to refresh.
 */
export function localizeProject(
  project: string,
  task: string,
  options: Omit<LocalizeOptions, "fileHashes"> & WorkspaceBoundaryOptions = {},
): ProjectLocalization {
  const { excludedPaths, ...localizeOptions } = options;
  let store: GraphStore;
  try {
    store = new GraphStore(project, { excludedPaths, readonly: true });
  } catch {
    return { status: "fallback", reason: "no_graph" };
  }
  try {
    const snapshot = store.snapshot();
    const fileHashes: Record<string, string> = {};
    for (const graph of snapshot) {
      try {
        fileHashes[graph.file] = createHash("sha256")
          .update(store.boundary.readSource(graph.file))
          .digest("hex");
      } catch {
        // A deleted or unreadable file cannot match its indexed hash.
        fileHashes[graph.file] = "missing";
      }
    }
    const found = store
      .signals()
      .localize?.(task, { ...localizeOptions, fileHashes });
    if (found) return { status: "ok", localization: found };
    // The provider refuses a graph when half or more of its files changed.
    const changed = snapshot.filter(
      (graph) => fileHashes[graph.file] !== graph.hash,
    ).length;
    return {
      status: "fallback",
      reason:
        changed > 0 && changed * 2 >= snapshot.length ? "stale" : "no_match",
    };
  } catch {
    return { status: "fallback", reason: "no_graph" };
  } finally {
    store.close();
  }
}
