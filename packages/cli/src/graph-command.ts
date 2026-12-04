import process from "node:process";
import { GraphStore, type IndexReport } from "@atelyohq/cortex-graph";
import {
  LspBridge,
  type LspBridgeOptions,
  type LspFailure,
  type LspPosition,
  type LspResult,
} from "@atelyohq/cortex-graph/lsp";
import {
  CommandError,
  UsageError,
  emit,
  parse,
  type Context,
} from "./context.js";

const reasons: Record<LspFailure, string> = {
  unavailable: "no language server was available",
  timeout: "the language server did not answer in time",
  crashed: "the language server stopped",
  error: "the language server returned an error",
};

/** CORTEX_LSP=off keeps the bridge from starting any language server. */
export function lspOptions(): LspBridgeOptions {
  const setting = process.env.CORTEX_LSP ?? "";
  if (setting === "off") return { typescript: false, python: false };
  if (setting === "" || setting === "on") return {};
  throw new CommandError(
    `CORTEX_LSP must be on or off, got ${JSON.stringify(setting)}`,
  );
}

function describeIndex(report: IndexReport): string {
  const lines = [
    `Indexed ${report.totalFiles} file${report.totalFiles === 1 ? "" : "s"}: ` +
      `${report.parsedFiles} parsed, ${report.reusedFiles} reused, ${report.removedFiles} removed.`,
  ];
  if (report.filesWithErrors.length > 0)
    lines.push(`Files with errors: ${report.filesWithErrors.join(", ")}`);
  return lines.join("\n");
}

async function index(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {});
  if (positionals.length > 0)
    throw new UsageError("cortex graph index takes no arguments");
  const graph = new GraphStore(ctx.cwd);
  try {
    const report = await graph.index();
    emit(ctx, values.json, report, describeIndex(report));
  } finally {
    graph.close();
  }
}

export async function graph(args: string[], ctx: Context): Promise<void> {
  const [name, ...rest] = args;
  if (name === undefined || name.startsWith("-"))
    throw new UsageError("Missing graph subcommand: index");
  if (name !== "index")
    throw new UsageError(
      `Unknown graph subcommand ${JSON.stringify(name)}; expected index`,
    );
  await index(rest, ctx);
}

/** `<file>:<line>:<column>`, split at the last two colons. */
function position(positionals: string[], command: string): LspPosition {
  const [value, ...extra] = positionals;
  const match =
    value !== undefined && extra.length === 0
      ? /^(.+):([1-9]\d*):([1-9]\d*)$/.exec(value)
      : null;
  const [line, column] = [Number(match?.[2]), Number(match?.[3])];
  if (!match || !(line < 2 ** 31) || !(column < 2 ** 31))
    throw new UsageError(
      `cortex ${command} takes one position: <file>:<line>:<column>, one-based`,
    );
  return { file: match[1]!, line, column };
}

function describeResult(
  kind: "definitions" | "references",
  result: LspResult,
): string {
  const lines = result.locations.map(
    ({ file, line, column }) => `${file}:${line}:${column}`,
  );
  if (lines.length === 0) lines.push(`No ${kind} found.`);
  lines.push(
    result.source === "lsp"
      ? "Source: language server"
      : `Source: graph name matches (${reasons[result.reason]})`,
  );
  return lines.join("\n");
}

/** Index the graph, so it is current, then ask the bridge. */
async function navigate(
  kind: "definitions" | "references",
  args: string[],
  ctx: Context,
): Promise<void> {
  const { values, positionals } = parse(args, {});
  const at = position(positionals, kind);
  const options = lspOptions();
  const graph = new GraphStore(ctx.cwd);
  try {
    await graph.index();
    const lsp = new LspBridge(graph, options);
    try {
      const result = await lsp[kind](at);
      emit(ctx, values.json, result, describeResult(kind, result));
    } finally {
      await lsp.close();
    }
  } finally {
    graph.close();
  }
}

export function definitions(args: string[], ctx: Context): Promise<void> {
  return navigate("definitions", args, ctx);
}

export function references(args: string[], ctx: Context): Promise<void> {
  return navigate("references", args, ctx);
}
