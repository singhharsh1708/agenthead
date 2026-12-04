import { readFileSync, statSync } from "node:fs";
import { isUtf8 } from "node:buffer";
import { join, relative, resolve } from "node:path";
import Database from "better-sqlite3";
import {
  EvidenceStore,
  type EvidenceKind,
  type EvidenceSource,
} from "@atelyohq/cortex-core";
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
import { packEvidence } from "./pack-adapter.js";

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
      `cortex ${command} takes no arguments, got ${JSON.stringify(positionals[0])}`,
    );
  }
}

export async function init(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {});
  noExtraArguments(positionals, "init");
  const created = !statSafe(join(ctx.cwd, databaseFile));
  new EvidenceStore(ctx.cwd).close();
  const path = join(ctx.cwd, ".cortex");
  emit(
    ctx,
    values.json,
    { path, created },
    created
      ? `Initialized cortex store in ${path}`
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

async function readStdin(ctx: Context): Promise<Buffer> {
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
    throw new UsageError("cortex ingest takes one file, or '-' for stdin");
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
          "Nothing to ingest: pass a file, or pipe output in (command | cortex ingest -)",
        );
      }
      input = await readStdin(ctx);
      if (input.length === 0) throw new CommandError("No input on stdin");
      source = { type: "command", command: "stdin", exit_code: 0 };
      defaultKind = "tool_output";
      name = "stdin";
    } else {
      const absolute = resolve(ctx.cwd, target);
      const stats = statOrUndefined(absolute);
      if (!stats) throw new CommandError(`File not found: ${target}`);
      if (stats.isDirectory()) {
        throw new CommandError(`${target} is a directory; ingest takes a file`);
      }
      input = readFileSync(absolute);
      source = {
        type: "file",
        path: relative(ctx.cwd, absolute),
        start_line: 1,
        end_line: lineCount(input.toString("utf8")),
      };
      defaultKind = "source";
      name = target;
    }
    const meta = {
      source,
      provenance: "observed",
      produced_by: "cortex-cli",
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
        `Recover with: cortex recover ${original.handle}` +
        (redacted ? "\nSecrets were redacted before storing." : ""),
    );
  } finally {
    store.close();
  }
}

function statOrUndefined(path: string) {
  try {
    return statSync(path);
  } catch {
    return undefined;
  }
}

function decodeText(bytes: Buffer, name: string): string {
  if (bytes.includes(0) || !isUtf8(bytes)) {
    throw new CommandError(
      `${name} is not UTF-8 text; use --kind tool_output to archive it as raw bytes`,
    );
  }
  return bytes.toString("utf8");
}

const stopWords = new Set(
  "the and for with that this from into are was not but you how why what".split(
    " ",
  ),
);

/** Match any distinctive word of the task; relevance order puts best matches first. */
function taskQuery(task: string): string {
  const words = new Set(
    (task.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter(
      (word) => word.length > 1 && !stopWords.has(word),
    ),
  );
  return [...words]
    .slice(0, 24)
    .map((word) => `"${word}"`)
    .join(" OR ");
}

export async function pack(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {
    task: { type: "string" },
    budget: { type: "string" },
  });
  noExtraArguments(positionals, "pack");
  if (!values.task?.trim()) throw new UsageError('--task "<text>" is required');
  if (values.budget === undefined) {
    throw new UsageError("--budget <tokens> is required");
  }
  if (!/^[1-9]\d*$/.test(values.budget)) {
    throw new UsageError("--budget must be a positive whole number of tokens");
  }
  const budget = Number(values.budget);
  const store = openStore(ctx);
  try {
    const query = taskQuery(values.task);
    let records = query ? store.searchRaw(query) : [];
    // Re-hash the files behind the matches so changed ones are skipped as stale.
    let changed = 0;
    for (const path of new Set(
      records.flatMap((r) => (r.source.type === "file" ? [r.source.path] : [])),
    )) {
      try {
        changed += store.markStale(path);
      } catch {
        // A path the store cannot resolve cannot be checked; leave its records.
      }
    }
    if (changed > 0) records = store.searchRaw(query);
    const fresh = records.filter((record) => !record.stale);
    const skippedStale = records.length - fresh.length;
    const packed = packEvidence(store, fresh, values.task, budget);
    recordEvent(ctx.cwd, {
      type: "pack",
      usedTokens: packed.usedTokens,
      savedTokens: packed.savedTokens,
      omitted: packed.omitted,
    });
    const lines: string[] = [];
    packed.items.forEach((item, index) => {
      if (item.mode === "omitted") return;
      const how =
        item.mode === "view"
          ? `compressed view; full text: cortex recover ${item.handle}`
          : "full";
      lines.push(
        `## ${item.id} [${packed.kinds[index]}, ${how}]`,
        item.text ?? "",
        "",
      );
    });
    const omitted = packed.items.filter((item) => item.mode === "omitted");
    if (omitted.length > 0) {
      lines.push(
        `Omitted over budget: ${omitted.map((item) => item.id).join(", ")}`,
      );
    }
    if (packed.items.length === 0) lines.push("No evidence matched the task.");
    lines.push(
      `Used ${packed.usedTokens} of ${budget} tokens; task class ${packed.taskClass}.`,
    );
    emit(
      ctx,
      values.json,
      {
        taskClass: packed.taskClass,
        budget,
        usedTokens: packed.usedTokens,
        savedTokens: packed.savedTokens,
        omitted: packed.omitted,
        noop: packed.noop,
        skippedStale,
        skippedBinary: packed.skippedBinary,
        items: packed.items.map((item, index) => ({
          ...item,
          kind: packed.kinds[index],
        })),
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
    throw new UsageError("cortex recover takes exactly one handle");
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
  recordEvent(ctx.cwd, { type: "recover" });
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
  const { values, positionals } = parse(args, {});
  noExtraArguments(positionals, "stats");
  openStore(ctx).close(); // Reports a missing store and applies any pending migration.
  const db = new Database(join(ctx.cwd, databaseFile), { readonly: true });
  const byKind = Object.fromEntries(kinds.map((kind) => [kind, 0]));
  let total = 0;
  let stale = 0;
  try {
    const rows = db
      .prepare<[], { kind: string; stale: number; n: number }>(
        "SELECT kind, stale, COUNT(*) AS n FROM evidence GROUP BY kind, stale",
      )
      .all();
    for (const row of rows) {
      byKind[row.kind] = (byKind[row.kind] ?? 0) + row.n;
      total += row.n;
      if (row.stale) stale += row.n;
    }
  } finally {
    db.close();
  }
  const sizeBytes = directorySize(join(ctx.cwd, ".cortex"));
  const totals = readTotals(ctx.cwd);
  emit(
    ctx,
    values.json,
    { sizeBytes, records: { total, stale, byKind }, ...totals },
    [
      `Store size:    ${sizeBytes} bytes`,
      `Records:       ${total} (${stale} stale)`,
      ...kinds.map((kind) => `  ${kind.padEnd(12)} ${byKind[kind]}`),
      `Packs:         ${totals.packs}`,
      `Recoveries:    ${totals.recoveries}`,
      `Tokens saved:  ${totals.tokensSaved}`,
    ].join("\n"),
  );
}
