import { isUtf8 } from "node:buffer";
import { stripVTControlCharacters } from "node:util";
import { sha256 } from "./blobs.js";
import {
  approximateTokenCounter,
  CompressorRegistry,
  type CompressionSource,
  type TokenCounter,
} from "./compressors.js";
import type {
  EvidenceKind,
  EvidenceRecord,
  EvidenceStore,
  RecoveryHandle,
} from "./evidence-store.js";
import { classifyTask, policyFor } from "./router.js";

/** Pack ranking and compression settings, independent of task routing. */
export interface PackPolicy {
  /** Defaults to the task router's retention levels. */
  kindWeights: Partial<Record<EvidenceKind, number>>;
  minSavingsTokens: number;
  minSavingsRatio: number;
}

/** Optional graph knowledge; core has no dependency on a graph implementation. */
export interface GraphSignals {
  /** Resolve task-named paths, basenames and symbols to graph file paths. */
  resolveTaskFiles(task: string): readonly string[];
  /** Shortest directed dependency distance; undefined means unreachable/unknown. */
  distance(fromFiles: readonly string[], toFile: string): number | undefined;
  /** Changed files and their transitive dependents, in stable path order. */
  impacted(files: readonly string[]): readonly string[];
}

export interface BuildPackOptions {
  task: string;
  candidates: readonly EvidenceRecord[];
  budget: number;
  policy?: Partial<PackPolicy>;
  tokenCounter?: TokenCounter;
  /** Resolve blob records and archive durable recovery snapshots. */
  store?: EvidenceStore;
  graphSignals?: GraphSignals;
  /** Explicit change roots; otherwise change tasks use the task's graph anchors. */
  changedFiles?: readonly string[];
}

export interface OmittedPackItem {
  id: string;
  mode: "omitted";
  handle: RecoveryHandle;
  tokens: 0;
}

export type PackItem =
  | { id: string; mode: "full"; text: string; tokens: number }
  | {
      id: string;
      mode: "view";
      text: string;
      handle: RecoveryHandle;
      tokens: number;
    }
  | OmittedPackItem;

export interface ContextPack {
  items: PackItem[];
  usedTokens: number;
  omitted: OmittedPackItem[];
  noop: boolean;
  /** Tokens by which pinned evidence alone exceeds the budget. */
  pinnedOverflow: number;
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
  "src lib index test tests dist log logs".split(" "),
);

function words(text: string): Set<string> {
  return new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter(
      (word) => !stopWords.has(word),
    ),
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
  // Requirements use the existing doc kind rather than adding a storage kind.
  const requirement =
    record.kind === "doc" &&
    /\b(?:requirements?|must|shall|acceptance criteria)\b/i.test(
      sourceText(record) + "\n" + text,
    );
  return (
    (record.kind === "decision" || requirement) &&
    (relevance > 0 ||
      names.has(record.id) ||
      (record.source.type === "file" && namesFile(record.source.path, names)))
  );
}

function full(candidate: Candidate): PackItem {
  return {
    id: candidate.record.id,
    mode: "full",
    text: candidate.text,
    tokens: candidate.tokens,
  };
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
    Object.values(policy.kindWeights).some((weight) => !Number.isFinite(weight))
  )
    throw new RangeError("Invalid pack policy");
}

/**
 * Budget counts item text, excluding the task and metadata/omission inventory.
 * Inline-only handles address the original candidate bytes. Supply a store for
 * durable handles resolvable by EvidenceStore.recover, including blob records.
 */
export function buildPack({
  task,
  candidates,
  budget,
  policy,
  tokenCounter = approximateTokenCounter,
  store,
  graphSignals,
  changedFiles,
}: BuildPackOptions): ContextPack {
  if (!Number.isSafeInteger(budget) || budget < 0)
    throw new RangeError("Budget must be a nonnegative safe integer");
  const taskClass = classifyTask(task).class;
  const { retention } = policyFor(taskClass);
  const settings: PackPolicy = {
    minSavingsTokens: 16,
    minSavingsRatio: 0.1,
    ...policy,
    kindWeights: { ...retention, ...policy?.kindWeights },
  };
  validatePolicy(settings);
  const counter: TokenCounter = {
    count(text) {
      const tokens = tokenCounter.count(text);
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
      tokens: counter.count(text),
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
      (taskClass === "security_review" && retention[record.kind] === 1) ||
      isPinned(candidate, names);
    byId.set(record.id, candidate);
    return candidate;
  });
  const total = entries.reduce((sum, entry) => sum + entry.tokens, 0);
  if (!Number.isSafeInteger(total))
    throw new RangeError("Token total is too large");
  if (total <= budget) {
    return {
      items: entries.map(full),
      usedTokens: total,
      omitted: [],
      noop: true,
      pinnedOverflow: 0,
    };
  }

  const graphScores = new Map<string, number>();
  if (graphSignals) {
    try {
      const anchors = [
        ...new Set([
          ...graphSignals.resolveTaskFiles(task),
          ...(changedFiles ?? []),
        ]),
      ].sort();
      const changeRoots =
        changedFiles ??
        (["bug_fix", "feature", "refactor"].includes(taskClass) ? anchors : []);
      const impacted = changeRoots.length
        ? graphSignals.impacted(changeRoots)
        : [];
      function distance(fromFiles: readonly string[], toFile: string) {
        if (!fromFiles.length) return undefined;
        const value = graphSignals!.distance(fromFiles, toFile);
        if (value !== undefined && (!Number.isSafeInteger(value) || value < 0))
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
  for (const entry of ranked) {
    if (entry.pinned) continue;
    if (usedTokens + entry.tokens <= budget) {
      selected.push(full(entry));
      usedTokens += entry.tokens;
      continue;
    }
    // Pinned overflow is the only permitted budget overflow.
    if (pinnedTokens <= budget) {
      const result = registry.compress(entry.record);
      const tokens = counter.count(result.view);
      const savings = entry.tokens - tokens;
      if (
        savings > 0 &&
        savings >= settings.minSavingsTokens &&
        savings / entry.tokens >= settings.minSavingsRatio &&
        usedTokens + tokens <= budget
      ) {
        selected.push({
          id: entry.record.id,
          mode: "view",
          text: result.view,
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
  const left = selected.filter((_, index) => index % 2 === 0);
  const right = selected.filter((_, index) => index % 2 === 1).reverse();
  return {
    items: [...pinned.map(full), ...left, ...omitted, ...right],
    usedTokens,
    omitted,
    noop: false,
    pinnedOverflow: Math.max(0, pinnedTokens - budget),
  };
}
