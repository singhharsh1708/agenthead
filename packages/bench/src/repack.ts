import {
  buildPack,
  repackAfterPlan,
  type BuildPackOptions,
  type ContextPack,
  type PlanRepackEvidence,
} from "@agenthead/core";
import { packRecall, type PackRecall, type RecallGold } from "./recall.js";

export interface RepackCase {
  id: string;
  repeat: number;
  plan: string;
  options: BuildPackOptions;
  /** Grading labels stay outside retrieval and the implementation prompt. */
  gold: RecallGold;
}

export interface RepackMeasurement {
  id: string;
  repeat: number;
  arm: "one-shot" | "two-stage";
  recall: PackRecall;
  success: boolean;
  /** Actual billed input plus output, supplied by the evaluator. */
  billedTokens: number;
  resolveRate?: number;
  evidence?: PlanRepackEvidence;
}

/** Paired packs at the same ceiling and with the same plan. Evaluation may use saved runs. */
export async function comparePlanRepacking(
  cases: readonly RepackCase[],
  evaluate: (input: {
    id: string;
    repeat: number;
    arm: RepackMeasurement["arm"];
    task: string;
    plan: string;
    pack: ContextPack;
  }) => Promise<{ success: boolean; billedTokens: number }>,
): Promise<RepackMeasurement[]> {
  const rows: RepackMeasurement[] = [];
  for (const entry of cases) {
    const initial = buildPack(entry.options);
    const next = repackAfterPlan(entry.options, initial, entry.plan);
    for (const arm of ["one-shot", "two-stage"] as const) {
      const pack = arm === "one-shot" ? initial : next.pack;
      const outcome = await evaluate({
        id: entry.id,
        repeat: entry.repeat,
        arm,
        task: entry.options.task,
        plan: entry.plan,
        pack,
      });
      if (
        !Number.isSafeInteger(outcome.billedTokens) ||
        outcome.billedTokens < 0
      )
        throw new RangeError("billedTokens must be a nonnegative safe integer");
      const total =
        next.evidence.resolved.length + next.evidence.plan_unresolved.length;
      rows.push({
        id: entry.id,
        repeat: entry.repeat,
        arm,
        recall: packRecall(pack, entry.gold),
        ...outcome,
        ...(arm === "two-stage"
          ? {
              evidence: next.evidence,
              ...(total
                ? { resolveRate: next.evidence.resolved.length / total }
                : {}),
            }
          : {}),
      });
    }
  }
  return rows;
}

/** Report recall, checked success, resolve rate and actual usage separately. */
export function formatRepackReport(rows: readonly RepackMeasurement[]): string {
  const percent = (value: number | undefined) =>
    value === undefined ? "n/a" : `${(100 * value).toFixed(1)}%`;
  const mean = (values: (number | undefined)[]) => {
    const defined = values.filter(
      (value): value is number => value !== undefined,
    );
    return defined.length
      ? defined.reduce((sum, value) => sum + value, 0) / defined.length
      : undefined;
  };
  return [
    "arm  attempts  file-recall  function-recall  success  resolve-rate  billed-tokens",
    ...(["one-shot", "two-stage"] as const).map((arm) => {
      const selected = rows.filter((row) => row.arm === arm);
      return `${arm}  ${selected.length}  ${percent(mean(selected.map((row) => row.recall.files)))}  ${percent(mean(selected.map((row) => row.recall.functions)))}  ${percent(mean(selected.map((row) => Number(row.success))))}  ${percent(mean(selected.map((row) => row.resolveRate)))}  ${selected.reduce((sum, row) => sum + row.billedTokens, 0)}`;
    }),
  ].join("\n");
}
