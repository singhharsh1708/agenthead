/**
 * Graph localization: ranked file, symbol and line candidates for a task.
 * Core only defines the shapes; a graph provider computes them (see
 * `GraphSignals.localize`) and `buildPack` uses them as one ranking feature.
 */

/** Settings for one localization. Every field is optional. */
export interface LocalizeOptions {
  /** Files kept by the file stage. Default 8. */
  files?: number;
  /** Symbols kept by the function stage. Default 15. */
  symbols?: number;
  /** Import and dependent edges followed from each seed file. Default 2. */
  hops?: number;
  /** Extra seed files, for example the files the task names. */
  seedFiles?: readonly string[];
  /**
   * File path to the caller's own match score for the task, for example from
   * reading the file's text, which the graph does not hold. The scale is the
   * caller's; the strongest match seeds as strongly as a path the task names.
   */
  seedScores?: Readonly<Record<string, number>>;
  /**
   * File path to the SHA-256 of each whole-file copy the caller holds. A graph
   * entry matching none of a path's hashes is stale and is not ranked. If half
   * or more of the files the caller named are stale, the provider returns no
   * files and lists them in `stale`.
   */
  fileHashes?: Readonly<Record<string, string | readonly string[]>>;
}

export interface FileCandidate {
  file: string;
  /** Higher is better; comparable within one localization only. */
  score: number;
  reasons: string[];
}

export interface SymbolCandidate {
  file: string;
  name: string;
  qualifiedName: string;
  kind: string;
  /** One-based, inclusive. */
  line: number;
  endLine: number;
  score: number;
  reasons: string[];
}

/** A span inside a kept symbol that mentions a task identifier or stack frame. */
export interface LineCandidate {
  file: string;
  symbol: string;
  /** One-based, inclusive. */
  startLine: number;
  endLine: number;
  reasons: string[];
}

export interface Localization {
  files: FileCandidate[];
  symbols: SymbolCandidate[];
  lines: LineCandidate[];
  /**
   * Supplied files whose graph entry matched none of their hashes; they were
   * not ranked. With no files, the graph as a whole was judged stale.
   */
  stale: string[];
}

export const DEFAULT_LOCALIZE_FILES = 8;
export const DEFAULT_LOCALIZE_SYMBOLS = 15;
export const DEFAULT_LOCALIZE_HOPS = 2;

/** Why a pack carries no localization even though it was requested. */
export type LocalizationFallback =
  "no_graph" | "stale" | "unavailable" | "error";

/** What a pack records when localization was requested. */
export type PackLocalization =
  | ({ mode: "graph"; status: "applied" } & Localization)
  | { mode: "graph"; status: "fallback"; reason: LocalizationFallback };
