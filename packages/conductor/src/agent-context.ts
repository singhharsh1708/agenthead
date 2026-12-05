import { randomUUID } from "node:crypto";
import type { ContextPack } from "@agenthead/core";
export interface AgentContext {
  configuration: string;
  pack?: ContextPack;
  config: { coldCache?: boolean };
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
  const content = pack ? `${prompt}\n\n${renderPack(pack)}` : prompt;
  return context.config.coldCache !== false
    ? `Attempt nonce: ${randomUUID()}\n\n${content}`
    : content;
}
