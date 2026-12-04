import * as core from "@atelyohq/cortex-core";
import {
  approximateTokenCounter,
  CompressorRegistry,
  type EvidenceRecord,
  type EvidenceStore,
  type TaskPolicy,
  type TokenCounter,
} from "@atelyohq/cortex-core";

/**
 * The only place the MCP server touches the context pack builder.
 *
 * The request and result shapes below are the agreed `buildPack` contract.
 * TODO(#13): once core exports `buildPack`, this adapter calls it and the
 * local fallback can be deleted. Until then `packerFor` falls back to a
 * minimal greedy pack so the `pack` tool works.
 */
export interface PackRequest {
  task: string;
  candidates: readonly EvidenceRecord[];
  budget: number;
  policy?: TaskPolicy;
  tokenCounter?: TokenCounter;
}

export interface PackItem {
  id: string;
  mode: "full" | "view" | "omitted";
  text?: string;
  handle?: string;
  tokens: number;
}

export interface PackResult {
  items: PackItem[];
  usedTokens: number;
  omitted: number | readonly string[];
  noop: boolean;
}

export type Packer = (request: PackRequest) => PackResult;

type BuildPack = (request: PackRequest) => PackResult;

/** Keep candidate order, take each record whole or as its compressed view if it fits. */
function fallbackPacker(store: EvidenceStore): Packer {
  return ({ candidates, budget, tokenCounter = approximateTokenCounter }) => {
    const registry = new CompressorRegistry(store, tokenCounter);
    const items: PackItem[] = [];
    let usedTokens = 0;
    for (const record of candidates) {
      let item: PackItem = { id: record.id, mode: "omitted", tokens: 0 };
      try {
        const { view, handle, savedTokens } = registry.compress(record);
        const tokens = tokenCounter.count(view);
        if (usedTokens + tokens <= budget) {
          usedTokens += tokens;
          item =
            savedTokens > 0
              ? { id: record.id, mode: "view", text: view, handle, tokens }
              : { id: record.id, mode: "full", text: view, tokens };
        }
      } catch {
        // Binary or unstable evidence cannot be rendered as text: leave it out.
      }
      items.push(item);
    }
    return {
      items,
      usedTokens,
      omitted: items.filter((item) => item.mode === "omitted").length,
      noop: items.every((item) => item.mode !== "view"),
    };
  };
}

export function packerFor(store: EvidenceStore): Packer {
  const buildPack = (core as { buildPack?: BuildPack }).buildPack;
  return typeof buildPack === "function" ? buildPack : fallbackPacker(store);
}
