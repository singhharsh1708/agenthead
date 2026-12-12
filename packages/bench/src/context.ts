import { isUtf8 } from "node:buffer";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import {
  buildPack,
  repackAfterPlan,
  EvidenceStore,
  ExcludedPathError,
  type ContextPack,
  type EvidenceRecord,
  type PackItem,
  type PackLayout,
  type PackLocalize,
  type PackSizeMode,
  type PackStop,
  type RecoveryHandle,
} from "@agenthead/core";
import { GraphStore, loadGraphSignals } from "@agenthead/graph";
import type { Configuration } from "./runner.js";

/** A fixture file as the prepared input shows it. Omitted items have no text. */
export interface ContextItem {
  id: string;
  mode: PackItem["mode"];
  text?: string;
  /** Present on view and omitted items. */
  handle?: RecoveryHandle;
}

/**
 * How the AgentHead pack is sized. "fixed" fills the budget, as the bench always
 * did. "adaptive" treats the budget as a ceiling and stops when relevance drops.
 * "minimal" sends only the localized files, up to a small cap.
 */
export const PACK_SIZES = ["adaptive", "fixed", "minimal"] as const;
export type PackSize = (typeof PACK_SIZES)[number];

export function parsePackSize(value: string): PackSize {
  if (!(PACK_SIZES as readonly string[]).includes(value))
    throw new Error(`--pack-size must be one of: ${PACK_SIZES.join(", ")}`);
  return value as PackSize;
}

const coreSize: Record<PackSize, PackSizeMode> = {
  adaptive: "adaptive",
  fixed: "fill",
  minimal: "minimal",
};

const heading = "\n\nContext:\n";

/** The context items an agent reads in a prepared input. */
export function contextItems(input: string): ContextItem[] {
  // The JSON has no raw newline, so the last heading is the separator.
  return JSON.parse(input.slice(input.lastIndexOf(heading) + heading.length));
}

/** Snapshot the fixture's text files in stable path order, before agent work. */
async function collectEvidence(
  store: EvidenceStore,
  workspace: string,
  taskId: string,
  sourcePrefix: string,
  directory = "",
): Promise<EvidenceRecord[]> {
  const records: EvidenceRecord[] = [];
  const entries = await readdir(join(workspace, directory), {
    withFileTypes: true,
  });
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    if ([".git", ".agenthead", "node_modules"].includes(entry.name)) continue;
    const path = directory ? `${directory}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      records.push(
        ...(await collectEvidence(
          store,
          workspace,
          taskId,
          sourcePrefix,
          path,
        )),
      );
    } else if (entry.isFile()) {
      const bytes = await readFile(join(workspace, path));
      if (bytes.includes(0) || !isUtf8(bytes)) continue;
      const content = bytes.toString("utf8");
      try {
        records.push(
          store.put({
            id: path,
            kind: "source",
            content,
            source: {
              type: "file",
              path: `${sourcePrefix}${path}`,
              start_line: 1,
              end_line: content.split("\n").length,
            },
            provenance: "observed",
            produced_by: "agenthead-bench",
            task_id: taskId,
            // Relative ages should not depend on filesystem enumeration timing.
            extracted_at: "1970-01-01T00:00:00.000Z",
          }),
        );
      } catch (error) {
        if (!(error instanceof ExcludedPathError)) throw error;
      }
    }
  }
  return records;
}

export async function prepareContext(
  store: EvidenceStore,
  workspace: string,
  task: { id: string; prompt: string },
  configuration: Configuration,
  budget: number | "adaptive",
  sourcePrefix = "workspace/",
  layout: PackLayout = "ranked",
  /** Rank with graph localization as well; off by default. */
  localize?: PackLocalize,
  size: PackSize = "fixed",
  repackEnabled = false,
) {
  const candidates = await collectEvidence(
    store,
    workspace,
    task.id,
    sourcePrefix,
  );
  let pack =
    configuration === "agenthead"
      ? buildPack({
          task: task.prompt,
          candidates,
          budget: budget === "adaptive" ? undefined : budget,
          store,
          layout,
          localize,
          size: coreSize[size],
          graphSignals: loadGraphSignals(workspace, {
            mapPath: (path) =>
              sourcePrefix && path.startsWith(sourcePrefix)
                ? path.slice(sourcePrefix.length)
                : path,
          }),
        })
      : undefined;
  // A noop pack sends nothing extra, so the input is baseline's.
  const items =
    pack && !pack.noop
      ? pack.items.map((item) => ({
          id: item.id,
          mode: item.mode,
          ...(item.mode === "omitted" ? {} : { text: item.text }),
          ...("handle" in item ? { handle: item.handle } : {}),
        }))
      : candidates.map(({ id, content }) => ({
          id,
          mode: "full",
          text: content,
        }));
  return {
    input: `${task.prompt}${heading}${JSON.stringify(items)}`,
    pack,
    repack: async (plan: string) => {
      if (repackEnabled) {
        const graph = new GraphStore(workspace);
        try {
          await graph.index();
        } finally {
          graph.close();
        }
      }
      if (!pack) throw new Error("Plan repacking requires an AgentHead pack");
      const next = repackAfterPlan(
        {
          task: task.prompt,
          candidates,
          store,
          layout,
          size: coreSize[size],
          localize,
          graphSignals: loadGraphSignals(workspace, {
            mapPath: (path) =>
              sourcePrefix && path.startsWith(sourcePrefix)
                ? path.slice(sourcePrefix.length)
                : path,
          }),
        },
        pack,
        plan,
      );
      pack = next.pack;
      return next;
    },
  };
}

/** Most paths one attempt record lists, so a large checkout cannot bloat attempts.jsonl. */
export const PACK_RECORD_ITEMS = 500;
export const PACK_RECORD_OMITTED = 1000;
const LOCALIZED = 20;

/** What the AgentHead arm was shown, for diagnosing a pack that did not help. */
export interface PackRecord {
  /** The size mode asked for; absent in records from before it existed (fixed). */
  size?: PackSize;
  /** The size mode's own account of what it kept and why; absent for a fixed pack. */
  stop?: PackStop;
  /** Whether core sized the pack ("adaptive") or the caller gave a token budget. */
  budgetMode: "adaptive" | "fixed";
  budget: number;
  usedTokens: number;
  candidateTokens: number;
  /** "none": nothing was sent in place of a pack, so the attempt got baseline's input. */
  decision: "pack" | "none";
  reason: string;
  layout: string;
  /** Items sent as full text or views, in pack order. */
  items: {
    path: string;
    mode: "full" | "view";
    tokens: number;
    /** Position in the pack, from zero. */
    position: number;
    /** Importance among non-pinned candidates (1 is highest); absent when the pack was not ranked. */
    rank?: number;
    pinned?: true;
  }[];
  /** Paths left out of the pack; the agent can still read them. */
  omitted: string[];
  itemsTotal: number;
  omittedTotal: number;
  localization?:
    | { status: "fallback"; reason: string }
    | {
        status: "applied";
        files: { file: string; score: number; reasons: string[] }[];
        symbols: { file: string; name: string; line: number; score: number }[];
        symbolsTotal: number;
        linesTotal: number;
        stale: string[];
      };
}

const noopReasons: Record<string, string> = {
  small:
    "the candidates are too small for a pack to pay for itself, so none was sent",
  named_files:
    "the task names its files, so a pack would add nothing, and none was sent",
  no_relevant:
    "no candidate was relevant enough to send (adaptive or minimal pack size), so none was sent",
};

export function packRecord(
  pack: ContextPack,
  budget: number | "adaptive",
  size: PackSize = "fixed",
): PackRecord {
  const positions = new Map(pack.positions.map((p) => [p.id, p]));
  const sent = pack.items.filter((item) => item.mode !== "omitted");
  const omitted = [
    ...new Set([
      ...pack.omitted.map((item) => item.id),
      ...pack.items.filter((i) => i.mode === "omitted").map((i) => i.id),
    ]),
  ];
  const localization = pack.localization;
  return {
    ...(size === "fixed" ? {} : { size }),
    ...(pack.stop ? { stop: pack.stop } : {}),
    budgetMode: budget === "adaptive" ? "adaptive" : "fixed",
    budget: pack.budget,
    usedTokens: pack.usedTokens,
    candidateTokens: pack.candidateTokens,
    decision: pack.noop ? "none" : "pack",
    reason: pack.noop
      ? (noopReasons[pack.noopReason ?? ""] ?? "no pack was sent")
      : `a ${pack.budget}-token pack of ${pack.candidateTokens} candidate tokens${
          pack.omitted.length ? `, ${pack.omitted.length} files omitted` : ""
        }${pack.stop ? `; ${size} size stopped on ${pack.stop.reason} (${pack.stop.kept} kept, ${pack.stop.dropped} dropped)` : ""}`,
    layout: pack.layout,
    items: sent.slice(0, PACK_RECORD_ITEMS).map((item) => {
      const position = positions.get(item.id);
      return {
        path: item.id,
        mode: item.mode as "full" | "view",
        tokens: item.tokens,
        position: position?.position ?? pack.items.indexOf(item),
        ...(position?.rank === undefined ? {} : { rank: position.rank }),
        ...(position?.role === "pinned" ? { pinned: true as const } : {}),
      };
    }),
    omitted: omitted.slice(0, PACK_RECORD_OMITTED),
    itemsTotal: sent.length,
    omittedTotal: omitted.length,
    ...(localization
      ? {
          localization:
            localization.status === "fallback"
              ? { status: "fallback" as const, reason: localization.reason }
              : {
                  status: "applied" as const,
                  files: localization.files.slice(0, LOCALIZED).map((f) => ({
                    file: f.file,
                    score: f.score,
                    reasons: f.reasons.slice(0, 3),
                  })),
                  symbols: localization.symbols
                    .slice(0, LOCALIZED)
                    .map((x) => ({
                      file: x.file,
                      name: x.qualifiedName,
                      line: x.line,
                      score: x.score,
                    })),
                  symbolsTotal: localization.symbols.length,
                  linesTotal: localization.lines.length,
                  stale: localization.stale.slice(0, LOCALIZED),
                },
        }
      : {}),
  };
}
