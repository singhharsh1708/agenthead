import {
  buildPack,
  type ContextPack,
  type EvidenceRecord,
  type EvidenceStore,
  type GraphSignals,
} from "@singhharsh1708/cortex-core";

export type {
  ContextPack,
  OmittedPackItem,
  PackItem,
} from "@singhharsh1708/cortex-core";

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
  },
  graphSignals?: GraphSignals,
): ContextPack {
  return buildPack({ ...request, store, graphSignals });
}
