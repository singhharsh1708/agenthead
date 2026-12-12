import { readFileSync, statSync } from "node:fs";
import { isUtf8 } from "node:buffer";
import { join, resolve } from "node:path";
import {
  DEFAULT_NOOP_BELOW_TOKENS,
  EvidenceStore,
  readToolCalls,
  summarizeToolCalls,
  parsePackLayout,
  RECITE_INSTRUCTION,
  taskLastLayout,
  WorkspaceBoundary,
  type EvidenceKind,
  type EvidenceSource,
  type PackLocalize,
  type PackLayout,
} from "@agenthead/core";
import {
  CommandError,
  UsageError,
  databaseFile,
  emit,
  openStore,
  parse,
  type Context,
} from "./context.js";
import { directorySize, readTotals, recordEvent } from "./ledger.js";
import { packEvidence, planEvidence } from "./pack-adapter.js";
import { loadGraphSignals } from "@agenthead/graph";

const kinds = [
  "source",
  "tool_output",
  "test_result",
  "doc",
  "decision",
  "error",
  "inference",
] as const satisfies readonly EvidenceKind[];

function noExtraArguments(positionals: string[], command: string): void {
  if (positionals.length > 0) {
    throw new UsageError(
      `agenthead ${command} takes no arguments, got ${JSON.stringify(positionals[0])}`,
    );
  }
}

export async function init(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {});
  noExtraArguments(positionals, "init");
  const created = !statSafe(join(ctx.cwd, databaseFile));
  new EvidenceStore(ctx.cwd).close();
  const path = join(ctx.cwd, ".agenthead");
  emit(
    ctx,
    values.json,
    { path, created },
    created
      ? `Initialized agenthead store in ${path}`
      : `Already initialized: ${path}`,
  );
}

function statSafe(path: string): boolean {
  try {
    statSync(path);
    return true;
  } catch {
    return false;
  }
}

export async function readStdin(ctx: Context): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of ctx.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function lineCount(text: string): number {
  return Math.max(1, text.replace(/\n$/, "").split("\n").length);
}

export async function ingest(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, { kind: { type: "string" } });
  if (positionals.length > 1) {
    throw new UsageError("agenthead ingest takes one file, or '-' for stdin");
  }
  const kind = (values.kind ?? undefined) as EvidenceKind | undefined;
  if (kind !== undefined && !kinds.includes(kind)) {
    throw new UsageError(
      `Unknown --kind ${JSON.stringify(kind)}; expected one of ${kinds.join(", ")}`,
    );
  }
  const target = positionals[0];
  const store = openStore(ctx);
  try {
    let input: Buffer;
    let source: EvidenceSource;
    let defaultKind: EvidenceKind;
    let name: string;
    if (target === undefined || target === "-") {
      if (ctx.stdin.isTTY) {
        throw new UsageError(
          "Nothing to ingest: pass a file, or pipe output in (command | agenthead ingest -)",
        );
      }
      input = await readStdin(ctx);
      if (input.length === 0) throw new CommandError("No input on stdin");
      source = { type: "command", command: "stdin", exit_code: 0 };
      defaultKind = "tool_output";
      name = "stdin";
    } else {
      const { absolutePath, requestedPath } = new WorkspaceBoundary(
        ctx.cwd,
      ).resolveSource(target);
      const stats = statOrUndefined(absolutePath);
      if (!stats) throw new CommandError(`File not found: ${target}`);
      if (stats.isDirectory()) {
        throw new CommandError(`${target} is a directory; ingest takes a file`);
      }
      input = readFileSync(absolutePath);
      source = {
        type: "file",
        path: requestedPath,
        start_line: 1,
        end_line: lineCount(input.toString("utf8")),
      };
      defaultKind = "source";
      name = target;
    }
    const meta = {
      source,
      provenance: "observed",
      produced_by: "agenthead-cli",
      task_id: "cli",
    } as const;
    const stored = kind ?? defaultKind;
    const record =
      stored === "tool_output"
        ? store.put({ ...meta, kind: stored, raw: input })
        : store.put({
            ...meta,
            kind: stored,
            content: decodeText(input, name),
          });
    const original = store.getOriginal(record.id);
    const redacted = !original.bytes.equals(input);
    emit(
      ctx,
      values.json,
      {
        id: record.id,
        kind: record.kind,
        handle: original.handle,
        bytes: original.bytes.length,
        redacted,
      },
      `Stored ${record.id} (${record.kind}, ${original.bytes.length} bytes)\n` +
        `Recover with: agenthead recover ${original.handle}` +
        (redacted ? "\nSecrets were redacted before storing." : ""),
    );
  } finally {
    store.close();
  }
}

export function statOrUndefined(path: string) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

export function decodeText(bytes: Buffer, name: string): string {
  if (bytes.includes(0) || !isUtf8(bytes)) {
    throw new CommandError(
      `${name} is not UTF-8 text; use --kind tool_output to archive it as raw bytes`,
    );
  }
  return bytes.toString("utf8");
}

/** Positive whole-number limits for localization, validated. */
export function localizeLimits(values: {
  "loc-files"?: string;
  "loc-symbols"?: string;
}): { files?: number; symbols?: number } {
  const limit = (flag: "loc-files" | "loc-symbols") => {
    const value = values[flag];
    if (value === undefined) return undefined;
    if (!/^[1-9]\d{0,5}$/.test(value))
      throw new UsageError(`--${flag} must be a positive whole number`);
    return Number(value);
  };
  return { files: limit("loc-files"), symbols: limit("loc-symbols") };
}

/** `--localize graph` with its optional limits, validated; undefined when off. */
export function localizeOption(values: {
  localize?: string;
  "loc-files"?: string;
  "loc-symbols"?: string;
}): PackLocalize | undefined {
  const limits = localizeLimits(values);
  if (values.localize === undefined) {
    for (const flag of ["loc-files", "loc-symbols"] as const)
      if (values[flag] !== undefined)
        throw new UsageError(`--${flag} needs --localize graph`);
    return undefined;
  }
  if (values.localize !== "graph")
    throw new UsageError('--localize must be "graph"');
  return { mode: "graph", ...limits };
}

export async function pack(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {
    task: { type: "string" },
    budget: { type: "string" },
    "edit-context": { type: "boolean" },
    "query-file": { type: "string" },
    localize: { type: "string" },
    "loc-files": { type: "string" },
    "loc-symbols": { type: "string" },
    layout: { type: "string" },
    recite: { type: "boolean" },
  });
  noExtraArguments(positionals, "pack");
  if (!values.task?.trim() && !values["query-file"])
    throw new UsageError('--task "<text>" is required');
  const task = values.task ?? "";
  const plan =
    values["query-file"] === undefined
      ? undefined
      : readFileSync(resolve(ctx.cwd, values["query-file"]), "utf8");
  if (plan !== undefined && !plan.trim())
    throw new UsageError("--query-file must contain a non-empty plan");
  if (values.budget !== undefined && !/^[1-9]\d*$/.test(values.budget)) {
    throw new UsageError("--budget must be a positive whole number of tokens");
  }
  let layout: PackLayout = "ranked";
  if (values.layout !== undefined) {
    try {
      layout = parsePackLayout(values.layout);
    } catch {
      throw new UsageError("--layout must be ranked, edges or descending");
    }
  }
  // Without --budget, core sizes the pack and may decide to send none.
  const budget =
    values.budget === undefined ? undefined : Number(values.budget);
  const localize = localizeOption(values);
  const store = openStore(ctx);
  try {
    const graph = loadGraphSignals(ctx.cwd);
    const records =
      plan === undefined
        ? store.searchTask(task)
        : planEvidence(store, task, plan, graph);
    const fresh = records.filter((record) => !record.stale);
    const skippedStale = records.length - fresh.length;
    if (skippedStale > 0 && !values.json)
      ctx.stderr.write(
        `agenthead: skipped ${skippedStale} stale evidence record${skippedStale === 1 ? "" : "s"}\n`,
      );
    const previous =
      plan === undefined
        ? undefined
        : packEvidence(
            store,
            store.searchTask(task).filter((record) => !record.stale),
            task,
            budget,
            graph,
            values["edit-context"],
            layout,
            localize,
          );
    const packed = packEvidence(
      store,
      fresh,
      task,
      budget,
      graph,
      values["edit-context"],
      layout,
      localize,
      plan,
      previous,
    );
    if (packed.planRepack)
      store.ledgerAdd({
        kind: "inference",
        text: JSON.stringify({ event: "plan_repack", ...packed.planRepack }),
        produced_by: "agenthead-cli",
        task_id: "plan-repack",
      });
    recordEvent(ctx.cwd, {
      type: "pack",
      usedTokens: packed.usedTokens,
      savedTokens: packed.savedTokens,
      omitted: packed.omitted.length,
    });
    const lines: string[] = [];
    for (const item of packed.items) {
      if (item.mode === "omitted") {
        lines.push(
          `[omitted over budget: ${item.id}; full text: agenthead recover ${item.handle}]`,
          "",
        );
        continue;
      }
      const how =
        item.mode === "view"
          ? `compressed view; full text: agenthead recover ${item.handle}`
          : "full";
      const location =
        item.mode === "full" && item.source
          ? `; likely edit: ${item.source.path}:${item.source.start_line}-${item.source.end_line}`
          : "";
      lines.push(
        `## ${item.id} [${item.kind}, ${how}${location}]`,
        item.text,
        "",
      );
    }
    const matched = fresh.length - packed.skippedBinary;
    if (packed.noop && matched > 0) {
      lines.push(
        packed.noopReason === "named_files"
          ? "No pack: all AgentHead would keep in full is files the task names, so read those directly, or pass --budget to pack the evidence anyway."
          : `No pack: the matching files hold ${packed.candidateTokens} tokens, under the ${DEFAULT_NOOP_BELOW_TOKENS}-token threshold, so read them directly, or pass --budget to pack them anyway.`,
      );
    } else if (packed.items.length === 0) {
      lines.push("No evidence matched the task.");
    }
    if (packed.localization?.status === "applied")
      lines.push(
        "Graph localization:",
        ...packed.localization.files.map(
          (file) => `  ${file.file} (${file.reasons.join("; ")})`,
        ),
      );
    lines.push(
      packed.noop
        ? `Task class ${packed.taskClass}; output style ${packed.outputStyle}.`
        : `Used ${packed.usedTokens} of ${packed.budget} tokens; task class ${packed.taskClass}; output style ${packed.outputStyle}.`,
    );
    if (packed.localization?.status === "fallback" && !values.json) {
      ctx.stderr.write(
        `agenthead: --localize graph fell back to ordinary ranking (${packed.localization.reason}); run \`agenthead graph index\` to build or refresh the graph\n`,
      );
    }
    if (packed.pinnedOverflow > 0) {
      ctx.stderr.write(
        `agenthead: warning: pinned evidence alone exceeds the budget by ${packed.pinnedOverflow} tokens\n`,
      );
    }
    // The edges layout ends on the task, where long-context models attend best.
    // The recitation arm follows it.
    const sent = !packed.noop && packed.items.length > 0;
    if (taskLastLayout(layout) && sent)
      lines.push(
        "",
        task.trim() ? "## Task" : "## Plan",
        store.redact(task.trim() ? task : (plan ?? "")),
      );
    if (values.recite && sent) lines.push("", RECITE_INSTRUCTION);
    emit(
      ctx,
      values.json,
      {
        taskClass: packed.taskClass,
        outputStyle: packed.outputStyle,
        budget: packed.budget,
        usedTokens: packed.usedTokens,
        savedTokens: packed.savedTokens,
        omitted: packed.omitted.length,
        noop: packed.noop,
        noopReason: packed.noopReason,
        candidateTokens: packed.candidateTokens,
        pinnedOverflow: packed.pinnedOverflow,
        skippedStale,
        skippedBinary: packed.skippedBinary,
        ...(packed.localization ? { localization: packed.localization } : {}),
        ...(packed.planRepack ? { planRepack: packed.planRepack } : {}),
        items: packed.items,
        // Opt-in fields leave the default layout's JSON as it was.
        ...(taskLastLayout(layout)
          ? { layout, positions: packed.positions, task: values.task }
          : {}),
        ...(values.recite && sent ? { recite: RECITE_INSTRUCTION } : {}),
      },
      lines.join("\n").trimEnd(),
    );
  } finally {
    store.close();
  }
}

const handlePattern = /^sha256:[a-f0-9]{64}:(?:0|[1-9]\d*):(?:0|[1-9]\d*)$/;

export async function recover(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {});
  const [handle, ...extra] = positionals;
  if (handle === undefined || extra.length > 0) {
    throw new UsageError("agenthead recover takes exactly one handle");
  }
  if (!handlePattern.test(handle)) {
    throw new UsageError(
      `Invalid recovery handle ${JSON.stringify(handle)}; expected sha256:<hash>:<start>:<end>`,
    );
  }
  const store = openStore(ctx);
  let bytes: Buffer;
  try {
    bytes = store.recover(handle);
  } finally {
    store.close();
  }
  if (!values.json) {
    ctx.stdout.write(bytes);
    return;
  }
  const text = !bytes.includes(0) && isUtf8(bytes);
  emit(
    ctx,
    true,
    {
      handle,
      bytes: bytes.length,
      encoding: text ? "utf8" : "base64",
      content: bytes.toString(text ? "utf8" : "base64"),
    },
    "",
  );
}

export async function stats(args: string[], ctx: Context): Promise<void> {
  if (args[0] === "tools") {
    const { values, positionals } = parse(args.slice(1), {
      run: { type: "string" },
    });
    noExtraArguments(positionals, "stats tools");
    const rows = readToolCalls(ctx.cwd, values.run);
    const tools = summarizeToolCalls(rows);
    emit(
      ctx,
      values.json,
      { run_id: values.run ?? null, tools },
      Object.entries(tools)
        .map(
          ([tool, counts]) =>
            `${tool}: ${counts.calls} calls, ${counts.tokens_returned} tokens, ${counts.errors} errors`,
        )
        .join("\n"),
    );
    return;
  }
  const { values, positionals } = parse(args, {});
  noExtraArguments(positionals, "stats");
  const store = openStore(ctx);
  let counts;
  let recoveries;
  try {
    counts = store.stats();
    recoveries = store
      .recoveryStats()
      .byTask.reduce((sum, row) => sum + row.count, 0);
  } finally {
    store.close();
  }
  const byKind = Object.fromEntries(
    kinds.map((kind) => [kind, counts.byKind[kind] ?? 0]),
  );
  const { total, stale } = counts;
  const sizeBytes = directorySize(join(ctx.cwd, ".agenthead"));
  const totals = readTotals(ctx.cwd);
  emit(
    ctx,
    values.json,
    { sizeBytes, records: { total, stale, byKind }, ...totals, recoveries },
    [
      `Store size:    ${sizeBytes} bytes`,
      `Records:       ${total} (${stale} stale)`,
      ...kinds.map((kind) => `  ${kind.padEnd(12)} ${byKind[kind]}`),
      `Packs:         ${totals.packs}`,
      `Recoveries:    ${recoveries}`,
      `Tokens saved:  ${totals.tokensSaved}`,
    ].join("\n"),
  );
}
