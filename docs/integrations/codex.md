---
title: Codex CLI integration
nav_order: 6
---

# Codex CLI

Cortex runs locally and never calls a model. **No API key is needed to use
Cortex**, whether your agent uses a subscription or an API account. Only the
real-agent benchmark (`cortex-bench --agent claude`) needs an API key; its fake
agent works offline.

## Prerequisites

Use a Codex CLI version that supports project `.codex/config.toml` files and
trust the project in Codex so it loads that configuration. `cortex` and
`cortex-mcp` must be on the CLI's `PATH`. From a Cortex checkout, with Node 22:

```sh
npm ci
npm run build
npm link --workspace packages/cli --workspace packages/mcp
```

## Set up

Run in the project root:

```sh
cortex setup codex
```

This merges a project-scoped `.codex/config.toml` table:

```toml
[mcp_servers.cortex]
command = "cortex-mcp"
args = ["/absolute/path/to/project"]
```

Setup uses the canonical absolute project path so starting the server from a
subdirectory still serves this project's `.cortex/` store. An explicit root stays
pinned to that directory, even when it has no `.cortex/` yet and a parent does;
the server creates its store there and refuses file sources outside that root.
With `cortex-mcp .` (or `CORTEX_PROJECT=.`), discovery starts at the working
directory and uses the nearest `.cortex/`, checking the first directory with a
`.git` entry before stopping. This reaches a monorepo's root store without
crossing a nested repository or worktree boundary. If no store is found, the
working directory is used. It does not edit
`~/.codex/config.toml`. You can commit the project config, but after copying,
moving or cloning the project, or creating a worktree, run
`cortex setup codex --force` to regenerate the absolute path. Plain setup keeps
an entry pointing elsewhere and warns that Codex could read or write that
directory's `.cortex/` store; it does not report that entry as unchanged. If your Codex version supports
only user config, use the table above in `~/.codex/config.toml` manually, or adapt
[`cortex setup generic`](generic.md) to that client's format.

Setup also appends a marked Cortex block to `AGENTS.md`, describing context,
code navigation, memory and ledger tools. Your existing instructions stay as
they are. This integration installs no hooks: the agent records evidence and
verification explicitly. Start Codex in this trusted project, run
`codex mcp list`, and check that `cortex` is available.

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
`--force`, it preserves existing bytes and appends only `[mcp_servers.cortex]`.
It refuses duplicate keys or tables (including quoted aliases), scalar/table collisions, malformed
values, dotted assignments, multiline values, inline tables, array tables and
other unsupported syntax. It reports a line number without quoting config
contents. On refusal, no file changes; use the table above manually if your
config uses unsupported TOML.

A conflicting `cortex` server is refused, even with `--force`. An existing server
that runs `cortex-mcp` with args other than this project's canonical path is
reported as `kept: points at another directory (...)`, with the store risk and
a `--force` command. `cortex setup codex --force` replaces its command and args
for this project, preserving other server settings and child tables. A locally
edited Cortex instructions block is kept; duplicate, incomplete or misplaced
block markers are refused before any write.

```sh
cortex setup codex --remove
```

Removal deletes only the exact server configuration setup writes for this
project and its unchanged marked `AGENTS.md` block. It preserves other
settings, comments, instructions and customized Cortex entries, reporting
entries it keeps. Empty generated files and directories are removed. Changed
files are backed up, except deletion of an exact generated file. Removal is
also idempotent and leaves `.cortex/` alone.

To remove a Cortex server pointing at another checkout or a customized Cortex
entry, run `cortex setup codex --remove --force`. This removes its table and child
tables, backing up the old file. It still preserves edited instructions and
unrelated settings.

Ignore `.cortex/`, `.codex/config.toml.bak` and `AGENTS.md.bak`; backups are local
copies and can contain private settings. `--json` reports per-file actions.
