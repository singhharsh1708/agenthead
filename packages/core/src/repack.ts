import {
  buildPack,
  packPinnedIds,
  type BuildPackOptions,
  type ContextPack,
  type GraphSignals,
} from "./pack.js";
import { approximateTokenCounter, tokenContentKind } from "./compressors.js";

export interface PlanReference {
  name: string;
  files: string[];
}

export interface PlanRepackEvidence {
  resolved: PlanReference[];
  plan_unresolved: string[];
  added: string[];
  dropped: string[];
  budget: number;
  usedTokens: number;
  pinnedOverflow: number;
  localization?: ContextPack["localization"];
}

/** Backtick contents can also name evidence IDs that FTS does not index. */
export function quotedPlanCitations(plan: string): string[] {
  return [
    ...new Set([...plan.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]!.trim())),
  ];
}

/** Only explicit code-like references may resolve; prose only influences ranking. */
export function planCitations(
  plan: string,
  knownPaths: readonly string[] = [],
  graph?: GraphSignals,
): string[] {
  const quoted = new Set(
    quotedPlanCitations(plan).flatMap(
      (text) => text.match(/[\p{L}_$][\p{L}\p{N}_$./\\-]*/gu) ?? [],
    ),
  );
  return [
    ...new Set(
      [...plan.matchAll(/[\p{L}_$][\p{L}\p{N}_$./\\-]*/gu)]
        .filter((match) => {
          const name = match[0].replace(/\.$/, "");
          return (
            quoted.has(name) ||
            knownPaths.some(
              (path) => path === name || path.endsWith("/" + name),
            ) ||
            (/\.[\p{L}\p{N}]+$/u.test(name) &&
              !/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(name) &&
              !/^(?:node|react|vue|next|nuxt|angular|ember|backbone|three|d3|socket)\.js$/i.test(
                name,
              )) ||
            /[\p{L}\p{N}]_[\p{L}\p{N}]/u.test(name) ||
            /[a-z\d][A-Z]/.test(name) ||
            /^\(/.test(plan.slice(match.index + match[0].length)) ||
            (!/^(?:[A-Za-z]\.)+[A-Za-z]$/.test(name) &&
              (/[/\\]/.test(name) || /\.[\p{L}\p{N}]+$/u.test(name)) &&
              graphPath(name, graph))
          );
        })
        .map((match) => match[0].replace(/\.$/, "")),
    ),
  ];
}

/** Ambiguous slash prose must name an actual graph path, not just match a symbol. */
function graphPath(name: string, graph?: GraphSignals): boolean {
  try {
    return (
      graph
        ?.resolveTaskFiles(name)
        .some((file) => file === name || file.endsWith("/" + name)) ?? false
    );
  } catch {
    return false;
  }
}

export function resolvePlan(
  plan: string,
  graph?: GraphSignals,
  knownPaths: readonly string[] = [],
) {
  const resolved: PlanReference[] = [];
  const plan_unresolved: string[] = [];
  for (const name of planCitations(plan, knownPaths, graph)) {
    let files: readonly string[] = [];
    try {
      files = graph?.resolveTaskFiles(name) ?? [];
    } catch {
      // An unavailable graph leaves citations unresolved.
    }
    if (files.length)
      resolved.push({ name, files: [...new Set(files)].sort() });
    else plan_unresolved.push(name);
  }
  return { resolved, plan_unresolved };
}

/** Re-query at the original ceiling; citations beyond the remaining pin budget rank normally. */
export function repackAfterPlan(
  options: BuildPackOptions,
  previous: ContextPack,
  plan: string,
): { pack: ContextPack; evidence: PlanRepackEvidence } {
  const redactMetadata = <T>(value: T): T =>
    options.store
      ? (JSON.parse(options.store.redact(JSON.stringify(value))) as T)
      : value;
  const finish = (pack: ContextPack, evidence: PlanRepackEvidence) => ({
    pack: pack.localization
      ? { ...pack, localization: redactMetadata(pack.localization) }
      : pack,
    evidence: redactMetadata(evidence),
  });
  plan = options.store?.redact(plan) ?? plan;
  if (!plan.trim())
    return finish(previous, {
      resolved: [],
      plan_unresolved: [],
      added: [],
      dropped: [],
      budget: previous.budget,
      usedTokens: previous.usedTokens,
      pinnedOverflow: previous.pinnedOverflow,
      ...(previous.localization ? { localization: previous.localization } : {}),
    });
  const references = resolvePlan(
    plan,
    options.graphSignals,
    options.candidates.flatMap((r) =>
      r.source.type === "file" ? [r.source.path] : [],
    ),
  );
  const paths = [...new Set(references.resolved.flatMap((ref) => ref.files))];
  const normalize = (path: string) =>
    path.replaceAll("\\", "/").replace(/^\.\//, "");
  const cited = options.candidates.filter((record) => {
    if (plan.includes("`" + record.id + "`")) return true;
    if (record.source.type !== "file") return false;
    const path = normalize(record.source.path);
    return (
      paths.some(
        (file) =>
          path === normalize(file) || normalize(record.id) === normalize(file),
      ) ||
      references.plan_unresolved.some(
        (name) =>
          normalize(name) === path || path.endsWith("/" + normalize(name)),
      )
    );
  });
  const candidates = [
    ...new Map(
      options.candidates.map((record) => [record.id, record]),
    ).values(),
  ];
  const pins = new Set([
    ...(options.pinnedIds ?? []),
    ...packPinnedIds(previous),
  ]);
  const counter = options.tokenCounter ?? approximateTokenCounter;
  const tokens = (record: (typeof candidates)[number]) => {
    const text =
      record.content ??
      options.store!.readRaw(record.blob_hash!).toString("utf8");
    return counter.count(text, tokenContentKind(record));
  };
  let remaining =
    previous.budget -
    candidates
      .filter((r) => pins.has(r.id))
      .reduce((sum, r) => sum + tokens(r), 0);
  for (const record of cited) {
    if (pins.has(record.id)) continue;
    const count = tokens(record);
    if (count <= remaining) {
      pins.add(record.id);
      remaining -= count;
    }
  }
  const pack = buildPack({
    ...options,
    candidates,
    // Redact before the paths enter the task text: localization splits and
    // lowercases path words, which redacting the finished output cannot catch.
    task: `${options.task}\n\nPlan:\n${plan}\n\nResolved files:\n${options.store?.redact(paths.join("\n")) ?? paths.join("\n")}`,
    budget: previous.budget,
    policy: { ...options.policy, noopBelowTokens: 0, noopNamedFiles: false },
    pinnedIds: [...pins],
    automaticPins: false,
    localize: options.localize,
  });
  const sent = (value: ContextPack) =>
    new Set(
      value.noop
        ? []
        : value.items
            .filter((item) => item.mode !== "omitted")
            .map((item) => item.id),
    );
  const before = sent(previous);
  const after = sent(pack);
  return finish(pack, {
    ...references,
    added: [...after].filter((id) => !before.has(id)).sort(),
    dropped: [...before].filter((id) => !after.has(id)).sort(),
    budget: pack.budget,
    usedTokens: pack.usedTokens,
    pinnedOverflow: pack.pinnedOverflow,
    ...(pack.localization ? { localization: pack.localization } : {}),
  });
}
