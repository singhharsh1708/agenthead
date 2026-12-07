import { isUtf8 } from "node:buffer";
import {
  buildPack,
  type ContextPack,
  type EvidenceRecord,
  type EvidenceStore,
  type GraphSignals,
  type PackLayout,
  type PackLocalize,
} from "@agenthead/core";

export type { ContextPack, OmittedPackItem, PackItem } from "@agenthead/core";

/**
 * The only place the MCP server touches the context pack builder. The store is
 * always passed: without it, blob (tool_output) records cannot be resolved.
 * The builder derives the task policy itself.
 */
export function packContext(
  store: EvidenceStore,
  request: {
    task: string;
    candidates: readonly EvidenceRecord[];
    /** Leave it out for an adaptive budget and the noop decision. */
    budget?: number;
    /** Lead with pinned failures and source files with their recorded line ranges. */
    includeEditContext?: boolean;
    /** Item order; the default "ranked" is unchanged. */
    layout?: PackLayout;
    /** Rank with graph localization as well; off by default. */
    localize?: PackLocalize;
  },
  graphSignals?: GraphSignals,
): ContextPack {
  const candidates = request.candidates.filter((record) => {
    if (record.stale) return false;
    const bytes =
      record.content === null
        ? store.readRaw(record.blob_hash!)
        : Buffer.from(record.content);
    return !bytes.includes(0) && isUtf8(bytes);
  });
  return buildPack({ ...request, candidates, store, graphSignals });
}
