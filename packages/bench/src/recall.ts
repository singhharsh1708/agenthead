import type { ContextPack, Localization } from "@agenthead/core";

/** What a change touched: the files, and optionally the functions inside them. */
export interface RecallGold {
  files: readonly string[];
  /** A function is the file it lives in and its name or qualified name. */
  functions?: readonly { file: string; name: string }[];
}

export interface RecallCutoffs {
  files: readonly number[];
  functions: readonly number[];
}

/** File recall at 1, 3 and 5 and function recall at 5 and 10, as the research reports them. */
export const DEFAULT_CUTOFFS: RecallCutoffs = {
  files: [1, 3, 5],
  functions: [5, 10],
};

/** Share of the gold items found in the first k ranked ones; undefined with no gold. */
export function recallAtK<T>(
  ranked: readonly T[],
  gold: readonly T[],
  k: number,
): number | undefined {
  if (!Number.isInteger(k) || k < 1)
    throw new RangeError("k must be a positive whole number");
  const wanted = new Set(gold);
  if (wanted.size === 0) return undefined;
  const found = new Set(ranked.slice(0, k).filter((item) => wanted.has(item)));
  return found.size / wanted.size;
}

/** Recall keyed by cutoff, as `@3` for the first three. */
export type RecallByK = Record<string, number | undefined>;

const key = (k: number) => `@${k}`;

export interface LocalizationRecall {
  files: RecallByK;
  functions: RecallByK;
}

/**
 * Recall of a localization's ranked files and symbols against the gold. Paths
 * lose `stripPrefix` first, for evidence stored under a prefix such as
 * `workspace/`. A symbol counts when its file matches and its name or qualified
 * name equals the gold name.
 */
export function localizationRecall(
  localization: Localization | undefined,
  gold: RecallGold,
  { cutoffs = DEFAULT_CUTOFFS, stripPrefix = "" } = {},
): LocalizationRecall {
  const strip = (path: string) =>
    stripPrefix && path.startsWith(stripPrefix)
      ? path.slice(stripPrefix.length)
      : path;
  const files = (localization?.files ?? []).map((entry) => strip(entry.file));
  const goldFunctions = gold.functions ?? [];
  const result: LocalizationRecall = { files: {}, functions: {} };
  for (const k of cutoffs.files)
    result.files[key(k)] = recallAtK(files, gold.files, k);
  for (const k of cutoffs.functions) {
    const perSymbol = (localization?.symbols ?? []).slice(0, k);
    const found = goldFunctions.filter((fn) =>
      perSymbol.some(
        (entry) =>
          strip(entry.file) === fn.file &&
          (entry.name === fn.name || entry.qualifiedName === fn.name),
      ),
    );
    result.functions[key(k)] =
      goldFunctions.length === 0
        ? undefined
        : found.length / goldFunctions.length;
  }
  return result;
}

export interface PackRecall {
  /** Gold files that reached the pack as full text or a view. */
  files: number | undefined;
  /** Gold files that reached the pack in full. */
  filesFull: number | undefined;
  /** Gold functions whose file is in full, or whose name appears in its view. */
  functions: number | undefined;
  /** The fixed pack size this was measured at. */
  budget: number;
  usedTokens: number;
}

/**
 * Recall at a fixed pack size: how much of the gold the pack actually sends.
 * Item ids are taken as file paths unless `pathOf` maps them.
 */
export function packRecall(
  pack: ContextPack,
  gold: RecallGold,
  { pathOf = (id: string) => id }: { pathOf?: (id: string) => string } = {},
): PackRecall {
  const sent = new Map<string, { mode: "full" | "view"; text: string }>();
  for (const item of pack.items)
    if (item.mode !== "omitted")
      sent.set(pathOf(item.id), { mode: item.mode, text: item.text });
  const share = (found: number, of: number) =>
    of === 0 ? undefined : found / of;
  const goldFunctions = gold.functions ?? [];
  return {
    files: share(
      gold.files.filter((file) => sent.has(file)).length,
      gold.files.length,
    ),
    filesFull: share(
      gold.files.filter((file) => sent.get(file)?.mode === "full").length,
      gold.files.length,
    ),
    functions: share(
      goldFunctions.filter((fn) => {
        const item = sent.get(fn.file);
        const name = fn.name.split(".").at(-1)!;
        return item && (item.mode === "full" || item.text.includes(name));
      }).length,
      goldFunctions.length,
    ),
    budget: pack.budget,
    usedTokens: pack.usedTokens,
  };
}

export interface RecallRow {
  id: string;
  /** The arm, for example "baseline" or "graph". */
  arm: string;
  pack: PackRecall;
  /** Present for arms that localize. */
  localization?: LocalizationRecall;
}

/** The mean of each defined value; a metric with no defined case stays undefined. */
export function meanRecall(rows: readonly RecallRow[]): {
  pack: Omit<PackRecall, "budget" | "usedTokens">;
  localization: LocalizationRecall;
} {
  const mean = (values: (number | undefined)[]) => {
    const defined = values.filter(
      (value): value is number => value !== undefined,
    );
    return defined.length
      ? defined.reduce((sum, value) => sum + value, 0) / defined.length
      : undefined;
  };
  const byKey = (pick: (row: LocalizationRecall) => RecallByK) => {
    const keys = new Set(
      rows.flatMap((row) =>
        row.localization ? Object.keys(pick(row.localization)) : [],
      ),
    );
    return Object.fromEntries(
      [...keys].map((name) => [
        name,
        mean(
          rows.map((row) => row.localization && pick(row.localization)[name]),
        ),
      ]),
    );
  };
  return {
    pack: {
      files: mean(rows.map((row) => row.pack.files)),
      filesFull: mean(rows.map((row) => row.pack.filesFull)),
      functions: mean(rows.map((row) => row.pack.functions)),
    },
    localization: {
      files: byKey((row) => row.files),
      functions: byKey((row) => row.functions),
    },
  };
}

const percent = (value: number | undefined) =>
  value === undefined ? "n/a" : `${(100 * value).toFixed(0)}%`;

/** A plain-text table of per-arm mean recall at the fixed pack size. */
export function formatRecallReport(rows: readonly RecallRow[]): string {
  const arms = [...new Set(rows.map((row) => row.arm))];
  const lines = [
    "arm  pack-files  pack-files-full  pack-functions  localization",
  ];
  for (const arm of arms) {
    const mean = meanRecall(rows.filter((row) => row.arm === arm));
    const local = [
      ...Object.entries(mean.localization.files).map(
        ([k, value]) => `files${k}=${percent(value)}`,
      ),
      ...Object.entries(mean.localization.functions).map(
        ([k, value]) => `functions${k}=${percent(value)}`,
      ),
    ];
    lines.push(
      `${arm}  ${percent(mean.pack.files)}  ${percent(mean.pack.filesFull)}  ${percent(mean.pack.functions)}  ${local.join(" ") || "-"}`,
    );
  }
  return lines.join("\n");
}
