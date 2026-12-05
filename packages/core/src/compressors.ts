import { isUtf8 } from "node:buffer";
import type {
  EvidenceKind,
  EvidenceRecord,
  EvidenceStore,
  RecoveryHandle,
} from "./evidence-store.js";
import { foldDiff, isDiff } from "./compressors/diffs.js";
import { foldDuplicates } from "./compressors/duplicates.js";
import { foldLogs, isLog } from "./compressors/logs.js";
import { foldTestOutput, isTestOutput } from "./compressors/test-output.js";

export type TokenContentKind = "code" | "prose";

export interface TokenCounter {
  count(text: string, kind?: TokenContentKind): number;
}

/** Classify evidence for estimation; unknown/tool formats keep the mixed-text fallback. */
export function tokenContentKind(
  record: EvidenceRecord,
): TokenContentKind | undefined {
  if (record.kind === "doc" || record.kind === "decision") return "prose";
  if (record.source.type !== "file" || record.kind !== "source")
    return undefined;
  if (
    /\.(?:[cm]?[jt]sx?|py|go|rs|java|kt|rb|php|c|h|cpp|cs|swift)$/i.test(
      record.source.path,
    )
  )
    return "code";
  if (/\.(?:md|mdx|rst|txt)$/i.test(record.source.path)) return "prose";
  return undefined;
}

/**
 * Offline tokenizer calibration: 3.2 UTF-8 bytes/token for code and 4.2 for
 * prose, rounded up. Unknown formats retain the conservative 3-byte fallback.
 * See docs/packing.md and the frozen token-calibration fixture. Inject a model
 * tokenizer for exact counts; these corpus averages are not budget guarantees.
 */
export const approximateTokenCounter: TokenCounter = {
  count: (text, kind) =>
    Math.ceil(
      Buffer.byteLength(text, "utf8") /
        (kind === "code" ? 3.2 : kind === "prose" ? 4.2 : 3),
    ),
};

export interface CompressionResult {
  view: string;
  handle: RecoveryHandle;
  savedTokens: number;
}

export interface Compressor {
  readonly name: string;
  applies(record: EvidenceRecord): boolean;
  compress(record: EvidenceRecord): CompressionResult;
}

/** Stored or caller-owned snapshots used by the same compression formats. */
export type CompressionSource = Pick<
  EvidenceStore,
  "get" | "readRaw" | "getOriginal"
>;

interface TextFormat {
  name: string;
  matches(text: string, kind: EvidenceKind): boolean;
  fold(text: string): string;
}

const formats: readonly TextFormat[] = [
  {
    name: "test-output",
    matches: (text, kind) => kind === "test_result" || isTestOutput(text),
    fold: foldTestOutput,
  },
  { name: "diffs", matches: isDiff, fold: foldDiff },
  { name: "logs", matches: isLog, fold: foldLogs },
  { name: "duplicates", matches: () => true, fold: foldDuplicates },
];

function isText(bytes: Buffer): boolean {
  return !bytes.includes(0) && isUtf8(bytes);
}

/** Dispatch to the first matching format, with duplicate folding as the text fallback. */
export class CompressorRegistry {
  readonly compressors: readonly Compressor[];

  constructor(
    private readonly store: CompressionSource,
    private readonly counter: TokenCounter = approximateTokenCounter,
  ) {
    this.compressors = formats.map((format) => ({
      name: format.name,
      applies: (record) => {
        const stored = this.store.get(record.id);
        if (!stored) return false;
        if (stored.content !== null)
          return (
            !stored.content.includes("\0") &&
            format.matches(stored.content, stored.kind)
          );
        const bytes = this.store.readRaw(stored.blob_hash!);
        return (
          isText(bytes) && format.matches(bytes.toString("utf8"), stored.kind)
        );
      },
      compress: (record) => this.render(record, [format]),
    }));
  }

  compress(record: EvidenceRecord): CompressionResult {
    return this.render(record, formats);
  }

  private render(
    record: EvidenceRecord,
    candidates: readonly TextFormat[],
  ): CompressionResult {
    const { kind, bytes, handle } = this.store.getOriginal(record.id);
    if (!isText(bytes))
      throw new TypeError("Compression requires UTF-8 text without NUL bytes");
    const original = bytes.toString("utf8");
    const format = candidates.find((candidate) =>
      candidate.matches(original, kind),
    );
    const view = format ? format.fold(original) : original;
    if (view.length < original.length) {
      const contentKind = tokenContentKind(this.store.get(record.id) ?? record);
      const savedTokens =
        this.counter.count(original, contentKind) -
        this.counter.count(view, contentKind);
      if (savedTokens >= 0) return { view, handle, savedTokens };
    }
    return { view: original, handle, savedTokens: 0 };
  }
}
