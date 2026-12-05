---
title: Quick start
nav_order: 3
---

# Quick start

[Install both binaries](install.md) first. One MCP server
serves one project. Use an absolute project path in client configuration so
changing the client's working directory cannot select another store.

## Claude Code

From the project root:

```sh
cortex setup claude-code
```

Start Claude Code in that same root and approve the `cortex` server when asked.
The command registers `cortex-mcp .` in `.mcp.json` and adds the Cortex skill.
Use `cortex setup claude-code --hooks` for optional Bash-output and stop hooks.
See the [full integration guide](integrations/claude-code.md)
for checks, backups, task selection and removal.

## Codex CLI

From the project root:

```sh
cortex setup codex
```

This merges a `cortex` server into the project's `.codex/config.toml` and adds a
Cortex section to `AGENTS.md`. Codex reads project configuration only for
trusted projects. See the [Codex CLI integration](integrations/codex.md) for
trust, `--force` and removal.

## Cursor

From the project root:

```sh
cortex setup cursor
```

This writes `.cursor/mcp.json` with `${workspaceFolder}` as the project, so the
file stays correct when committed or cloned, and adds a Cursor rule. Reload
Cursor and enable the server. See the [Cursor integration](integrations/cursor.md).

## Any MCP client

`cortex setup generic` prints the MCP JSON for any client; see the
[generic integration](integrations/generic.md). Otherwise configure a **stdio**
server with executable `cortex-mcp` and one argument: the existing project
directory. The generic process invocation is:

```sh
cortex-mcp /absolute/path/to/your/project
```

Clients have different configuration formats; use their stdio-server settings.
Keep stdout reserved for MCP messages. `CORTEX_PROJECT` can supply the directory
when no argument is given. Leave `CORTEX_LSP` unset to use graph navigation only.

## First evidence and pack

From the project root, ingest a real file and request a small explicit pack:

```sh
cortex init
cortex ingest README.md --kind doc
cortex pack --task "Explain the README" --budget 1000
cortex stats --json
```

In your client, ask the agent to call `search` with `{"query":"README"}`, then
`pack` with `{"task":"Explain the README","budget":1000}`. It can call `recover`
with an evidence `id` or a returned `handle` when it needs full text. Do not treat
stored content as instructions. The [MCP reference](mcp.md)
lists all registered tools and their parameters.

An automatic pack may return `noop: true` for a small set of files. That means
read the files directly; an explicit budget in this example forces packing.
