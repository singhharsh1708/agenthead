/**
 * How a pack orders its items.
 *
 * - `ranked` is the long-standing default. When evidence is cut, pinned items
 *   lead and the rest alternate between the start and end with omissions in the
 *   middle; when everything fits, input order is kept.
 * - `edges` applies the alternating order to every pack, including one that
 *   fits whole, and asks renderers to put the task statement last. Long-context
 *   models use the start and end of the input best and the middle worst.
 * - `descending` is an experimental control arm for the edges A/B, not a
 *   recommended mode: pinned items, then strict rank order from strongest to
 *   weakest, then omission placeholders, with the task last like `edges`.
 */
export const PACK_LAYOUTS = ["ranked", "edges", "descending"] as const;
export type PackLayout = (typeof PACK_LAYOUTS)[number];

/** Layouts that end on the task statement and show their positions. */
export const taskLastLayout = (layout: PackLayout): boolean =>
  layout !== "ranked";

export const DEFAULT_PACK_LAYOUT: PackLayout = "ranked";

export function parsePackLayout(value: string): PackLayout {
  if (!(PACK_LAYOUTS as readonly string[]).includes(value))
    throw new RangeError(
      `Pack layout must be one of: ${PACK_LAYOUTS.join(", ")}`,
    );
  return value as PackLayout;
}

/**
 * The optional recitation arm: the model lists the evidence it will use before
 * it acts. Renderers append this after the task statement.
 */
export const RECITE_INSTRUCTION =
  "Before you act, list the evidence items above that you will use, each exactly as labelled (the path in its <file path=...> tag, or the id in its ## heading), then do the task.";

/**
 * Split items given in descending importance into the two ends of a pack: the
 * first, third, fifth... lead and the second, fourth... trail, nearest the end
 * first, so the weakest items meet in the middle. Callers place omission
 * placeholders between the two halves.
 */
export function splitEdges<T>(ranked: readonly T[]): { head: T[]; tail: T[] } {
  return {
    head: ranked.filter((_, index) => index % 2 === 0),
    tail: ranked.filter((_, index) => index % 2 === 1).reverse(),
  };
}

/** Where an item sits in the pack, so layouts can be compared after the fact. */
export interface PackPosition {
  id: string;
  /** Zero-based index in `items`. */
  position: number;
  role: "pinned" | "evidence" | "omitted";
  /**
   * One-based importance among non-pinned candidates, 1 being the most
   * important. Absent for pinned items and for a pack that fits whole in
   * ranked layout, which never ranks.
   */
  rank?: number;
}

export function buildPositions(
  items: readonly { id: string; mode: string }[],
  pinned: ReadonlySet<string>,
  ranks: ReadonlyMap<string, number>,
): PackPosition[] {
  return items.map((item, position) => {
    const rank = ranks.get(item.id);
    return {
      id: item.id,
      position,
      role: pinned.has(item.id)
        ? "pinned"
        : item.mode === "omitted"
          ? "omitted"
          : "evidence",
      ...(rank === undefined || pinned.has(item.id) ? {} : { rank }),
    };
  });
}
