import { randomUUID } from "node:crypto";
import {
  RECITE_INSTRUCTION,
  taskLastLayout,
  type ContextPack,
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
): string {
  const pack = sentPack(context);
  const recite =
    pack && context.config.recite ? `\n\n${RECITE_INSTRUCTION}` : "";
  // Edges puts the task last, where models attend to it best. The pack knows
  // the layout it was built with, so that wins over the config.
  const layout = pack?.layout ?? context.config.packLayout;
  const content = !pack
    ? prompt
    : layout !== undefined && taskLastLayout(layout)
      ? `${renderPack(pack)}\n\n${prompt}${recite}`
      : `${prompt}\n\n${renderPack(pack)}${recite}`;
  return context.config.coldCache !== false
    ? `Attempt nonce: ${randomUUID()}\n\n${content}`
    : content;
}
