import { randomUUID } from "node:crypto";
import {
  RECITE_INSTRUCTION,
  taskLastLayout,
  type ContextPack,
  type Localization,
  type PackLayout,
} from "@agenthead/core";
export interface AgentContext {
  configuration: string;
  pack?: ContextPack;
  config: {
    coldCache?: boolean;
    /** Pack layout; "edges" and "descending" put the task after the pack. Default "ranked". */
    packLayout?: PackLayout;
    /** After the task, ask the agent to list the evidence items (paths as labelled) it will use. */
    recite?: boolean;
  };
}

/**
 * The AgentHead pack as the first message shows it, in pack order. Recovery is by
 * path, so no handle is shown: each would add dozens of tokens to every turn.
 */
export function renderPack(pack: ContextPack): string {
  const omitted = pack.items
    .filter((item) => item.mode === "omitted")
    .map((item) => item.id);
  const parts = [
    "AgentHead selected this context from the repository. A view is compressed, and omitted files have no text here: call recover with a path to read the original.",
  ];
  for (const item of pack.items) {
    if (item.mode === "omitted") {
      // Omissions sit together in the middle of the pack; list them once there.
      if (item.id === omitted[0])
        parts.push(`Omitted: ${JSON.stringify(omitted)}`);
      continue;
    }
    const text = item.text.endsWith("\n") ? item.text : `${item.text}\n`;
    parts.push(
      `<file path=${JSON.stringify(item.id)} mode="${item.mode}">\n${text}</file>`,
    );
  }
  return parts.join("\n\n");
}

/** Paths a pack summary lists before it says how many more there are. */
const SUMMARY_PATHS = 40;

/**
 * A short stand-in for the pack, for calls that already have its text or can
 * fetch what they need: the files the pack covered and how each was shown, with
 * the way to read one. No file text, so its size follows the number of files.
 */
export function renderPackSummary(pack: ContextPack): string {
  const shown = pack.items.filter((item) => item.mode !== "omitted");
  const omitted = pack.items.filter((item) => item.mode === "omitted");
  const line = (label: string, items: typeof pack.items) =>
    items.length === 0
      ? undefined
      : `${label}: ${JSON.stringify(items.slice(0, SUMMARY_PATHS).map((item) => item.id))}${items.length > SUMMARY_PATHS ? ` and ${items.length - SUMMARY_PATHS} more` : ""}`;
  return [
    "AgentHead selected context from the repository for this task. Its full text went to earlier calls and is not repeated here. A view is compressed and an omitted file had no text: call recover with the path (as id) to read the original, or read the file in the worktree.",
    line("Full files and views", shown),
    line("Omitted", omitted),
  ]
    .filter(Boolean)
    .join("\n");
}

/** The pack an attempt sends: none for baseline, nor for an AgentHead noop. */
export function sentPack({
  configuration,
  pack,
}: AgentContext): ContextPack | undefined {
  return configuration === "agenthead" && pack && !pack.noop ? pack : undefined;
}

/** The same task content and cold-cache convention for native and API agents. */
export function renderTaskPrompt(
  prompt: string,
  context: AgentContext,
  options: { packText?: "full" | "summary"; nonce?: string } = {},
): string {
  const pack = sentPack(context);
  const summary = options.packText === "summary";
  const recite =
    pack && !summary && context.config.recite
      ? `\n\n${RECITE_INSTRUCTION}`
      : "";
  const rendered = pack
    ? summary
      ? renderPackSummary(pack)
      : renderPack(pack)
    : "";
  // Edges puts the task last, where models attend to it best. The pack knows
  // the layout it was built with, so that wins over the config.
  const layout = pack?.layout ?? context.config.packLayout;
  const content = !pack
    ? prompt
    : layout !== undefined && taskLastLayout(layout)
      ? `${rendered}\n\n${prompt}${recite}`
      : `${prompt}\n\n${rendered}${recite}`;
  return context.config.coldCache !== false
    ? `Attempt nonce: ${options.nonce ?? randomUUID()}\n\n${content}`
    : content;
}

/**
 * Graph localization as a hint for a planner: the most likely files, functions
 * and lines with the reason for each. Empty when nothing was localized.
 */
export function renderLocalization(localization: Localization): string {
  if (localization.files.length === 0) return "";
  return [
    "Likely locations from AgentHead's code graph. This is a ranked hint from imports, dependents and name matches, not proof: confirm in the code, and look elsewhere if it is wrong.",
    "Files:",
    ...localization.files.map(
      (file) => `- ${file.file} (${file.reasons.join("; ")})`,
    ),
    ...(localization.symbols.length
      ? [
          "Symbols:",
          ...localization.symbols.map(
            (symbol) =>
              `- ${symbol.file}:${symbol.line}-${symbol.endLine} ${symbol.qualifiedName} (${symbol.reasons.join("; ")})`,
          ),
        ]
      : []),
    ...(localization.lines.length
      ? [
          "Lines:",
          ...localization.lines.map(
            (line) =>
              `- ${line.file}:${line.startLine}-${line.endLine} in ${line.symbol} (${line.reasons.join("; ")})`,
          ),
        ]
      : []),
  ].join("\n");
}
