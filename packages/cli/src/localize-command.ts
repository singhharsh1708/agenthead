import { localizeProject } from "@agenthead/graph";
import {
  CommandError,
  UsageError,
  emit,
  parse,
  type Context,
} from "./context.js";
import { localizeLimits } from "./commands.js";

const fallbackText = {
  no_graph: "there is no readable code graph",
  stale: "the code graph no longer matches the files on disk",
  no_match: "nothing in the code graph matches the task",
} as const;

/** Ranked file, symbol and line candidates from the existing code graph. */
export async function localize(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {
    task: { type: "string" },
    "loc-files": { type: "string" },
    "loc-symbols": { type: "string" },
  });
  if (positionals.length > 0)
    throw new UsageError(
      `agenthead localize takes no arguments, got ${JSON.stringify(positionals[0])}`,
    );
  if (!values.task?.trim()) throw new UsageError('--task "<text>" is required');
  const limits = localizeLimits(values);
  const result = localizeProject(ctx.cwd, values.task, limits);
  if (result.status === "fallback")
    throw new CommandError(
      `No localization: ${fallbackText[result.reason]}. Run \`agenthead graph index\` and retry; \`agenthead pack\` works without it.`,
    );
  const { files, symbols, lines } = result.localization;
  emit(
    ctx,
    values.json,
    result.localization,
    [
      "Files:",
      ...files.map(
        (file) => `  ${file.file}  ${file.score}  ${file.reasons.join("; ")}`,
      ),
      "Symbols:",
      ...symbols.map(
        (symbol) =>
          `  ${symbol.file}:${symbol.line}-${symbol.endLine}  ${symbol.qualifiedName} (${symbol.kind})  ${symbol.score}  ${symbol.reasons.join("; ")}`,
      ),
      ...(lines.length
        ? [
            "Lines:",
            ...lines.map(
              (line) =>
                `  ${line.file}:${line.startLine}-${line.endLine}  ${line.symbol}  ${line.reasons.join("; ")}`,
            ),
          ]
        : []),
    ].join("\n"),
  );
}
