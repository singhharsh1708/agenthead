import { createHash } from "node:crypto";
import { skill } from "./claude-code-skill.js";
import { CommandError } from "./context.js";
import { previousGuidanceHashes } from "./setup-guidance-hashes.js";
import type { Decision } from "./setup-command.js";

// Keep guidance aligned with the Claude Code skill, without client-specific
// tool prefixes or hooks that these clients do not install.
const guidance = skill
  .slice(skill.indexOf("# AgentHead\n"))
  .replace(
    "Its tools are `mcp__agenthead__<tool>`.",
    "Use the tools from the MCP server named `agenthead`.",
  )
  .replace(
    " With the\n  AgentHead hooks installed, complete Bash output is stored for you; output that\n  Claude Code cut short is not.",
    " Store command output explicitly; this integration installs no hooks.",
  )
  .replace(
    " When the\n  AgentHead stop hook names a task, record your change and checks under that id.",
    "",
  );

const start = "<!-- agenthead:start -->";
const end = "<!-- agenthead:end -->";
export const agentsSnippet = `${start}\n${guidance}${end}\n`;
export const cursorRule = `---\ndescription: Use AgentHead for project context, code navigation, memory and verification\nalwaysApply: true\n---\n\n${guidance}`;

/** Only the marked, unedited block is ours; everything around it stays verbatim. */
export function editAgents(
  before: string | undefined,
  remove: boolean,
): Decision | undefined {
  if (before === undefined)
    return remove
      ? undefined
      : { write: agentsSnippet, created: agentsSnippet };
  const starts = [...before.matchAll(/<!-- agenthead:start -->/g)];
  const ends = [...before.matchAll(/<!-- agenthead:end -->/g)];
  if (starts.length === 0 && ends.length === 0) {
    return remove
      ? { leave: "unchanged" }
      : {
          write: before + (before.length ? "\n" : "") + agentsSnippet,
          created: agentsSnippet,
        };
  }
  const from = starts[0]?.index;
  const to = ends[0]?.index;
  if (
    starts.length !== 1 ||
    ends.length !== 1 ||
    from === undefined ||
    to === undefined ||
    from >= to ||
    (from > 0 && before[from - 1] !== "\n") ||
    (before[to + end.length] !== "\n" && to + end.length !== before.length)
  ) {
    throw new CommandError(
      "AGENTS.md has ambiguous AgentHead markers; nothing was changed",
    );
  }
  const block = before.slice(from, to + end.length + 1);
  if (
    block !== agentsSnippet &&
    !previousGuidanceHashes.agentsSnippet.includes(
      createHash("sha256").update(block).digest("hex"),
    )
  ) {
    return {
      leave: "kept",
      note: remove
        ? "its AgentHead block has local changes; delete the block manually to remove it"
        : "its AgentHead block has local changes; delete the block and run again to replace it",
    };
  }
  if (!remove) {
    return block === agentsSnippet
      ? { leave: "unchanged" }
      : {
          write:
            before.slice(0, from) +
            agentsSnippet +
            before.slice(to + end.length + 1),
          created: agentsSnippet,
          upgraded: true,
        };
  }
  // The extra separator belongs to the appended block, including when the
  // original document did not end in a newline.
  const prefix = before.slice(0, from > 0 ? from - 1 : from);
  const suffix = before.slice(to + end.length + 1);
  // Notes may have been added directly after the block. Do not join them
  // onto the last line of the user's original instructions.
  const separator =
    prefix && suffix && !prefix.endsWith("\n") && !suffix.startsWith("\n")
      ? "\n"
      : "";
  const after = prefix + separator + suffix;
  return { write: after || undefined, created: block };
}
