/**
 * The only place the CLI touches the context pack builder.
 *
 * TODO(#13): the pack builder is being written in @atelyohq/cortex-core with
 * this signature. Once it is exported, delete `buildPack` below and replace it
 * with `export { buildPack } from "@atelyohq/cortex-core"`. Nothing else in the
 * CLI imports pack code. Two things to check when swapping: the candidate shape
 * (`PackCandidate`) and whether `omitted` is a count, as assumed here.
 */
import {
  approximateTokenCounter,
  classifyTask,
  policyFor,
  type EvidenceKind,
  type EvidenceRecord,
  type EvidenceStore,
  type RecoveryHandle,
  type TaskClass,
  type TaskPolicy,
  type TokenCounter,
} from "@atelyohq/cortex-core";

export interface PackCandidate {
  id: string;
  kind: EvidenceKind;
  /** The full evidence text, after the secret filter. */
  text: string;
  /** Recovers the full evidence. */
  handle: RecoveryHandle;
}

export interface PackItem {
  id: string;
  mode: "full" | "view" | "omitted";
  text?: string;
  handle?: string;
  tokens: number;
}

export interface Pack {
  items: PackItem[];
  usedTokens: number;
  omitted: number;
  noop: boolean;
}

export interface BuildPackInput {
  task: string;
  candidates: PackCandidate[];
  budget: number;
  policy?: TaskPolicy;
  tokenCounter?: TokenCounter;
}

// Local stand-in for the core builder: candidates in order, whole, while they
// fit; the rest are listed as omitted. It never makes views, so it saves nothing.
export function buildPack(input: BuildPackInput): Pack {
  const counter = input.tokenCounter ?? approximateTokenCounter;
  let usedTokens = 0;
  let omitted = 0;
  const items = input.candidates.map((candidate): PackItem => {
    const tokens = counter.count(candidate.text);
    if (usedTokens + tokens > input.budget) {
      omitted++;
      return { id: candidate.id, mode: "omitted", tokens: 0 };
    }
    usedTokens += tokens;
    return { id: candidate.id, mode: "full", text: candidate.text, tokens };
  });
  return { items, usedTokens, omitted, noop: omitted === 0 };
}

export interface PackedEvidence extends Pack {
  taskClass: TaskClass;
  /** Per item, in order: the evidence kind (the builder's items carry only ids). */
  kinds: EvidenceKind[];
  /** Tokens saved by compressed views against the full text. */
  savedTokens: number;
  /** Evidence skipped because it is not UTF-8 text. */
  skippedBinary: number;
}

function toCandidate(
  store: EvidenceStore,
  record: EvidenceRecord,
): PackCandidate | undefined {
  const { kind, bytes, handle } = store.getOriginal(record.id);
  if (bytes.includes(0)) return undefined;
  const text = new TextDecoder("utf-8", { fatal: true });
  try {
    return { id: record.id, kind, text: text.decode(bytes), handle };
  } catch {
    return undefined;
  }
}

/** Pack the given evidence for a task within a token budget. */
export function packEvidence(
  store: EvidenceStore,
  records: EvidenceRecord[],
  task: string,
  budget: number,
): PackedEvidence {
  const taskClass = classifyTask(task).class;
  const candidates: PackCandidate[] = [];
  for (const record of records) {
    const candidate = toCandidate(store, record);
    if (candidate) candidates.push(candidate);
  }
  const tokenCounter = approximateTokenCounter;
  const pack = buildPack({
    task,
    candidates,
    budget,
    policy: policyFor(taskClass),
    tokenCounter,
  });
  const byId = new Map(candidates.map((c) => [c.id, c]));
  const savedTokens = pack.items
    .filter((item) => item.mode === "view")
    .reduce((sum, item) => {
      const original = byId.get(item.id)!;
      return sum + tokenCounter.count(original.text) - item.tokens;
    }, 0);
  return {
    ...pack,
    taskClass,
    kinds: pack.items.map((item) => byId.get(item.id)!.kind),
    savedTokens,
    skippedBinary: records.length - candidates.length,
  };
}
