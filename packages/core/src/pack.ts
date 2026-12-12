import { isUtf8 } from "node:buffer";
import { stripVTControlCharacters } from "node:util";
import { sha256 } from "./blobs.js";
import {
  approximateTokenCounter,
  tokenContentKind,
  CompressorRegistry,
  type CompressionSource,
  type TokenCounter,
} from "./compressors.js";
import type {
  EvidenceKind,
  EvidenceRecord,
  EvidenceSource,
  EvidenceStore,
  RecoveryHandle,
} from "./evidence-store.js";
import {
  DEFAULT_LOCALIZE_FILES,
  DEFAULT_LOCALIZE_SYMBOLS,
  type Localization,
  type LocalizeOptions,
  type PackLocalization,
} from "./localize.js";
import {
  buildPositions,
  DEFAULT_PACK_LAYOUT,
  splitEdges,
  type PackLayout,
  type PackPosition,
} from "./layout.js";
import { classifyTask, policyFor, type OutputStyle } from "./router.js";

/** Pack ranking, compression and noop settings, independent of task routing. */
export interface PackPolicy {
  /** Defaults to the task router's retention levels. */
  kindWeights: Partial<Record<EvidenceKind, number>>;
  minSavingsTokens: number;
  minSavingsRatio: number;
  /**
   * Send no pack when the candidates hold fewer tokens than this. Defaults to
   * DEFAULT_NOOP_BELOW_TOKENS with an adaptive budget, and 0 (never) with an
   * explicit one.
   */
  noopBelowTokens: number;
  /**
   * Send no pack when every pinned candidate is a file the task names. On by
   * default with an adaptive budget, off with an explicit one.
   */
  noopNamedFiles: boolean;
}

/**
 * How a pack is sized within its budget.
 *
 * - `fill` (the default, and what `agenthead pack` does) adds evidence in rank
 *   order until the budget is used.
 * - `adaptive` treats the budget as a ceiling and stops adding evidence when
 *   relevance drops: below `relCutoff` times the top score, below `minScore`,
 *   or at the first score gap larger than `kneeGap` times the top score.
 *   Pinned evidence stays. A pack may be near empty.
 * - `minimal` keeps pinned evidence and only the files graph localization
 *   names (the best lexical matches when there is no graph), up to
 *   `minimalTokens`.
 */
export type PackSizeMode = "fill" | "adaptive" | "minimal";

export interface PackSizeOptions {
  mode?: PackSizeMode;
  /** Adaptive: keep items scoring at least this share of the top score. */
  relCutoff?: number;
  /** Adaptive: keep nothing scoring below this, whatever the top score is. */
  minScore?: number;
  /** Adaptive: stop at a gap between neighbouring scores above this share of the top score. */
  kneeGap?: number;
  /** Minimal: the evidence token cap. */
  minimalTokens?: number;
  /** Minimal: the most files kept. */
  minimalFiles?: number;
}

export const DEFAULT_PACK_REL_CUTOFF = 0.3;
export const DEFAULT_PACK_MIN_SCORE = 3;
export const DEFAULT_PACK_KNEE_GAP = 0.4;
export const DEFAULT_MINIMAL_TOKENS = 1_500;
export const DEFAULT_MINIMAL_FILES = 5;

/** Why a sized pack holds what it holds. */
export interface PackStop {
  mode: "adaptive" | "minimal";
  /**
   * budget: the budget left evidence out. cutoff and knee: relevance dropped
   * first. minimal: only localized files were wanted. all: nothing was cut.
   */
  reason: "all" | "budget" | "cutoff" | "knee" | "minimal";
  /** Adaptive: the score an unpinned item needed, and the best score. */
  threshold?: number;
  topScore?: number;
  /** Minimal: where the files came from. */
  source?: "graph" | "lexical";
  /** Unpinned items the sizing kept. */
  kept: number;
  /** Items left out by relevance, not listed as omitted: the agent can still read them. */
  dropped: number;
}

function resolveSize(size: PackSizeMode | PackSizeOptions | undefined) {
  const options = typeof size === "string" ? { mode: size } : (size ?? {});
  const mode = options.mode ?? "fill";
  if (!["fill", "adaptive", "minimal"].includes(mode))
    throw new RangeError("Pack size must be fill, adaptive or minimal");
  const resolved = {
    mode,
    relCutoff: options.relCutoff ?? DEFAULT_PACK_REL_CUTOFF,
    minScore: options.minScore ?? DEFAULT_PACK_MIN_SCORE,
    kneeGap: options.kneeGap ?? DEFAULT_PACK_KNEE_GAP,
    minimalTokens: options.minimalTokens ?? DEFAULT_MINIMAL_TOKENS,
    minimalFiles: options.minimalFiles ?? DEFAULT_MINIMAL_FILES,
  };
  if (
    !Number.isFinite(resolved.relCutoff) ||
    resolved.relCutoff < 0 ||
    resolved.relCutoff > 1 ||
    !Number.isFinite(resolved.minScore) ||
    resolved.minScore < 0 ||
    !Number.isFinite(resolved.kneeGap) ||
    resolved.kneeGap <= 0 ||
    !Number.isSafeInteger(resolved.minimalTokens) ||
    resolved.minimalTokens < 0 ||
    !Number.isSafeInteger(resolved.minimalFiles) ||
    resolved.minimalFiles < 1
  )
    throw new RangeError("Invalid pack size option");
  return resolved;
}

/** Candidate tokens below which an adaptive pack is a noop by default. */
export const DEFAULT_NOOP_BELOW_TOKENS = 6_000;
const ADAPTIVE_BUDGET_MIN = 1_000;
const ADAPTIVE_BUDGET_MAX = 4_000;

/**
 * The evidence budget when the caller gives none: one token in twenty of the
 * candidates' total, at least 1,000 and at most 4,000.
 */
export function adaptiveBudget(candidateTokens: number): number {
  if (!Number.isSafeInteger(candidateTokens) || candidateTokens < 0)
    throw new RangeError("Candidate tokens must be a nonnegative safe integer");
  return Math.min(
    ADAPTIVE_BUDGET_MAX,
    Math.max(ADAPTIVE_BUDGET_MIN, Math.ceil(candidateTokens / 20)),
  );
}

/** Optional graph knowledge; core has no dependency on a graph implementation. */
export interface GraphSignals {
  /** Resolve task-named paths, basenames and symbols to graph file paths. */
  resolveTaskFiles(task: string): readonly string[];
  /** Shortest directed dependency distance; undefined means unreachable/unknown. */
  distance(fromFiles: readonly string[], toFile: string): number | undefined;
  /** Changed files and their transitive dependents, in stable path order. */
  impacted(files: readonly string[]): readonly string[];
  /** Cached syntax outline, only when its full-file hash matches the evidence bytes. */
  outline?(file: string, hash: string): string | undefined;
  /**
   * Ranked file, symbol and line candidates for the task, or undefined when the
   * graph cannot say (nothing matched, or its entries are stale).
   */
  localize?(task: string, options?: LocalizeOptions): Localization | undefined;
}

/** Graph localization settings for `buildPack`; the string form uses the defaults. */
export type PackLocalize =
  "graph" | { mode: "graph"; files?: number; symbols?: number };

/**
 * Largest pack ranking bonus from localization, for the top-ranked file.
 * It goes only to candidates whose text and path share no word with the task:
 * the pack already ranks lexical matches, and localization is there to rescue
 * the files that ranking cannot see. On the bench's ten coding fixtures,
 * boosting lexical matches too cost recall at small budgets.
 */
const LOCALIZE_WEIGHT = 8;

export interface BuildPackOptions {
  task: string;
  candidates: readonly EvidenceRecord[];
  /** Evidence text tokens; leave it out for adaptiveBudget(candidate tokens). */
  budget?: number;
  policy?: Partial<PackPolicy>;
  tokenCounter?: TokenCounter;
  /** Resolve blob records and archive durable recovery snapshots. */
  store?: EvidenceStore;
  graphSignals?: GraphSignals;
  /** Explicit change roots; otherwise change tasks use the task's graph anchors. */
  changedFiles?: readonly string[];
  /** Explicit evidence citations, kept in full like other pins. */
  pinnedIds?: readonly string[];
  /** Disable inferred pins when the caller has already selected and budgeted them. */
  automaticPins?: boolean;
  /** Lead with pinned failing tests and source files, including their exact recorded line ranges. */
  includeEditContext?: boolean;
  /**
   * Rank with graph localization as an extra feature. Off by default; without
   * graphSignals, or when the graph cannot localize, ranking is unchanged.
   */
  localize?: PackLocalize;
  /**
   * Item order. "ranked" (default) is unchanged; "edges" also orders a pack
   * that fits whole, strongest evidence at the start and end; "descending" is
   * a control arm: strict rank order, omissions last.
   */
  layout?: PackLayout;
  /** Pack size: "fill" (default, unchanged), "adaptive" or "minimal"; see PackSizeMode. */
  size?: PackSizeMode | PackSizeOptions;
}

export interface OmittedPackItem {
  id: string;
  mode: "omitted";
  handle: RecoveryHandle;
  tokens: 0;
}

export type PackItem =
  | {
      id: string;
      mode: "full";
      text: string;
      tokens: number;
      /** Likely edit location from pinned source evidence, when includeEditContext is enabled. */
      source?: Extract<EvidenceSource, { type: "file" }>;
    }
  | {
      id: string;
      mode: "view";
      text: string;
      handle: RecoveryHandle;
      tokens: number;
    }
  | OmittedPackItem;

/**
 * Why a pack would not pay: the candidates are small, the task names its
 * files, or (adaptive and minimal sizes) nothing was relevant enough.
 */
export type NoopReason = "small" | "named_files" | "no_relevant";

export interface ContextPack {
  /** The task router's requested response detail. */
  outputStyle: OutputStyle;
  items: PackItem[];
  usedTokens: number;
  omitted: OmittedPackItem[];
  /**
   * A pack would not pay for itself: items and omitted are empty, and the
   * caller sends nothing in place of a pack.
   */
  noop: boolean;
  /** Present when noop is true. */
  noopReason?: NoopReason;
  /** The caller's budget, or the adaptive one. */
  budget: number;
  /** Text tokens of all candidates. */
  candidateTokens: number;
  /** Tokens by which pinned evidence alone exceeds the budget. */
  pinnedOverflow: number;
  /**
   * Present when `localize` was requested and the pack was ranked: always for a
   * pack that had to cut evidence, and for one that fits whole only with a
   * non-default `layout`, which ranks it too.
   */
  localization?: PackLocalization;
  /** The layout the items were ordered with. */
  layout: PackLayout;
  /** Where each item sits, in item order; empty for a noop pack. */
  positions: PackPosition[];
  /** Present only with an adaptive or minimal size: what was kept and why. */
  stop?: PackStop;
}

// Symbol metadata survives adapter spreads without changing serialized packs.
const packPins = Symbol("original task pins");
export function packPinnedIds(pack: ContextPack): readonly string[] {
  return (
    (pack as ContextPack & { [packPins]?: readonly string[] })[packPins] ??
    pack.positions.filter((p) => p.role === "pinned").map((p) => p.id)
  );
}

interface Candidate {
  record: EvidenceRecord;
  text: string;
  tokens: number;
  hash: string;
  relevance: number;
  pathRelevance: number;
  timestamp: number;
  score: number;
  pinned: boolean;
}

const stopWords = new Set(
  "a an and are as at be by for from in is it of on or that the this to with".split(
    " ",
  ),
);
const commonPathWords = new Set(
  "src lib index test dist log ts tsx js jsx mjs cjs mts cts py md json".split(
    " ",
  ),
);

/** Small English stemmer shared by prose, paths and identifier components. */
function stem(word: string): string {
  if (word.length <= 3 || !/^[a-z]+$/.test(word)) return word;
  let root = word.replace(/ies$/, "y").replace(/(?<![su])s$/, "");
  if (root.length < 3) return word;
  const inflected = /(?:ing|ed|er)$/.test(root);
  // Apply -er after -ing/-ed too, so order and ordering share a root.
  for (const suffix of [/(?:ing|ed)$/, /er$/]) {
    const next = root.replace(suffix, "");
    if (next.length < 3) return root;
    root = next;
  }
  if (inflected) {
    // Porter undoubling preserves l, s and z (called -> call, passed -> pass).
    const next = root.replace(/([^aeioulsz])\1$/, "$1");
    if (next.length < 3) return root;
    root = next;
  }
  // Handle short -es roots (boxes -> box), keeping time/timer and axe/ax distinct.
  return root.length > 4 || (root.length === 4 && /[xsz]e$/.test(root))
    ? root.replace(/e$/, "")
    : root;
}

function words(text: string): Set<string> {
  return new Set(
    (
      text
        .replace(/([a-z\d])([A-Z])/g, "$1 $2")
        .toLowerCase()
        .match(/[\p{L}\p{N}]+/gu) ?? []
    )
      .filter((word) => !stopWords.has(word))
      .map(stem),
  );
}

function sourceFile(entry: Candidate): boolean {
  return (
    entry.record.kind === "source" &&
    entry.record.source.type === "file" &&
    /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|c|h|cpp|cs|swift)$/i.test(
      entry.record.source.path,
    ) &&
    !/(?:^|\/)(?:__init__\.py|test[s]?\/)|(?:\.test|\.spec)\.[^.]+$/i.test(
      entry.record.source.path,
    )
  );
}

function filler(
  entry: Candidate,
  names: Set<string>,
  taskWords: Set<string>,
): boolean {
  const source = entry.record.source;
  if (source.type !== "file") return false;
  const basename = normalizePath(source.path).split("/").at(-1)!.toLowerCase();
  // Generic entry points without task overlap can wait until other evidence
  // has had its choice of space. Body and path matches both count.
  const topics = /^readme(?:\.|$)/.test(basename)
    ? "readme overview onboarding install installation setup"
    : basename === "package.json"
      ? "package dependency dependencies script build version npm"
      : basename === "__init__.py"
        ? "export initialize initialization package import"
        : undefined;
  return (
    topics !== undefined &&
    entry.relevance === 0 &&
    !entry.pinned &&
    !namesFile(source.path, names) &&
    ![...words(topics)].some((word) => taskWords.has(word))
  );
}

function sourceText(record: EvidenceRecord): string {
  switch (record.source.type) {
    case "file":
      return record.source.path;
    case "command":
      return record.source.command;
    case "url":
      return record.source.url;
  }
}

function namedPaths(task: string): Set<string> {
  return new Set(
    (task.match(/[\p{L}\p{N}_@./\\-]+/gu) ?? []).map(normalizePath),
  );
}

function normalizePath(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").replace(/\.$/, "");
}

function namesFile(path: string, names: Set<string>): boolean {
  const normalized = normalizePath(path);
  for (const name of names) {
    if (name && (normalized === name || normalized.endsWith("/" + name)))
      return true;
  }
  return false;
}

function failedTest(record: EvidenceRecord, text: string): boolean {
  if (record.source.type === "command" && record.source.exit_code !== 0)
    return true;
  const plain = stripVTControlCharacters(text);
  return (
    /^\s*(?:FAIL(?:ED|URES)?|ERRORS?|not ok)(?:\s|:|$)/im.test(plain) ||
    /^\s*[×✕✗❌]\s/m.test(plain) ||
    /\b[1-9]\d*\s+(?:failed|failures?|errors?)\b/i.test(plain) ||
    /\b(?:AssertionError|(?:test|suite|assertion)\s+failed)\b/i.test(plain) ||
    /^\s*#\s*fail\s+[1-9]\d*\b/im.test(plain)
  );
}

function isPinned(candidate: Candidate, names: Set<string>): boolean {
  const { record, text, relevance } = candidate;
  if (record.kind === "error") return true;
  if (record.kind === "test_result") return failedTest(record, text);
  if (record.kind === "source" && record.source.type === "file")
    return namesFile(record.source.path, names);
  return (
    record.kind === "decision" &&
    (relevance > 0 ||
      names.has(record.id) ||
      (record.source.type === "file" && namesFile(record.source.path, names)))
  );
}

function full(candidate: Candidate, includeEditContext = false): PackItem {
  return {
    id: candidate.record.id,
    mode: "full",
    text: candidate.text,
    tokens: candidate.tokens,
    ...(includeEditContext &&
    candidate.pinned &&
    candidate.record.kind === "source" &&
    candidate.record.source.type === "file"
      ? { source: { ...candidate.record.source } }
      : {}),
  };
}

/** Stable partition: failures, likely edit locations, then the remaining items. */
function editContextFirst(entries: readonly Candidate[]): Candidate[] {
  const priority = (entry: Candidate) =>
    !entry.pinned
      ? 2
      : entry.record.kind === "test_result" &&
          failedTest(entry.record, entry.text)
        ? 0
        : entry.record.kind === "source" && entry.record.source.type === "file"
          ? 1
          : 2;
  return [...entries].sort((a, b) => priority(a) - priority(b));
}

/** A recoverable window around task matches for reserved source files and documents. */
function sourceExcerpt(
  entry: Candidate,
  taskWords: Set<string>,
  limit: number,
  counter: TokenCounter,
): string {
  const lines = entry.text.split("\n");
  // A terminating newline closes the last line; it does not add another one.
  if (lines.at(-1) === "") lines.pop();
  const kind = tokenContentKind(entry.record);
  let center = 0;
  let best = -1;
  for (let i = 0; i < lines.length; i++) {
    const matches = [...words(lines[i]!)].filter((word) =>
      taskWords.has(word),
    ).length;
    if (matches > best) {
      best = matches;
      center = i;
    }
  }
  let start = center;
  let end = center + 1;
  const render = (from: number, to: number) =>
    `[Source excerpt: lines ${from + 1}-${to} of ${lines.length}; recover for full file]\n${lines.slice(from, to).join("\n")}`;
  let view = render(start, end);
  if (counter.count(view, kind) > limit) {
    if (entry.record.kind !== "doc") return "";
    const points = [...lines[center]!];
    const partial = (count: number) =>
      `[Document excerpt: partial line ${center + 1} of ${lines.length}; recover for full text]\n${points.slice(0, count).join("")}`;
    let low = 0,
      high = points.length;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (counter.count(partial(middle), kind) <= limit) low = middle;
      else high = middle - 1;
    }
    return low > 0 ? partial(low) : "";
  }
  // Grow on both sides, retaining original line order and source text.
  while (start > 0 || end < lines.length) {
    let grew = false;
    if (end < lines.length) {
      const next = render(start, end + 1);
      if (counter.count(next, kind) <= limit) {
        end++;
        view = next;
        grew = true;
      }
    }
    if (start > 0) {
      const next = render(start - 1, end);
      if (counter.count(next, kind) <= limit) {
        start--;
        view = next;
        grew = true;
      }
    }
    if (!grew) break;
  }
  return view;
}

function compare(a: Candidate, b: Candidate): number {
  return (
    b.score - a.score ||
    (a.record.id < b.record.id ? -1 : a.record.id > b.record.id ? 1 : 0)
  );
}

function validatePolicy(policy: PackPolicy): void {
  if (
    !Number.isSafeInteger(policy.minSavingsTokens) ||
    policy.minSavingsTokens < 0 ||
    !Number.isFinite(policy.minSavingsRatio) ||
    policy.minSavingsRatio < 0 ||
    policy.minSavingsRatio > 1 ||
    !Number.isSafeInteger(policy.noopBelowTokens) ||
    policy.noopBelowTokens < 0 ||
    typeof policy.noopNamedFiles !== "boolean" ||
    Object.values(policy.kindWeights).some((weight) => !Number.isFinite(weight))
  )
    throw new RangeError("Invalid pack policy");
}

/**
 * Why a pack would not pay for itself, if it would not. The agent can open
 * files itself; command output, errors and other evidence that is not a file
 * reach it only through a pack.
 */
function noopReason(
  entries: readonly Candidate[],
  total: number,
  names: Set<string>,
  settings: PackPolicy,
): NoopReason | undefined {
  // The agent can read every candidate, about as much as it would read anyway.
  if (
    total < settings.noopBelowTokens &&
    entries.every((entry) => entry.record.source.type === "file")
  )
    return "small";
  // Everything the pack would insist on is a file the task already points to,
  // and every candidate is a file the agent can read itself. Command output
  // and other non-file evidence reach the agent only through a pack.
  const pinned = entries.filter((entry) => entry.pinned);
  if (
    settings.noopNamedFiles &&
    pinned.length > 0 &&
    entries.every((entry) => entry.record.source.type === "file") &&
    pinned.every(
      ({ record: { source } }) =>
        source.type === "file" && namesFile(source.path, names),
    )
  )
    return "named_files";
  return undefined;
}

/**
 * Budget counts item text, excluding the task and metadata/omission inventory.
 * Without a budget, it is adaptiveBudget(candidate tokens), and the pack is a
 * noop when the candidates are small or the task names its files.
 * Inline-only handles address the original candidate bytes. Supply a store for
 * durable handles resolvable by EvidenceStore.recover, including blob records.
 */
export function buildPack({
  task,
  candidates,
  budget: requested,
  policy,
  tokenCounter = approximateTokenCounter,
  store,
  graphSignals,
  changedFiles,
  pinnedIds,
  automaticPins = true,
  includeEditContext = false,
  localize,
  layout = DEFAULT_PACK_LAYOUT,
  size,
}: BuildPackOptions): ContextPack {
  const sizing = resolveSize(size);
  const adaptive = requested === undefined;
  if (!adaptive && (!Number.isSafeInteger(requested) || requested < 0))
    throw new RangeError("Budget must be a nonnegative safe integer");
  const taskClass = classifyTask(task).class;
  const { retention, outputStyle } = policyFor(taskClass);
  const settings: PackPolicy = {
    minSavingsTokens: 16,
    minSavingsRatio: 0.1,
    noopBelowTokens: adaptive ? DEFAULT_NOOP_BELOW_TOKENS : 0,
    noopNamedFiles: adaptive,
    ...policy,
    kindWeights: { ...retention, ...policy?.kindWeights },
  };
  validatePolicy(settings);
  // A minimal pack is the localized files, so it asks for localization itself.
  const localizing =
    localize ?? (sizing.mode === "minimal" ? "graph" : undefined);
  const localizeSettings =
    localizing === undefined
      ? undefined
      : {
          files:
            (typeof localizing === "object" ? localizing.files : undefined) ??
            DEFAULT_LOCALIZE_FILES,
          symbols:
            (typeof localizing === "object" ? localizing.symbols : undefined) ??
            DEFAULT_LOCALIZE_SYMBOLS,
        };
  if (
    localizeSettings &&
    ((localizing !== "graph" &&
      (typeof localizing !== "object" || localizing.mode !== "graph")) ||
      !Number.isSafeInteger(localizeSettings.files) ||
      localizeSettings.files < 1 ||
      !Number.isSafeInteger(localizeSettings.symbols) ||
      localizeSettings.symbols < 1)
  )
    throw new RangeError("Invalid localize option");
  const counter: TokenCounter = {
    count(text, kind) {
      const tokens = tokenCounter.count(text, kind);
      if (!Number.isSafeInteger(tokens) || tokens < 0)
        throw new RangeError("Token counts must be nonnegative safe integers");
      return tokens;
    },
  };
  const taskWords = words(task);
  const names = namedPaths(task);
  const byId = new Map<string, Candidate>();
  const entries = candidates.map((input): Candidate => {
    const record = store ? store.get(input.id) : input;
    if (!record)
      throw new Error("Evidence record does not exist in this store");
    if (byId.has(record.id)) throw new TypeError("Duplicate evidence id");
    if (record.content === null && !store)
      throw new TypeError("Blob evidence requires a store");
    const bytes =
      record.content === null
        ? store!.readRaw(record.blob_hash!)
        : Buffer.from(record.content, "utf8");
    if (bytes.includes(0) || !isUtf8(bytes))
      throw new TypeError("Context packs require UTF-8 text without NUL bytes");
    const text = bytes.toString("utf8");
    const terms = words(sourceText(record) + "\n" + text);
    const matches = [...taskWords].filter((word) => terms.has(word)).length;
    // File names identify the requested evidence more precisely than mentions
    // in its contents (for example, gateway logs mentioning a worker).
    const pathTerms = words(
      record.source.type === "file" ? record.source.path : "",
    );
    const candidate: Candidate = {
      record,
      text,
      tokens: counter.count(text, tokenContentKind(record)),
      hash: sha256(bytes),
      relevance: matches / Math.max(1, taskWords.size),
      pathRelevance: [...taskWords].filter(
        (word) => !commonPathWords.has(word) && pathTerms.has(word),
      ).length,
      timestamp: Date.parse(record.extracted_at),
      score: 0,
      pinned: false,
    };
    candidate.pinned =
      (pinnedIds?.includes(record.id) ?? false) ||
      (automaticPins &&
        ((taskClass === "security_review" && retention[record.kind] === 1) ||
          isPinned(candidate, names)));
    byId.set(record.id, candidate);
    return candidate;
  });
  const total = entries.reduce((sum, entry) => sum + entry.tokens, 0);
  if (!Number.isSafeInteger(total))
    throw new RangeError("Token total is too large");
  const ceiling = requested ?? adaptiveBudget(total);
  const budget =
    sizing.mode === "minimal"
      ? Math.min(ceiling, sizing.minimalTokens)
      : ceiling;
  const reason = noopReason(entries, total, names, settings);
  if (reason) {
    const result = {
      outputStyle,
      items: [],
      usedTokens: 0,
      omitted: [],
      noop: true,
      noopReason: reason,
      budget,
      candidateTokens: total,
      pinnedOverflow: 0,
      layout,
      positions: [],
      ...(entries.some((entry) => entry.pinned)
        ? {
            [packPins]: entries
              .filter((entry) => entry.pinned)
              .map((entry) => entry.record.id),
          }
        : {}),
    };
    return result;
  }
  /**
   * Rank the candidates and fix the order in which selection tries them. Ranked
   * packs compute this only when evidence must be cut; edges packs always do.
   */
  const plan = () => {
    const graphScores = new Map<string, number>();
    if (graphSignals) {
      try {
        const resolved = graphSignals.resolveTaskFiles(task);
        const explicitNames = [...names].filter((name) =>
          /[/\\]|[\p{L}_]\.[\p{L}_]/u.test(name),
        );
        const explicit = explicitNames.length
          ? graphSignals.resolveTaskFiles(explicitNames.join(" "))
          : [];
        // Task prose often names behavior rather than a symbol. The strongest
        // lexical implementations also anchor graph traversal to their helpers.
        const inferred = explicit.length
          ? []
          : entries
              .filter((entry) => sourceFile(entry) && entry.relevance > 0)
              .sort(
                (a, b) =>
                  6 * b.pathRelevance +
                    4 * b.relevance -
                    (6 * a.pathRelevance + 4 * a.relevance) || compare(a, b),
              )
              .slice(0, 2)
              .map((entry) => sourceText(entry.record));
        const anchors = [
          ...new Set([...resolved, ...inferred, ...(changedFiles ?? [])]),
        ].sort();
        const changeRoots =
          changedFiles ??
          (["bug_fix", "feature", "refactor"].includes(taskClass)
            ? anchors
            : []);
        const impacted = changeRoots.length
          ? graphSignals.impacted(changeRoots)
          : [];
        function distance(fromFiles: readonly string[], toFile: string) {
          if (!fromFiles.length) return undefined;
          const value = graphSignals!.distance(fromFiles, toFile);
          if (
            value !== undefined &&
            (!Number.isSafeInteger(value) || value < 0)
          )
            throw new RangeError(
              "Graph distance must be a nonnegative safe integer or undefined",
            );
          return value;
        }
        for (const entry of entries) {
          if (entry.record.source.type !== "file") continue;
          const file = entry.record.source.path;
          const steps = distance(anchors, file);
          // A direct dependency outweighs a single shared path word (6 points).
          let score = steps === undefined ? 0 : 16 / (1 + steps);
          // A zero distance is identity after the provider's path normalization.
          if (distance(impacted, file) === 0) score += 8;
          graphScores.set(entry.record.id, score);
        }
      } catch {
        // Discard partial results too: every candidate uses no-graph scoring if
        // any provider call fails, independent of candidate iteration order.
        graphScores.clear();
      }
    }

    let localization: PackLocalization | undefined;
    if (localizeSettings) {
      localization = localizeEntries(
        graphSignals,
        task,
        entries,
        changedFiles ?? [],
        localizeSettings,
      );
      if (localization.status === "applied") {
        const top = localization.files[0]?.score ?? 0;
        const byPath = new Map(
          localization.files.map((file) => [normalizePath(file.file), file]),
        );
        for (const entry of entries) {
          if (entry.record.source.type !== "file") continue;
          const found = byPath.get(normalizePath(entry.record.source.path));
          if (!found || top <= 0) continue;
          if (entry.relevance > 0 || entry.pathRelevance > 0) continue;
          graphScores.set(
            entry.record.id,
            (graphScores.get(entry.record.id) ?? 0) +
              (LOCALIZE_WEIGHT * found.score) / top,
          );
        }
      }
    }

    // Relative age avoids wall-clock dependence, even when timestamps are invalid.
    const newest = entries.reduce(
      (latest, entry) =>
        Number.isFinite(entry.timestamp)
          ? Math.max(latest, entry.timestamp)
          : latest,
      -Infinity,
    );
    for (const entry of entries) {
      const recency =
        Number.isFinite(entry.timestamp) && !entry.record.stale
          ? 1 / (1 + (newest - entry.timestamp) / 86_400_000)
          : 0;
      entry.score =
        6 * entry.pathRelevance +
        4 * entry.relevance +
        (graphScores.get(entry.record.id) ?? 0) +
        recency +
        (settings.kindWeights[entry.record.kind] ?? 0);
    }
    const ranked = [...entries].sort(compare);
    const seen = new Set<string>();
    // Keep the best representative; pinning still overrides a duplicate penalty.
    for (const entry of ranked) {
      if (seen.has(entry.hash)) entry.score -= 2;
      seen.add(entry.hash);
    }
    ranked.sort(compare);
    const pinned = ranked.filter((entry) => entry.pinned);
    // Reserve the first choice of space for up to two relevant implementation files.
    // These are not pins: only pinned evidence may overflow the budget.
    const reserved = ranked
      .filter(
        (entry) =>
          !entry.pinned &&
          sourceFile(entry) &&
          (entry.relevance > 0 || (graphScores.get(entry.record.id) ?? 0) > 0),
      )
      .slice(0, 2);
    const remaining = ranked.filter(
      (entry) => !entry.pinned && !reserved.includes(entry),
    );
    const isFiller = (entry: Candidate) =>
      filler(entry, names, taskWords) && !graphScores.get(entry.record.id);
    const selectionOrder = [
      ...reserved,
      ...remaining.filter((entry) => !isFiller(entry)),
      ...remaining.filter(isFiller),
    ];
    return { pinned, reserved, selectionOrder, localization, ranked };
  };

  // Adaptive and minimal sizes decide first which unpinned items are wanted at
  // all; the budget then limits what is sent of them, as it always did.
  let planned: ReturnType<typeof plan> | undefined;
  let stop: PackStop | undefined;
  let wanted: Set<string> | undefined;
  if (sizing.mode !== "fill") {
    planned = plan();
    const pool = planned.ranked.filter((entry) => !entry.pinned);
    if (sizing.mode === "adaptive") {
      const top = pool[0]?.score ?? 0;
      const threshold = Math.max(sizing.minScore, sizing.relCutoff * top);
      let keep = 0;
      let why: "cutoff" | "knee" | undefined;
      for (const [index, entry] of pool.entries()) {
        if (entry.score < threshold) {
          why = "cutoff";
          break;
        }
        if (
          index > 0 &&
          pool[index - 1]!.score - entry.score > sizing.kneeGap * top
        ) {
          why = "knee";
          break;
        }
        keep = index + 1;
      }
      wanted = new Set(pool.slice(0, keep).map((entry) => entry.record.id));
      stop = {
        mode: "adaptive",
        reason: why ?? "all",
        threshold,
        topScore: top,
        kept: keep,
        dropped: pool.length - keep,
      };
    } else {
      // Localized files in rank order; without a usable graph, the best lexical
      // matches among implementation files, as the pack reserves them.
      const byPath = new Map(
        pool
          .filter((entry) => entry.record.source.type === "file")
          .map((entry) => [
            normalizePath((entry.record.source as { path: string }).path),
            entry,
          ]),
      );
      const fromGraph =
        planned.localization?.status === "applied"
          ? planned.localization.files
              .map((file) => byPath.get(normalizePath(file.file)))
              .filter((entry): entry is Candidate => entry !== undefined)
          : [];
      const chosen = (
        fromGraph.length
          ? fromGraph
          : pool.filter(
              (entry) =>
                sourceFile(entry) &&
                (entry.relevance > 0 || entry.pathRelevance > 0),
            )
      ).slice(0, sizing.minimalFiles);
      wanted = new Set(chosen.map((entry) => entry.record.id));
      // Localization order, not score order: the graph ranked these.
      planned = {
        ...planned,
        reserved: chosen,
        selectionOrder: chosen,
      };
      stop = {
        mode: "minimal",
        reason: "minimal",
        source: fromGraph.length ? "graph" : "lexical",
        kept: chosen.length,
        dropped: pool.length - chosen.length,
      };
    }
    if (planned.pinned.length === 0 && wanted.size === 0)
      return {
        outputStyle,
        items: [],
        usedTokens: 0,
        omitted: [],
        noop: true,
        noopReason: "no_relevant",
        budget,
        candidateTokens: total,
        pinnedOverflow: 0,
        ...(planned.localization ? { localization: planned.localization } : {}),
        layout,
        positions: [],
        stop,
      };
    if (sizing.mode === "adaptive") {
      const keptSet = wanted;
      planned = {
        ...planned,
        reserved: planned.reserved.filter((entry) =>
          keptSet.has(entry.record.id),
        ),
        selectionOrder: planned.selectionOrder.filter((entry) =>
          keptSet.has(entry.record.id),
        ),
      };
    }
  }
  // What the pack may draw on: everything for a fill pack.
  const pool = wanted
    ? entries.filter((entry) => entry.pinned || wanted.has(entry.record.id))
    : entries;
  const poolTotal = wanted
    ? pool.reduce((sum, entry) => sum + entry.tokens, 0)
    : total;

  // Everything fits: preserve input order unless edit context was requested.
  if (poolTotal <= budget) {
    const pinnedIds = new Set(
      pool.filter((entry) => entry.pinned).map((entry) => entry.record.id),
    );
    let items: PackItem[];
    let fitLocalization: PackLocalization | undefined;
    const ranks = new Map<string, number>();
    if (layout !== "ranked") {
      // Same contents, laid out as a cut pack would be: pinned first, then
      // the rest by importance, alternating between the two ends for edges
      // and strongest first for descending.
      const fitted = planned ?? plan();
      fitLocalization = fitted.localization;
      fitted.selectionOrder.forEach((entry, index) =>
        ranks.set(entry.record.id, index + 1),
      );
      const { head, tail } =
        layout === "edges"
          ? splitEdges(fitted.selectionOrder)
          : { head: fitted.selectionOrder, tail: [] };
      items = [
        ...(includeEditContext
          ? editContextFirst(fitted.pinned)
          : fitted.pinned
        ).map((entry) => full(entry, includeEditContext)),
        ...head.map((entry) => full(entry)),
        ...tail.map((entry) => full(entry)),
      ];
    } else {
      items = (includeEditContext ? editContextFirst(pool) : pool).map(
        (entry) => full(entry, includeEditContext),
      );
    }
    return {
      outputStyle,
      items,
      usedTokens: poolTotal,
      omitted: [],
      noop: false,
      budget,
      candidateTokens: total,
      pinnedOverflow: 0,
      ...(fitLocalization ? { localization: fitLocalization } : {}),
      ...(planned?.localization && !fitLocalization
        ? { localization: planned.localization }
        : {}),
      layout,
      positions: buildPositions(items, pinnedIds, ranks),
      ...(stop ? { stop } : {}),
    };
  }

  const { pinned, reserved, selectionOrder, localization } = planned ?? plan();
  const pinnedTokens = pinned.reduce((sum, entry) => sum + entry.tokens, 0);
  let usedTokens = pinnedTokens;

  const inlineSource: CompressionSource = {
    get: (id) => byId.get(id)?.record,
    readRaw() {
      throw new TypeError("Blob evidence requires a store");
    },
    getOriginal(id) {
      const entry = byId.get(id);
      if (!entry) throw new Error("Unknown evidence id");
      const bytes = Buffer.from(entry.text, "utf8");
      return {
        kind: entry.record.kind,
        bytes,
        handle: `sha256:${entry.hash}:0:${bytes.length}`,
      };
    },
  };
  const source = store ?? inlineSource;
  const registry = new CompressorRegistry(source, counter);
  const selected: PackItem[] = [];
  const omitted: OmittedPackItem[] = [];
  for (const entry of selectionOrder) {
    if (usedTokens + entry.tokens <= budget) {
      selected.push(full(entry));
      usedTokens += entry.tokens;
      continue;
    }
    // Pinned overflow is the only permitted budget overflow.
    if (pinnedTokens <= budget) {
      const result = registry.compress(entry.record);
      const kind = tokenContentKind(entry.record);
      const available = budget - usedTokens;
      let view = result.view;
      let tokens = counter.count(view, kind);
      let outline: string | undefined;
      let excerpt = false;
      const whole = wholeFileHash(entry);
      if (whole) {
        try {
          outline = graphSignals?.outline?.(whole.path, whole.hash);
        } catch {
          // Optional graph views fail back to compression or a reserved excerpt.
        }
      }
      // Outlines are for secondary files. A reserved target keeps the lines the
      // task matches, so it uses the excerpt even when an outline exists.
      if (outline && !reserved.includes(entry)) {
        const outlineTokens = counter.count(outline, kind);
        if (outlineTokens < tokens && outlineTokens <= available) {
          view = outline;
          tokens = outlineTokens;
        }
      } else if (
        (reserved.includes(entry) || entry.record.kind === "doc") &&
        tokens > available
      ) {
        const fallback = sourceExcerpt(entry, taskWords, available, counter);
        if (fallback) {
          view = fallback;
          tokens = counter.count(view, kind);
          excerpt = true;
        }
      }
      const savings = entry.tokens - tokens;
      if (
        savings > 0 &&
        savings >= settings.minSavingsTokens &&
        (excerpt || savings / entry.tokens >= settings.minSavingsRatio) &&
        usedTokens + tokens <= budget
      ) {
        selected.push({
          id: entry.record.id,
          mode: "view",
          text: view,
          handle: result.handle,
          tokens,
        });
        usedTokens += tokens;
        continue;
      }
    }
    omitted.push({
      id: entry.record.id,
      mode: "omitted",
      handle: source.getOriginal(entry.record.id).handle,
      tokens: 0,
    });
  }

  // Preserve the pinned prefix, then alternate descending importance between
  // the beginning and end. Omission placeholders sit in the middle.
  const { head, tail } = splitEdges(selected);
  const items = [
    ...(includeEditContext ? editContextFirst(pinned) : pinned).map((entry) =>
      full(entry, includeEditContext),
    ),
    ...(layout === "descending"
      ? [...selected, ...omitted]
      : [...head, ...omitted, ...tail]),
  ];
  return {
    outputStyle,
    items,
    usedTokens,
    omitted,
    noop: false,
    budget,
    candidateTokens: total,
    pinnedOverflow: Math.max(0, pinnedTokens - budget),
    ...(localization ? { localization } : {}),
    layout,
    positions: buildPositions(
      items,
      new Set(pinned.map((entry) => entry.record.id)),
      new Map(
        selectionOrder.map((entry, index) => [entry.record.id, index + 1]),
      ),
    ),
    ...(stop
      ? {
          // The budget, not relevance, is what stopped a pack that had to omit.
          stop:
            stop.mode === "adaptive" && omitted.length > 0
              ? { ...stop, reason: "budget" as const }
              : stop,
        }
      : {}),
  };
}

/**
 * The path and SHA-256 of a candidate that holds a whole file: a `source`
 * record from line 1. Excerpts from a later line and records of other kinds
 * (a security finding with a file source, say) describe part of a file or
 * something about it, so their hash says nothing about whether the graph still
 * matches the file. Used for outlines and for localization's stale check.
 */
function wholeFileHash(
  entry: Candidate,
): { path: string; hash: string } | undefined {
  const { record } = entry;
  return record.kind === "source" &&
    record.source.type === "file" &&
    record.source.start_line === 1
    ? { path: record.source.path, hash: entry.hash }
    : undefined;
}

/** Ask the provider to localize; any failure is a fallback to graph-free ranking. */
function localizeEntries(
  signals: GraphSignals | undefined,
  task: string,
  entries: readonly Candidate[],
  seedFiles: readonly string[],
  settings: { files: number; symbols: number },
): PackLocalization {
  if (!signals)
    return { mode: "graph", status: "fallback", reason: "no_graph" };
  if (!signals.localize)
    return { mode: "graph", status: "fallback", reason: "unavailable" };
  try {
    // Every whole-file copy counts, so an excerpt or a finding for the same
    // path can neither hide a matching copy nor mark the graph stale.
    const fileHashes: Record<string, string[]> = {};
    for (const entry of entries) {
      const whole = wholeFileHash(entry);
      if (whole) (fileHashes[whole.path] ??= []).push(whole.hash);
    }
    // The graph holds names, not text; the pack's own match scores bring text in.
    const seedScores: Record<string, number> = {};
    for (const entry of entries) {
      const score = 6 * entry.pathRelevance + 4 * entry.relevance;
      if (entry.record.source.type === "file" && score > 0)
        seedScores[entry.record.source.path] = score;
    }
    const found = signals.localize(task, {
      files: settings.files,
      symbols: settings.symbols,
      seedFiles,
      seedScores,
      fileHashes,
    });
    if (!found)
      return { mode: "graph", status: "fallback", reason: "unavailable" };
    if (found.files.length === 0)
      return {
        mode: "graph",
        status: "fallback",
        reason: found.stale.length > 0 ? "stale" : "unavailable",
      };
    if (
      found.files.some((file) => !Number.isFinite(file.score) || file.score < 0)
    )
      throw new RangeError("Localization scores must be nonnegative numbers");
    return { mode: "graph", status: "applied", ...found };
  } catch {
    return { mode: "graph", status: "fallback", reason: "error" };
  }
}
