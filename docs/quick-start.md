---
title: Quick start
description: Set up every detected client with one command, install the Claude Code plugin, or set up Claude Code, Codex, Cursor or any MCP client, then ingest a file and request a first pack.
nav_order: 3
---

# Quick start

## One command

Requires Node 22, 24 or 26. In your project root:

```sh
npx -p @agenthead/cli -p @agenthead/mcp agenthead start
```

This supplies both the CLI and MCP server in npm's cache. It detects installed
Claude Code, Codex and Cursor clients, previews every configuration file,
instruction file, backup, database and possible SQLite sidecar, and asks
`Apply these changes? (y/N)`. Only approval (or an explicit `--yes`) allows
writes. It runs automatic setup, initializes and indexes the project, then
prints [doctor](doctor.md) results and next steps. Non-TTY runs require `--yes`;
`--dry-run` previews without prompting or writing.

`npx @agenthead/cli start` resolves the CLI bin too, but does not install MCP;
use it only when `agenthead-mcp` is already on PATH. The two-package form above
supplies MCP and start saves its absolute executable path in new client configs,
so they work after npx exits. Rerun start if npm's cache is removed. For lasting
`agenthead` and `agenthead-mcp` commands on PATH, [install both binaries](install.md)
globally with npm or Homebrew and run `agenthead start`. The per-client commands
below assume those permanent binaries are installed.

One MCP server serves one project. Run setup from that project root. Run
`agenthead doctor --fix` to repeat safe repairs, or use
`agenthead setup auto --dry-run` and `agenthead setup auto` for manual setup.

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
[plugin guide](integrations/claude-code-plugin.md) for scope and removal.

## Undo

From the project root, remove owned client entries before deleting the local
store or uninstalling binaries. Unrelated client settings survive; original
`.bak` files remain available for manual restoration. Deleting `.agenthead`
removes this project's evidence, memory and code index.

```sh
npx -p @agenthead/cli -p @agenthead/mcp agenthead setup auto --remove
rm -rf .agenthead
# If installed globally with npm:
npm uninstall --global @agenthead/cli @agenthead/mcp
# If installed with Homebrew instead:
brew uninstall agenthead
```

For a permanent installation, `agenthead setup auto --remove` is equivalent.
Repeat the project cleanup in each checkout you configured. npm's cached npx
packages do not constitute a global installation.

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
