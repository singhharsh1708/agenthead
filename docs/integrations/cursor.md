---
title: Cursor integration
nav_order: 7
---

# Cursor

AgentHead runs locally and never calls a model. **No API key is needed to use
AgentHead**, including with a Cursor subscription. Only the real-agent benchmark
(`agenthead-bench --agent claude`) needs one; the fake benchmark agent is offline.

## Prerequisites

`agenthead` and `agenthead-mcp` must be on Cursor's `PATH`. With Node 22, from a
AgentHead checkout:

```sh
npm ci
npm run build
npm link --workspace packages/cli --workspace packages/mcp
```

## Set up

In your project root:

```sh
agenthead setup cursor
```

Setup merges `.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "agenthead": {
      "command": "agenthead-mcp",
      "args": ["${workspaceFolder}"]
    }
  }
}
```

Cursor interpolates `${workspaceFolder}` as the project folder containing
`.cursor/mcp.json`, keeping the server on that project's `.agenthead/` store
regardless of Cursor's working directory. The generated entry stays valid when
you copy, move or clone the project, or create a worktree. Other servers and
top-level settings are preserved.

`.cursor/rules/agenthead.mdc` is an always-applied rule describing context packs,
search and recovery, code navigation, project memory and the verification
ledger. Existing rules stay in place. There are no hooks: the agent records
command output and checks explicitly. Open the project in Cursor and check or
enable `agenthead` in its MCP settings; the server's tools should be available.

## Safe merging and removal

Repeated setup is a no-op. Changes to existing files are backed up to
`<file>.bak` with the same permissions, keeping the first backup across upgrades
and removal, then written atomically. Setup checks
all paths and backups with `WorkspaceBoundary` before writing any file. It
refuses symbolic links, non-file targets, invalid JSON (including comments),
wrong-shaped configuration and a conflicting server named `agenthead`.
A customized server that runs `agenthead-mcp` is left alone. A rule with local
changes is kept and reported, on setup and removal.

```sh
agenthead setup cursor --remove
```

Removal takes out only the exact server entry setup writes and its unchanged
rule. Other settings and rules stay. Empty generated files and directories go,
with backups except when deleting an exact generated file. Repeated removal
changes nothing. `.agenthead/` is untouched. `--json` reports per-file actions.

You can commit the config and rule without regenerating them per checkout.
Ignore `.agenthead/`, `.cursor/mcp.json.bak` and `.cursor/rules/*.bak`.
