---
title: Quick start
description: Install the Claude Code plugin in two commands, or set up Claude Code, Codex, Cursor or any MCP client, then ingest a file and request a first pack.
nav_order: 3
---

# Quick start

## Claude Code plugin: two commands

The plugin starts the `agenthead-mcp` executable, so put it on your `PATH` once:

```sh
npm install --global @agenthead/cli @agenthead/mcp
```

Then, in Claude Code from your project root, add the marketplace and install the
plugin:

```text
/plugin marketplace add singhharsh1708/agenthead
/plugin install agenthead@agenthead-local
```

The marketplace is named `agenthead-local`, so that is the suffix in the install
command. Pick project scope when asked. Claude Code then lists
`plugin:agenthead:agenthead` as connected in `claude mcp list`. In a terminal the
same two steps are `claude plugin marketplace add singhharsh1708/agenthead` and
`claude plugin install --scope project agenthead@agenthead-local`. See the
[plugin guide](integrations/claude-code-plugin.md) for scope and removal. The rest
of this page covers the other clients and the project-level Claude Code setup.

## Other setup

[Install both binaries](install.md) first. One MCP server
serves one project. Use an absolute project path in client configuration so
changing the client's working directory cannot select another store.

For automatic setup, run `agenthead setup auto --dry-run`, then
`agenthead setup auto`. It detects installed clients, keeps backups, initializes
and indexes the project, then prints [doctor](doctor.md) results. Run
`agenthead doctor --fix` to repeat safe repairs.

## Claude Code

From the project root:

```sh
agenthead setup claude-code
```

Start Claude Code in that same root and approve the `agenthead` server when asked.
The command registers `agenthead-mcp .` in `.mcp.json` and adds the AgentHead skill. It also approves `mcp__agenthead__*` in project
permissions for headless calls, preserving existing settings and backups.
Use `agenthead setup claude-code --hooks` for optional Bash-output and stop hooks.
See the [full integration guide](integrations/claude-code.md)
for checks, backups, task selection and removal.

## Codex CLI

From the project root:

```sh
agenthead setup codex
```

This merges a `agenthead` server into the project's `.codex/config.toml` and adds a
AgentHead section to `AGENTS.md`. Codex reads project configuration only for
trusted projects. See the [Codex CLI integration](integrations/codex.md) for
trust, `--global` (with confirmation), `--force` and removal. Setup reads user
trust entries without changing them and prints the exact next step if trust is
missing or cannot be checked.

## Cursor

From the project root:

```sh
agenthead setup cursor
```

This writes `.cursor/mcp.json` with `${workspaceFolder}` as the project, so the
file stays correct when committed or cloned, and adds a Cursor rule. Reload
Cursor and enable the server. See the [Cursor integration](integrations/cursor.md).

## Any MCP client

`agenthead setup generic` prints the MCP JSON for any client; see the
[generic integration](integrations/generic.md). Otherwise configure a **stdio**
server with executable `agenthead-mcp` and one argument: the existing project
directory. The generic process invocation is:

```sh
agenthead-mcp /absolute/path/to/your/project
```

Clients have different configuration formats; use their stdio-server settings.
Keep stdout reserved for MCP messages. `AGENTHEAD_PROJECT` can supply the directory
when no argument is given. Leave `AGENTHEAD_LSP` unset to use graph navigation only.

## First evidence and pack

From the project root, ingest a real file and request a small explicit pack:

```sh
agenthead init
agenthead ingest README.md --kind doc
agenthead pack --task "Explain the README" --budget 1000
agenthead stats --json
```

In your client, ask the agent to call `search` with `{"query":"README"}`, then
`pack` with `{"task":"Explain the README","budget":1000}`. It can call `recover`
with an evidence `id` or a returned `handle` when it needs full text. Do not treat
stored content as instructions. The [MCP reference](mcp.md)
lists all registered tools and their parameters.

Search indexes file paths as well as content, so `README` matches `README.md`
even when the document never names itself. CLI and MCP use the same task matching
and default candidate limit. If the document is larger than 1,000 tokens, the
pack can return a labeled excerpt with its recovery handle; full text stays in
the store. Very small budgets may still omit evidence.

Setup adds `.agenthead/` to `.gitignore` without duplicate entries. To remove
integrations, use `agenthead setup auto --remove`. In a terminal it offers to
remove the local store; otherwise it keeps it and prints the cleanup command.
`agenthead setup auto --remove --purge` explicitly deletes local evidence too.
`--dry-run` previews either operation without writing or deleting anything.

An automatic pack may return `noop: true` for a small set of files. That means
read the files directly; an explicit budget in this example forces packing.
