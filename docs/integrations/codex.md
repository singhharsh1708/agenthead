---
title: Codex CLI integration
nav_order: 6
---

# Codex CLI

AgentHead runs locally and never calls a model. **No API key is needed to use
AgentHead**, whether your agent uses a subscription or an API account. Only the
real-agent benchmark (`agenthead-bench --agent claude`) needs an API key; its fake
agent works offline.

## Prerequisites

Use a Codex CLI version that supports project `.codex/config.toml` files and
trust the project in Codex so it loads that configuration. `agenthead` and
`agenthead-mcp` must be on the CLI's `PATH`. Follow the
[installation guide](../install.md) to install the release tarballs
globally with Node 22 or newer.

## Set up

Run in the project root:

```sh
agenthead setup codex
```

This merges a project-scoped `.codex/config.toml` table:

```toml
[mcp_servers.agenthead]
command = "agenthead-mcp"
args = ["/absolute/path/to/project"]
```

Setup uses the canonical absolute project path so starting the server from a
subdirectory still serves this project's `.agenthead/` store. An explicit root stays
pinned to that directory, even when it has no `.agenthead/` yet and a parent does;
the server creates its store there and refuses file sources outside that root.
With `agenthead-mcp .` (or `AGENTHEAD_PROJECT=.`), discovery starts at the working
directory and uses the nearest `.agenthead/`, checking the first directory with a
`.git` entry before stopping. This reaches a monorepo's root store without
crossing a nested repository or worktree boundary. If no store is found, the
working directory is used. By default it only reads
`~/.codex/config.toml` (or `$CODEX_HOME/config.toml`) to inspect trust. You can commit the project config, but after copying,
moving or cloning the project, or creating a worktree, run
`agenthead setup codex --force` to regenerate the absolute path. Plain setup keeps
an entry pointing elsewhere and warns that Codex could read or write that
directory's `.agenthead/` store; it does not report that entry as unchanged. If your Codex version supports
only user config, use the table above in `~/.codex/config.toml` manually, or adapt
[`agenthead setup generic`](generic.md) to that client's format.

Setup also appends a marked AgentHead block to `AGENTS.md`, describing context,
code navigation, memory and ledger tools. Your existing instructions stay as
they are. This integration installs no hooks: the agent records evidence and
verification explicitly. Start Codex in this trusted project, run
`codex mcp list`, and check that `agenthead` is available.

## Project trust and headless runs

Codex ignores project `.codex/config.toml` in untrusted projects, including for
`codex exec`. Setup checks the canonical project path against user-config
`[projects."/absolute/path/to/project"]` entries and prints a one-line instruction
when `trust_level = "trusted"` is absent or the config cannot be parsed. Open
`codex` in that exact project directory and approve project trust, or add:

```toml
[projects."/absolute/path/to/project"]
trust_level = "trusted"
```

This follows [Codex's configuration rules](https://learn.chatgpt.com/docs/config-file/config-advanced).
Setup never changes trust entries. `doctor` warns when a project server would be
ignored or trust cannot be established; a successful MCP probe alone does not
prove Codex will load project config.

Alternatively, write the server to user config explicitly:

```sh
agenthead setup codex --global           # asks for confirmation in a terminal
agenthead setup codex --global --yes     # explicit consent for CI/non-TTY use
agenthead setup codex --global --dry-run # preview without consent or writes
agenthead setup codex --global --remove # also requires confirmation
```

The user-level server stays pinned to this project's absolute path and is visible
in other Codex sessions. It uses the same conservative merge, first backup and
conflict rules. Plain `--global` fails without a TTY; `--yes` supplies explicit
consent. Global configuration is never modified by ordinary setup or auto setup.
Setup also adds `.agenthead/` to project `.gitignore`, idempotently.

## Safe merging and removal

A second setup for the same canonical project path writes nothing, including
backups. Before modifying an existing file, setup saves its exact bytes and
permissions to `<file>.bak`, keeping the first backup across upgrades and removal,
then writes through a temporary file and atomic rename.
All paths and backups are checked with `WorkspaceBoundary` before any write;
symbolic links and non-file targets are refused.

The TOML merge has no parser dependency. It accepts comments, ordinary table
headers (including quoted names), single-line basic and literal strings,
booleans, decimal numbers and single-line arrays of those values. Without
`--force`, it preserves existing bytes and appends only `[mcp_servers.agenthead]`.
It refuses duplicate keys or tables (including quoted aliases), scalar/table collisions, malformed
values, dotted assignments, multiline values, inline tables, array tables and
other unsupported syntax. It reports a line number without quoting config
contents. On refusal, no file changes; use the table above manually if your
config uses unsupported TOML.

A conflicting `agenthead` server is refused, even with `--force`. An existing server
that runs `agenthead-mcp` with args other than this project's canonical path is
reported as `kept: points at another directory (...)`, with the store risk and
a `--force` command. `agenthead setup codex --force` replaces its command and args
for this project, preserving other server settings and child tables. A locally
edited AgentHead instructions block is kept; duplicate, incomplete or misplaced
block markers are refused before any write.

```sh
agenthead setup codex --remove
```

Removal deletes only the exact server configuration setup writes for this
project and its unchanged marked `AGENTS.md` block. It preserves other
settings, comments, instructions and customized AgentHead entries, reporting
entries it keeps. Empty generated files and directories are removed. Changed
files are backed up, except deletion of an exact generated file. Removal is
also idempotent and leaves `.agenthead/` alone.

To remove an AgentHead server pointing at another checkout or a customized AgentHead
entry, run `agenthead setup codex --remove --force`. This removes its table and child
tables, backing up the old file. It still preserves edited instructions and
unrelated settings.

Ignore `.agenthead/`, `.codex/config.toml.bak` and `AGENTS.md.bak`; backups are local
copies and can contain private settings. `--json` reports per-file actions.
