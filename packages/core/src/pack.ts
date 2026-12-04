import type { EvidenceKind } from "./evidence-store.js";

/** Pack ranking and compression settings, independent of task routing. */
export interface PackPolicy {
  kindWeights: Partial<Record<EvidenceKind, number>>;
  minSavingsTokens: number;
  minSavingsRatio: number;
}
