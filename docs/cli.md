---
title: CLI reference
nav_order: 9
---

# CLI reference

`cortex --help` is the command inventory, defined in
[`packages/cli/src/cli.ts`](https://github.com/singhharsh1708/cortex/blob/main/packages/cli/src/cli.ts).
Run commands in the project root. Every command accepts `--json`. Errors go to
stderr and exit 2 for usage errors or 1 otherwise. `--help` or `-h` prints the
shared help, including after a command name.

## Evidence

| Command                                           | Behavior                                                     |
| ------------------------------------------------- | ------------------------------------------------------------ |
| `cortex init`                                     | Create `.cortex/`; safe to repeat.                           |
| `cortex ingest <file>`                            | Store a file as `source` evidence.                           |
| `cortex ingest -`                                 | Store piped bytes as `tool_output`.                          |
| `cortex pack --task "<text>" [--budget <tokens>]` | Select evidence for the task.                                |
| `cortex recover <handle>`                         | Write the archived bytes to stdout.                          |
| `cortex stats`                                    | Store size, counts by kind, recoveries and CLI pack savings. |

`ingest --kind <kind>` overrides the default. Kinds are `source`, `tool_output`,
`test_result`, `doc`, `decision`, `error` and `inference`. Binary input needs
`--kind tool_output`; it is archived but cannot be searched or packed. Save the
returned recovery handle. In JSON recovery, binary data is base64 with an
`encoding` field.

`pack --budget` is a positive whole number. Without it, Cortex chooses 1,000 to
4,000 tokens and may send no pack. The budget counts evidence text, excluding
headers, task text and omission notes; pinned evidence can overflow it. CLI packs
recheck matching file hashes and skip stale records. See
[packing](packing.md).

## Agent routing

```sh
cortex route "Implement CSV export" [--size tiny|small|medium|large] [--risk low|medium|high]
cortex route "Review authentication security" --json
```

Explains agent, model and effort choices for planning, implementation and
independent verification, with ordered fallbacks. Uses `.cortex/routing.json`
project overrides and caller-configured availability. Requires no initialized
store and never runs an agent or calls a model. See [agent routing](routing.md)
for defaults, configuration and fallback safety.

## Conductor

```sh
cortex run "<task>" --budget-tokens 100000 --max-rounds 2
cortex run "<task>" --agents /path/to/local-agents.mjs
```

Plans, implements and requests an independent SHIP/BLOCK review. BLOCK permits
up to two fix rounds with a fresh review after each change. Token budgets stop
further dispatch. Changes and reported checks go in the verification ledger.
Uses installed native adapters and `.cortex/routing.json` overrides. A trusted
local module can override adapters via `--agents` or `CORTEX_AGENTS_MODULE`.
See [Conductor run](conductor-run.md) for the integration contract, budget
accounting and exit statuses.

## Verification ledger

```text
cortex ledger add fact --task <id> --text <text>
cortex ledger add inference --task <id> --text <text>
cortex ledger add change --task <id> --diff-file <path|->
cortex ledger add change --task <id> --diff-hash <hash> --handle <handle>
cortex ledger add check --task <id> --command <command> --exit-code <n> --output-file <path|->
cortex ledger add check --task <id> --command <command> --exit-code <n> --output-hash <hash>
cortex ledger add claim --task <id> --text <text> [--check <id>]
cortex ledger show --task <id>
cortex ledger status --task <id> [--require]
```

`--check` is repeatable for claims. Hash-based checks may also take `--handle`.
`ledger add` accepts `--provenance observed|inferred|executed|reported`; defaults depend
on kind, with `executed` for checks. Only an executed check can verify a task.
`ledger status` exits 0 for an unverified task unless `--require` is given.
The [ledger guide](ledger.md) explains verification.

## Decisions, tasks and evidence links

```text
cortex decision add "<title>" [--body <text>] [--status <status>] [--supersedes <id>] [--link <evidence-id>]
cortex decision list [--status <status>]
cortex decision show <id>
cortex task add "<title>" [--notes <text>] [--status <status>] [--link <evidence-id>]
cortex task list [--status <status>]
cortex task update <id> [--title <text>] [--status <status>] [--notes <text>] [--link <evidence-id>]
cortex links citing <evidence-id>
cortex links stale
```

`--link` is repeatable. Decision statuses are `proposed`, `accepted` (default)
and `rejected`; lists can also filter `superseded`. Task statuses are `open`
(default), `in_progress`, `blocked`, `done` and `cancelled`. Updates replace
supplied task fields and add links. Credentials and text that looks like model
reasoning are refused. See [memory](memory.md).

## Graph and navigation

```sh
cortex graph index
cortex definitions src/main.ts:12:7
cortex references src/parser.ts:3:17 --json
```

Positions use one-based lines and UTF-16 columns. Navigation updates the graph
first and reports its source. The default is syntactic name matches; setting
`CORTEX_LSP=on` enables installed language servers, which can run project code.
See [graph](graph.md).

## Agent discovery

```sh
cortex agents
cortex agents --json
```

List Claude Code, Codex CLI and Cursor CLI with their installed and local login
status. No model call or agent subprocess is made. See [conductor](conductor.md)
for status meanings, adapter commands and the library interface.

## Agent setup

```text
cortex setup claude-code [--hooks] [--remove]
cortex setup codex [--remove] [--force]
cortex setup cursor [--remove]
cortex setup generic
```

Setup registers the MCP server and agent instructions for
[Claude Code](integrations/claude-code.md), [Codex](integrations/codex.md) or
[Cursor](integrations/cursor.md). The file-writing commands merge existing
configuration and back it up; `--remove` undoes setup. For Codex, `--force`
replaces a server pointing at a different checkout or removes a customized
server with `--remove`. [Generic setup](integrations/generic.md) prints MCP JSON
without writing files.

## Claude Code hooks

```text
cortex hook post-tool [--task <id>]
cortex hook stop [--task <id>]
```

Hooks read a Claude Code event from stdin. Task precedence is `--task`, then
`CORTEX_TASK`; the stop hook blocks stopping once for an unverified task. Hook
errors are reported to stderr without failing Claude Code. See the
[integration guide](integrations/claude-code.md).

## Parallel workers

```sh
cortex parallel /tmp/plan.json --json
```

Run independent parts with declared file ownership in isolated Git worktrees,
then merge their branches serially. Overlapping splits and out-of-scope changes
are refused. See [parallel workers](conductor-parallel.md) for the plan schema,
command adapter, failure reports and recovery.
