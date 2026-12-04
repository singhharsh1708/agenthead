// Z[i] is the number of items that match the sequence prefix starting at i.
// Reuse the last matching interval to compute all prefix lengths in one pass.
function prefixMatches(items: number[]): Uint32Array {
  const matches = new Uint32Array(items.length);
  let left = 0;
  let right = 0;
  for (let i = 1; i < items.length; i++) {
    let length = i < right ? Math.min(right - i, matches[i - left]!) : 0;
    while (i + length < items.length && items[i + length] === items[length])
      length++;
    matches[i] = length;
    if (i + length > right) {
      left = i;
      right = i + length;
    }
  }
  return matches;
}

type ReportRun = (start: number, end: number, width: number) => void;

// A repeat lies in one half or crosses the midpoint. In a crossing repeat
// of width w, the midpoint matches the position w lines before or after it.
// Extend each pair in both directions to find the entire periodic interval.
function findRuns(ids: number[], from: number, to: number, report: ReportRun) {
  if (to - from < 2) return;
  if (to - from === 2) {
    if (ids[from] === ids[from + 1]) report(from, to, 1);
    return;
  }
  const mid = Math.floor((from + to) / 2);
  const left = ids.slice(from, mid);
  const right = ids.slice(mid, to);
  // Look up all matches against the right prefix or the reversed left suffix.
  // -1 separates the reference half from the full interval being searched.
  const forward = prefixMatches(right.concat(-1, left, right));
  left.reverse();
  right.reverse();
  const backward = prefixMatches(left.concat(-1, right, left));
  for (let width = 1; width <= left.length; width++) {
    const before = mid - width;
    const after = mid + width;
    const prefix = forward[right.length + 1 + before - from]!;
    const suffix = backward[left.length + 1 + to - after]!;
    report(before - backward[width]!, mid + prefix, width);
    report(mid - suffix, after + forward[width]!, width);
  }
  findRuns(ids, from, mid, report);
  findRuns(ids, mid, to, report);
}

/** Fold adjacent complete copies, retaining the first copy and the total count. */
export function foldDuplicates(text: string): string {
  const lines = text.split(/(?<=\n)/);
  const bodies = lines.map((line) => line.replace(/\r?\n$/, ""));
  const offsets = [0];
  const labels = new Map<string, number>();
  const ids = bodies.map((body, i) => {
    offsets.push(offsets[i]! + lines[i]!.length);
    const id = labels.get(body) ?? labels.size;
    labels.set(body, id);
    return id;
  });
  if (labels.size === lines.length) return text;
  const best = new Map<
    number,
    { after: number; keepUntil: number; marker: string; saved: number }
  >();
  findRuns(ids, 0, ids.length, (start, end, width) => {
    const copies = Math.floor((end - start) / width);
    if (copies < 2) return;
    const after = start + copies * width;
    const ending = lines[after - 1]!.slice(bodies[after - 1]!.length);
    const keepUntil =
      width === 1
        ? offsets[start]! + bodies[start]!.length
        : offsets[start + width]!;
    const marker =
      (width === 1 ? ` [×${copies}]` : `[${width}-line block ×${copies}]`) +
      ending;
    const saved = offsets[after]! - keepUntil - marker.length;
    if (saved > (best.get(start)?.saved ?? 0))
      best.set(start, { after, keepUntil, marker, saved });
  });
  const output: string[] = [];
  for (let i = 0; i < lines.length;) {
    const run = best.get(i);
    if (run) {
      output.push(text.slice(offsets[i], run.keepUntil), run.marker);
      i = run.after;
    } else {
      output.push(lines[i++]!);
    }
  }
  return output.join("");
}
