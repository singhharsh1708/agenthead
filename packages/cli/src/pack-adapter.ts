import { isUtf8 } from "node:buffer";
import {
  approximateTokenCounter,
  tokenContentKind,
  buildPack,
  repackAfterPlan,
  resolvePlan,
  planCitations,
  quotedPlanCitations,
  type PlanRepackEvidence,
  classifyTask,
  type ContextPack,
  type EvidenceKind,
  type EvidenceRecord,
  type EvidenceStore,
  type GraphSignals,
  type PackLayout,
  type PackItem,
  type PackLocalize,
  type TaskClass,
} from "@agenthead/core";

export type PackedItem = PackItem & { kind: EvidenceKind };

export interface PackedEvidence extends Omit<ContextPack, "items"> {
  items: PackedItem[];
  taskClass: TaskClass;
  /** Tokens saved by compressed views against the full text. */
  savedTokens: number;
  /** Evidence skipped because it is not UTF-8 text, which a pack cannot hold. */
  skippedBinary: number;
  planRepack?: PlanRepackEvidence;
}

function isText(store: EvidenceStore, record: EvidenceRecord): boolean {
  const bytes =
    record.content === null
      ? store.readRaw(record.blob_hash!)
      : Buffer.from(record.content, "utf8");
  return !bytes.includes(0) && isUtf8(bytes);
}

/** Pack the given evidence for a task within a token budget, adaptive if undefined. */
export function packEvidence(
  store: EvidenceStore,
  records: EvidenceRecord[],
  task: string,
  budget: number | undefined,
  graphSignals?: GraphSignals,
  includeEditContext = false,
  layout: PackLayout = "ranked",
  localize?: PackLocalize,
  plan?: string,
  previous?: ContextPack,
): PackedEvidence {
  const candidates = records.filter((record) => isText(store, record));
  // The store is required: blob records cannot be read, or given durable handles, without it.
  const options = {
    task,
    candidates,
    budget,
    store,
    tokenCounter: approximateTokenCounter,
    graphSignals,
    includeEditContext,
    layout,
    localize,
  };
  const initial = previous ?? buildPack(options);
  const repacked =
    plan === undefined
      ? undefined
      : repackAfterPlan(options, initial, store.redact(plan));
  const pack = repacked?.pack ?? initial;
  const kinds = new Map(candidates.map((c) => [c.id, c.kind]));
  let savedTokens = 0;
  for (const item of pack.items) {
    if (item.mode !== "view") continue;
    const original = store.getOriginal(item.id).bytes.toString("utf8");
    savedTokens +=
      approximateTokenCounter.count(
        original,
        tokenContentKind(candidates.find((record) => record.id === item.id)!),
      ) - item.tokens;
  }
  return {
    ...pack,
    ...(repacked ? { planRepack: repacked.evidence } : {}),
    items: pack.items.map((item) => ({ ...item, kind: kinds.get(item.id)! })),
    taskClass: classifyTask(task).class,
    savedTokens,
    skippedBinary: records.length - candidates.length,
  };
}

/** Expand task matches with every plan citation, including symbols absent from the task. */
export function planEvidence(
  store: EvidenceStore,
  task: string,
  plan: string,
  graph?: GraphSignals,
): EvidenceRecord[] {
  plan = store.redact(plan);
  // Retrieve the task and code references; ambiguous prose paths need a graph match.
  const references = resolvePlan(plan, graph);
  const queries = [
    ...new Set([
      task,
      ...planCitations(plan, [], graph),
      ...references.resolved.flatMap((ref) => ref.files),
    ]),
  ];
  return store.searchTasks(queries, quotedPlanCitations(plan));
}
