import {
  DEFAULT_LOCALIZE_FILES,
  DEFAULT_LOCALIZE_HOPS,
  DEFAULT_LOCALIZE_SYMBOLS,
  type FileCandidate,
  type LineCandidate,
  type Localization,
  type LocalizeOptions,
  type SymbolCandidate,
} from "@agenthead/core";
import type { FileGraph, SymbolDefinition } from "./types.js";

type Edges = Map<string, Set<string>>;

/** What `localize` reads: the snapshot, its resolved file edges and a path resolver. */
export interface LocalizeInput {
  snapshot: readonly FileGraph[];
  dependencies: Edges;
  dependents: Edges;
  /** Canonical graph path for a task or caller path, or undefined if unknown. */
  knownFile(file: string): string | undefined;
}

// Mass kept per hop, and the weight of a dependent edge against an import edge.
const DECAY = 0.5;
const DEPENDENT_WEIGHT = 0.7;
const MAX_SEEDS = 20;
// Seed weight of the caller's strongest text match, as for a path the task names.
const SEED_TEXT_WEIGHT = 4;
const MAX_LINE_SPANS = 30;
// The task is prose a person or an agent wrote. Past this, the text only costs
// time in the matching below, so the rest is ignored.
const MAX_TASK_CHARS = 10_000;
const MAX_FRAMES = 50;
const MAX_SPANS_PER_SYMBOL = 3;

const stopWords = new Set(
  "a an and are as at be by for from in is it of on or that the this to with when not does do into than then so if has have get set".split(
    " ",
  ),
);
const commonPathWords = new Set(
  "src lib index test tests dist ts tsx js jsx mjs cjs mts cts py md json main".split(
    " ",
  ),
);
const declarable = new Set([
  "function",
  "class",
  "method",
  "interface",
  "type",
  "enum",
]);

function wordsOf(text: string): string[] {
  const parts = text
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu);
  return (parts ?? [])
    .map((word) =>
      word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word,
    )
    .filter((word) => word.length > 1 && !stopWords.has(word));
}

const round = (value: number) => Math.round(value * 1e4) / 1e4;
const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

interface Frame {
  file: string;
  line: number;
}

/**
 * File:line frames from JS/TS, Python and plain `path:line` mentions, including
 * `file:///abs/path.ts:2:10` URLs as V8 prints them for ES modules.
 */
function frames(task: string, input: LocalizeInput): Frame[] {
  const found: Frame[] = [];
  const text = task.replace(/file:\/\/(?:localhost)?(?=\/)/g, "");
  const patterns = [
    /((?:[A-Za-z]:)?[\p{L}\p{N}_@./\\%-]+\.(?:[cm]?[jt]sx?|py)):(\d+)/gu,
    /File "([^"]+)", line (\d+)/g,
  ];
  for (const pattern of patterns)
    for (const match of text.matchAll(pattern)) {
      if (found.length >= MAX_FRAMES) return found;
      let raw = match[1]!;
      try {
        raw = decodeURIComponent(raw);
      } catch {
        // Not percent-encoded after all.
      }
      raw = raw
        .replaceAll("\\", "/")
        .replace(/^\/(?=[A-Za-z]:\/)/, "")
        .replace(/^\.\//, "");
      const direct = input.knownFile(raw);
      const suffix = [...input.dependencies.keys()]
        .filter((file) => file === raw || file.endsWith("/" + raw))
        .sort(byText);
      for (const file of direct ? [direct] : suffix)
        found.push({ file, line: Number(match[2]) });
    }
  return found;
}

/**
 * Tokens of the task that read as code rather than prose: camelCase,
 * PascalCase, snake_case, dotted names, and anything in backticks or called
 * with parentheses. Plain lowercase words such as "flag" or "request" are
 * prose, and match symbol names only as words.
 */
function identifiers(task: string): Set<string> {
  const name = String.raw`[\p{L}_$][\p{L}\p{N}_$]*`;
  const found = new Set<string>();
  const add = (token: string) => {
    found.add(token);
    for (const part of token.split(".")) found.add(part);
  };
  for (const match of task.matchAll(
    new RegExp(String.raw`${name}(?:\.${name})*`, "gu"),
  )) {
    const token = match[0];
    if (/[\p{Ll}\d]\p{Lu}|[_$]|\./u.test(token)) add(token);
  }
  const dotted = `${name}(?:\\.${name})*`;
  for (const match of task.matchAll(
    new RegExp("`(" + dotted + ")`|(" + name + ")\\(", "gu"),
  ))
    add((match[1] ?? match[2])!);
  return new Set([...found].filter((token) => token.length >= 3));
}

function namedPaths(task: string): Set<string> {
  return new Set(
    (task.match(/[\p{L}\p{N}_@./\\-]+/gu) ?? [])
      .map((name) =>
        name
          .replaceAll("\\", "/")
          .replace(/^\.\//, "")
          .replace(/\.$/, "")
          .replace(/:\d+(?::\d+)?$/, ""),
      )
      .filter((name) => /[/]|[\p{L}_]\.[\p{L}_]/u.test(name)),
  );
}

/**
 * File, function and line localization over the import graph.
 *
 * File stage: seed files from task-named paths, matching symbol names, path
 * words, identifier references and caller seeds; then spread each seed's mass
 * over import and dependent edges (a truncated personalized PageRank, `hops`
 * deep, with half the mass kept per hop). Function stage: score symbols in the
 * kept files by name match, call edges to matched symbols and mentions. Line
 * stage: mark spans inside kept symbols that mention a task identifier or sit
 * on a stack frame the task names. Nothing here reads source files, and the
 * result depends only on the snapshot, the task and the options.
 */
export function localize(
  input: LocalizeInput,
  task: string,
  options: LocalizeOptions = {},
): Localization | undefined {
  task = task.slice(0, MAX_TASK_CHARS);
  const keepFiles = options.files ?? DEFAULT_LOCALIZE_FILES;
  const keepSymbols = options.symbols ?? DEFAULT_LOCALIZE_SYMBOLS;
  const hops = options.hops ?? DEFAULT_LOCALIZE_HOPS;
  for (const [name, value, minimum] of [
    ["files", keepFiles, 1],
    ["symbols", keepSymbols, 1],
    ["hops", hops, 0],
  ] as const)
    if (!Number.isSafeInteger(value) || value < minimum)
      throw new RangeError(
        `Localize ${name} must be a whole number >= ${minimum}`,
      );

  // A graph entry that no longer matches the caller's bytes describes other code.
  const byFile = new Map(input.snapshot.map((graph) => [graph.file, graph]));
  const stale = new Set<string>();
  // Different spellings of one path pool their hashes; any match is fresh.
  const held = new Map<string, Set<string>>();
  for (const [path, hashes] of Object.entries(options.fileHashes ?? {})) {
    const file = input.knownFile(path);
    if (!file || !byFile.has(file)) continue;
    const set = held.get(file) ?? new Set<string>();
    for (const hash of typeof hashes === "string" ? [hashes] : hashes)
      set.add(hash);
    if (set.size > 0) held.set(file, set);
  }
  for (const [file, hashes] of held)
    if (!hashes.has(byFile.get(file)!.hash)) stale.add(file);
  // Half or more stale: the graph describes other code.
  if (held.size > 0 && stale.size * 2 >= held.size)
    return {
      files: [],
      symbols: [],
      lines: [],
      stale: [...stale].sort(byText),
    };

  const snapshot = [...input.snapshot]
    .filter((graph) => !stale.has(graph.file))
    .sort((a, b) => byText(a.file, b.file));
  if (snapshot.length === 0) return undefined;

  const taskWords = new Set(wordsOf(task));
  const idents = identifiers(task);
  const named = namedPaths(task);
  const stack = frames(task, input);
  if (taskWords.size === 0 && idents.size === 0 && stack.length === 0)
    return undefined;

  // Words that many files carry say little; weight each by its rarity.
  const documentFrequency = new Map<string, number>();
  const fileWords = new Map<
    string,
    { path: Set<string>; symbols: Map<SymbolDefinition, Set<string>> }
  >();
  for (const graph of snapshot) {
    const path = new Set(
      wordsOf(graph.file).filter((word) => !commonPathWords.has(word)),
    );
    const symbols = new Map(
      graph.symbols.map((symbol) => [symbol, new Set(wordsOf(symbol.name))]),
    );
    fileWords.set(graph.file, { path, symbols });
    const present = new Set(path);
    for (const set of symbols.values())
      for (const word of set) present.add(word);
    for (const word of present)
      documentFrequency.set(word, (documentFrequency.get(word) ?? 0) + 1);
  }
  const idf = (word: string) =>
    Math.log(1 + snapshot.length / (1 + (documentFrequency.get(word) ?? 0)));

  const exact = (symbol: SymbolDefinition) =>
    symbol.name.length >= 3 &&
    (idents.has(symbol.name) || idents.has(symbol.qualifiedName));
  /** Lexical match of one symbol to the task; 0 when none. */
  function lexical(
    graph: FileGraph,
    symbol: SymbolDefinition,
  ): { score: number; reason?: string } {
    if (exact(symbol))
      return { score: 3, reason: `names \`${symbol.qualifiedName}\`` };
    if (!declarable.has(symbol.kind)) return { score: 0 };
    const words = fileWords.get(graph.file)!.symbols.get(symbol)!;
    if (words.size === 0) return { score: 0 };
    let hit = 0;
    let all = 0;
    for (const word of words) {
      all += idf(word);
      if (taskWords.has(word)) hit += idf(word);
    }
    const fraction = all > 0 ? hit / all : 0;
    return fraction >= 0.5
      ? { score: 1.5 * fraction, reason: `name words match \`${symbol.name}\`` }
      : { score: 0 };
  }

  // The graph stores each symbol's name, not its body. A symbol is taken to run
  // to the line before the next symbol at its depth or shallower, or to the
  // last line the graph saw in the file.
  const extents = new Map<SymbolDefinition, number>();
  for (const graph of snapshot) {
    const last = Math.max(
      1,
      ...graph.symbols.map((symbol) => symbol.endLine),
      ...graph.references.map((reference) => reference.endLine),
      ...graph.calls.map((call) => call.endLine),
    );
    const ordered = graph.symbols
      .filter((symbol) => declarable.has(symbol.kind))
      .sort(
        (a, b) =>
          a.line - b.line ||
          a.column - b.column ||
          byText(a.qualifiedName, b.qualifiedName),
      );
    const depth = (symbol: SymbolDefinition) =>
      symbol.qualifiedName.split(".").length;
    ordered.forEach((symbol, index) => {
      const next = ordered
        .slice(index + 1)
        .find(
          (other) => other.line > symbol.line && depth(other) <= depth(symbol),
        );
      extents.set(symbol, next ? next.line - 1 : last);
    });
  }
  const extent = (symbol: SymbolDefinition) =>
    extents.get(symbol) ?? symbol.endLine;

  // File stage: seeds.
  const stackFiles = new Set(stack.map((frame) => frame.file));
  const callerSeeds = new Set<string>();
  for (const path of options.seedFiles ?? []) {
    const file = input.knownFile(path);
    if (file && !stale.has(file)) callerSeeds.add(file);
  }
  const callerScores = new Map<string, number>();
  for (const [path, score] of Object.entries(options.seedScores ?? {}).sort(
    ([a], [b]) => byText(a, b),
  )) {
    const file = input.knownFile(path);
    if (file && !stale.has(file) && Number.isFinite(score) && score > 0)
      callerScores.set(file, Math.max(callerScores.get(file) ?? 0, score));
  }
  const topCallerScore = Math.max(0, ...callerScores.values());
  const lexicalByFile = new Map<
    string,
    { symbol: SymbolDefinition; score: number; reason: string }[]
  >();
  const seeds = new Map<string, { raw: number; reasons: string[] }>();
  for (const graph of snapshot) {
    const reasons: string[] = [];
    let raw = 0;
    const namedHere = [...named].some(
      (name) => graph.file === name || graph.file.endsWith("/" + name),
    );
    if (namedHere) {
      raw += 4;
      reasons.push("path named in task");
    }
    if (stackFiles.has(graph.file)) {
      raw += 3;
      reasons.push("stack frame in task");
    }
    const pathHits = [...fileWords.get(graph.file)!.path].filter((word) =>
      taskWords.has(word),
    );
    if (pathHits.length) {
      raw += Math.min(3, pathHits.length);
      reasons.push(`path words: ${pathHits.sort().join(", ")}`);
    }
    const matches = graph.symbols
      .flatMap((symbol) => {
        const { score, reason } = lexical(graph, symbol);
        return score > 0 ? [{ symbol, score, reason: reason! }] : [];
      })
      .sort(
        (a, b) =>
          b.score - a.score ||
          a.symbol.line - b.symbol.line ||
          byText(a.symbol.qualifiedName, b.symbol.qualifiedName),
      );
    lexicalByFile.set(graph.file, matches);
    matches.slice(0, 3).forEach((match, index) => {
      raw += match.score / 2 ** index;
      if (index < 2) reasons.push(match.reason);
    });
    // Mentions of a task identifier that this file uses but does not define.
    const defined = new Set(graph.symbols.map((symbol) => symbol.name));
    const used = new Set(
      graph.references
        .filter(
          (reference) =>
            reference.name.length >= 4 &&
            idents.has(reference.name) &&
            !defined.has(reference.name),
        )
        .map((reference) => reference.name),
    );
    if (used.size) {
      raw += Math.min(2, 0.5 * used.size);
      reasons.push(`uses ${[...used].sort().slice(0, 3).join(", ")}`);
    }
    if (callerSeeds.has(graph.file)) {
      raw += 1;
      reasons.push("anchor in evidence");
    }
    const matched = callerScores.get(graph.file);
    if (matched) {
      const share = (SEED_TEXT_WEIGHT * matched) / topCallerScore;
      raw += share;
      reasons.push("text matches task");
    }
    if (raw > 0) seeds.set(graph.file, { raw, reasons });
  }
  if (seeds.size === 0) return undefined;

  const maxRaw = Math.max(...[...seeds.values()].map((seed) => seed.raw));
  const scores = new Map<string, number>();
  const reasons = new Map<string, string[]>();
  for (const [file, seed] of seeds) {
    scores.set(file, seed.raw / maxRaw);
    reasons.set(file, [...seed.reasons]);
  }

  // Spread mass from the strongest seeds over import and dependent edges.
  const neighbors = (file: string) => {
    const list: { file: string; weight: number; relation: string }[] = [];
    for (const target of input.dependencies.get(file) ?? [])
      list.push({ file: target, weight: 1, relation: "imported by" });
    for (const source of input.dependents.get(file) ?? [])
      list.push({
        file: source,
        weight: DEPENDENT_WEIGHT,
        relation: "imports",
      });
    const total = list.reduce((sum, entry) => sum + entry.weight, 0);
    return list
      .sort((a, b) => byText(a.file, b.file))
      .map((entry) => ({ ...entry, share: entry.weight / total }));
  };
  const strongest = [...seeds]
    .sort(([a, x], [b, y]) => y.raw - x.raw || byText(a, b))
    .slice(0, MAX_SEEDS);
  const spread = new Map<
    string,
    { mass: number; hop: number; origin: string; relation: string }
  >();
  for (const [origin, seed] of strongest) {
    let frontier = new Map<string, number>([[origin, seed.raw / maxRaw]]);
    const relationOf = new Map<string, string>();
    for (let hop = 1; hop <= hops; hop++) {
      const next = new Map<string, number>();
      for (const [file, mass] of [...frontier].sort(([a], [b]) =>
        byText(a, b),
      )) {
        for (const edge of neighbors(file)) {
          if (edge.file === origin || stale.has(edge.file)) continue;
          const moved = mass * DECAY * edge.share;
          next.set(edge.file, (next.get(edge.file) ?? 0) + moved);
          if (hop === 1) relationOf.set(edge.file, edge.relation);
        }
      }
      for (const [file, mass] of [...next].sort(([a], [b]) => byText(a, b))) {
        scores.set(file, (scores.get(file) ?? 0) + mass);
        const best = spread.get(file);
        if (!best || mass > best.mass)
          spread.set(file, {
            mass,
            hop,
            origin,
            relation: hop === 1 ? relationOf.get(file)! : `${hop} hops from`,
          });
      }
      frontier = next;
    }
  }
  for (const [file, via] of spread)
    if (!seeds.has(file)) reasons.set(file, [`${via.relation} ${via.origin}`]);
    else reasons.get(file)!.push(`${via.relation} ${via.origin}`);

  const files: FileCandidate[] = [...scores]
    .map(([file, score]) => ({
      file,
      score: round(score),
      reasons: reasons.get(file) ?? [],
    }))
    .sort((a, b) => b.score - a.score || byText(a.file, b.file))
    .slice(0, keepFiles);
  const fileScore = new Map(files.map((entry) => [entry.file, entry.score]));
  const topFile = files[0]!.score || 1;

  // Function stage: symbols in the kept files that carry some signal.
  const kept = snapshot.filter((graph) => fileScore.has(graph.file));
  const lexicalScore = new Map<SymbolDefinition, number>();
  for (const graph of kept)
    for (const match of lexicalByFile.get(graph.file) ?? [])
      lexicalScore.set(match.symbol, match.score);
  const byName = new Map<
    string,
    { graph: FileGraph; symbol: SymbolDefinition }[]
  >();
  for (const graph of kept)
    for (const symbol of graph.symbols)
      if (declarable.has(symbol.kind)) {
        const list = byName.get(symbol.name) ?? [];
        list.push({ graph, symbol });
        byName.set(symbol.name, list);
      }
  const symbolReasons = new Map<SymbolDefinition, string[]>();
  const symbolScore = new Map<SymbolDefinition, number>();
  const credit = (symbol: SymbolDefinition, score: number, reason: string) => {
    symbolScore.set(symbol, (symbolScore.get(symbol) ?? 0) + score);
    const list = symbolReasons.get(symbol) ?? [];
    if (!list.includes(reason)) list.push(reason);
    symbolReasons.set(symbol, list);
  };
  for (const graph of kept)
    for (const match of lexicalByFile.get(graph.file) ?? [])
      credit(match.symbol, 2 * match.score, match.reason);
  // Call edges: callers of a matched symbol and callees of a matched caller.
  for (const graph of kept) {
    const own = new Map(
      graph.symbols.map((symbol) => [symbol.qualifiedName, symbol]),
    );
    for (const call of graph.calls) {
      const caller = call.caller ? own.get(call.caller) : undefined;
      const callees = (byName.get(call.name) ?? []).filter(
        (entry) => entry.symbol !== caller,
      );
      if (!caller || callees.length === 0 || callees.length > 3) continue;
      const callerLexical = lexicalScore.get(caller) ?? 0;
      for (const { symbol } of callees) {
        const calleeLexical = lexicalScore.get(symbol) ?? 0;
        if (callerLexical > 0)
          credit(
            symbol,
            callerLexical,
            `called by \`${caller.qualifiedName}\``,
          );
        if (calleeLexical > 0 && declarable.has(caller.kind))
          credit(caller, calleeLexical, `calls \`${symbol.qualifiedName}\``);
      }
    }
  }
  // Mentions and stack frames land on the innermost symbol that holds them.
  const innermost = (graph: FileGraph, line: number) =>
    graph.symbols
      .filter(
        (symbol) =>
          declarable.has(symbol.kind) &&
          symbol.line <= line &&
          line <= extent(symbol),
      )
      .sort(
        (a, b) =>
          extent(a) - a.line - (extent(b) - b.line) ||
          byText(a.qualifiedName, b.qualifiedName),
      )[0];
  const marks = new Map<SymbolDefinition, Map<number, string>>();
  const mark = (symbol: SymbolDefinition, line: number, reason: string) => {
    const lines = marks.get(symbol) ?? new Map<number, string>();
    if (!lines.has(line)) lines.set(line, reason);
    marks.set(symbol, lines);
  };
  for (const graph of kept) {
    for (const reference of graph.references) {
      if (reference.name.length < 3 || !idents.has(reference.name)) continue;
      const symbol = innermost(graph, reference.line);
      if (!symbol) continue;
      credit(symbol, 0.5, `mentions \`${reference.name}\``);
      mark(symbol, reference.line, `mentions \`${reference.name}\``);
    }
    for (const frame of stack) {
      if (frame.file !== graph.file) continue;
      const symbol = innermost(graph, frame.line);
      if (!symbol) continue;
      credit(symbol, 2, `stack frame at line ${frame.line}`);
      mark(symbol, frame.line, `stack frame at line ${frame.line}`);
    }
    for (const symbol of graph.symbols)
      if (declarable.has(symbol.kind) && exact(symbol))
        mark(symbol, symbol.line, `declares \`${symbol.qualifiedName}\``);
  }
  const ranked = [...symbolScore]
    .map(([definition, score]) => ({
      definition,
      candidate: {
        file: definition.file,
        name: definition.name,
        qualifiedName: definition.qualifiedName,
        kind: definition.kind,
        line: definition.line,
        endLine: extent(definition),
        score: round(score + (fileScore.get(definition.file) ?? 0) / topFile),
        reasons: symbolReasons.get(definition)!,
      } satisfies SymbolCandidate,
    }))
    .sort(
      (a, b) =>
        b.candidate.score - a.candidate.score ||
        byText(a.candidate.file, b.candidate.file) ||
        a.candidate.line - b.candidate.line ||
        byText(a.candidate.qualifiedName, b.candidate.qualifiedName),
    )
    .slice(0, keepSymbols);
  const symbols = ranked.map((entry) => entry.candidate);

  // Line stage: contiguous marked lines inside the kept symbols.
  const lines: LineCandidate[] = [];
  for (const { definition, candidate: symbol } of ranked) {
    if (!marks.has(definition)) continue;
    const marked = [...marks.get(definition)!].sort(([a], [b]) => a - b);
    const spans: { start: number; end: number; reasons: string[] }[] = [];
    for (const [line, reason] of marked) {
      const last = spans.at(-1);
      if (last && line - last.end <= 2) {
        last.end = line;
        if (!last.reasons.includes(reason)) last.reasons.push(reason);
      } else spans.push({ start: line, end: line, reasons: [reason] });
    }
    for (const span of spans.slice(0, MAX_SPANS_PER_SYMBOL))
      lines.push({
        file: symbol.file,
        symbol: symbol.qualifiedName,
        startLine: span.start,
        endLine: span.end,
        reasons: span.reasons.slice(0, 3),
      });
  }
  return {
    files,
    symbols,
    lines: lines.slice(0, MAX_LINE_SPANS),
    stale: [...stale].sort(byText),
  };
}
