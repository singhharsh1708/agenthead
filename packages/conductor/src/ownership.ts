type Range = readonly [number, number];
interface Edge {
  to: number;
  ranges?: Range[];
}
type Automaton = Edge[][];
const any: Range[] = [[1, 0xffff]];
const segment: Range[] = [
  [1, 46],
  [48, 0xffff],
];

function complement(ranges: Range[]): Range[] {
  const result: Range[] = [];
  let start = 1;
  for (const [low, high] of ranges.sort((a, b) => a[0] - b[0])) {
    if (low > start) result.push([start, low - 1]);
    start = Math.max(start, high + 1);
  }
  if (start <= 0xffff) result.push([start, 0xffff]);
  return result;
}

/** Deliberately bounded glob grammar, shared by validation and file auditing. */
function compile(pattern: string): Automaton {
  if (
    !pattern ||
    pattern.startsWith("/") ||
    pattern.includes("\\") ||
    pattern.split("").some((char) => char.charCodeAt(0) < 32) ||
    /[{}()!]/.test(pattern.replace(/\[[^\]]*\]/g, "")) ||
    pattern.split("/").some((part) => ["", ".", "..", ".git"].includes(part)) ||
    /^[A-Za-z]:/.test(pattern)
  )
    throw new Error(`Invalid owned path ${JSON.stringify(pattern)}`);
  const states: Automaton = [[]];
  let at = 0;
  const next = () => {
    states.push([]);
    return states.length - 1;
  };
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i]!;
    const end = next();
    if (char === "*") {
      if (pattern[i + 1] === "*") {
        if (
          (i > 0 && pattern[i - 1] !== "/") ||
          (i + 2 < pattern.length && pattern[i + 2] !== "/")
        )
          throw new Error("** must occupy a whole path segment");
        i++;
        if (pattern[i + 1] === "/") {
          // **/ is either empty or any prefix ending with a slash.
          const middle = next();
          states[at]!.push({ to: end }, { to: middle, ranges: any });
          states[middle]!.push(
            { to: middle, ranges: any },
            { to: end, ranges: [[47, 47]] },
          );
          states[at]!.push({ to: end, ranges: [[47, 47]] });
          i++;
        } else {
          states[at]!.push({ to: end }, { to: at, ranges: any });
        }
      } else states[at]!.push({ to: end }, { to: at, ranges: segment });
    } else if (char === "?") {
      states[at]!.push({ to: end, ranges: segment });
    } else if (char === "[") {
      const close = pattern.indexOf("]", i + 1);
      if (close < 0) throw new Error(`Unclosed character class in ${pattern}`);
      let body = pattern.slice(i + 1, close);
      const negate = body.startsWith("!") || body.startsWith("^");
      if (negate) body = body.slice(1);
      if (!body || body.includes("[") || body.includes("/"))
        throw new Error(`Invalid character class in ${pattern}`);
      let ranges: Range[] = [];
      for (let j = 0; j < body.length; j++) {
        const low = body.charCodeAt(j);
        let high = low;
        if (body[j + 1] === "-" && j + 2 < body.length) {
          high = body.charCodeAt(j + 2);
          j += 2;
        }
        if (high < low)
          throw new Error(`Invalid character range in ${pattern}`);
        ranges.push([low, high]);
      }
      if (negate) ranges = complement(ranges);
      // Character classes, including negated ones, never match a slash.
      ranges = ranges.flatMap(([low, high]) =>
        segment.flatMap(([a, b]): Range[] =>
          Math.max(low, a) <= Math.min(high, b)
            ? [[Math.max(low, a), Math.min(high, b)]]
            : [],
        ),
      );
      states[at]!.push({ to: end, ranges });
      i = close;
    } else {
      if (char === "]") throw new Error(`Unexpected ] in ${pattern}`);
      states[at]!.push({
        to: end,
        ranges: [[char.charCodeAt(0), char.charCodeAt(0)]],
      });
    }
    at = end;
  }
  // The final state need not have the largest index (**/ uses an extra state).
  const accept = next();
  states[at]!.push({ to: accept });
  return states;
}

/** Product-automaton reachability detects overlaps even for files not yet on disk. */
function intersects(a: Automaton, b: Automaton): boolean {
  const queue: [number, number][] = [[0, 0]];
  const seen = new Set<string>();
  for (let index = 0; index < queue.length; index++) {
    const [left, right] = queue[index]!;
    const key = `${left}:${right}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (left === a.length - 1 && right === b.length - 1) return true;
    for (const edge of a[left]!) if (!edge.ranges) queue.push([edge.to, right]);
    for (const edge of b[right]!) if (!edge.ranges) queue.push([left, edge.to]);
    for (const x of a[left]!)
      for (const y of b[right]!) {
        if (
          x.ranges &&
          y.ranges &&
          x.ranges.some(([low, high]) =>
            y.ranges!.some(
              ([otherLow, otherHigh]) => low <= otherHigh && otherLow <= high,
            ),
          )
        )
          queue.push([x.to, y.to]);
      }
  }
  return false;
}

function patterns(path: string): Automaton[] {
  if (path.endsWith("/")) return [compile(`${path}**`)];
  const exact = compile(path);
  return ["*", "?", "["].some((char) => path.includes(char))
    ? [exact]
    : [exact, compile(`${path}/**`)];
}

export interface Ownership {
  id: string;
  ownedPaths: string[];
}

export function validateOwnership(parts: readonly Ownership[]): void {
  if (parts.length === 0)
    throw new Error("A parallel plan needs at least one part");
  const ids = new Set<string>();
  const compiled = parts.map((part) => {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(part.id) ||
      ids.has(part.id.toLowerCase())
    )
      throw new Error(
        `Invalid or duplicate part id ${JSON.stringify(part.id)}`,
      );
    ids.add(part.id.toLowerCase());
    if (!Array.isArray(part.ownedPaths) || part.ownedPaths.length === 0)
      throw new Error(`Part ${part.id} needs ownedPaths`);
    return part.ownedPaths.map((path) => ({ path, automata: patterns(path) }));
  });
  for (let i = 0; i < parts.length; i++)
    for (let j = i + 1; j < parts.length; j++) {
      for (const a of compiled[i]!)
        for (const b of compiled[j]!) {
          if (a.automata.some((x) => b.automata.some((y) => intersects(x, y))))
            throw new Error(
              `Overlapping ownership: ${parts[i]!.id} (${a.path}) and ${parts[j]!.id} (${b.path})`,
            );
        }
    }
}

export function owns(paths: string[], file: string): boolean {
  // Git paths are repository-relative, with POSIX separators on every platform.
  if (
    !file ||
    file.startsWith("/") ||
    file.includes("\\") ||
    file.split("/").some((part) => ["", ".", "..", ".git"].includes(part))
  )
    return false;
  const literal: Automaton = file
    .split("")
    .map((char, index) => [
      { to: index + 1, ranges: [[char.charCodeAt(0), char.charCodeAt(0)]] },
    ]);
  literal.push([]);
  return paths.some((path) =>
    patterns(path).some((glob) => intersects(glob, literal)),
  );
}
