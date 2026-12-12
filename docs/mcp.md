---
title: MCP tool reference
nav_order: 10
---

# MCP tool reference

Start `agenthead-mcp <project-root>` over stdio, or set `AGENTHEAD_PROJECT` and omit the
argument. In either form, exactly `.` or `./` starts an upward
search for the nearest `.agenthead` entry. The search checks the first directory with
a `.git` entry, including a worktree's `.git` file, then stops. All other relative
and absolute roots stay pinned, even if their store is missing or an absolute path
equals the working directory (as `agenthead setup codex` and `generic` write); relative spellings
such as `./.` and `../app` stay pinned even when they resolve to cwd. If a search
finds no store, the server keeps its starting directory. It creates a store in the
selected directory when needed. Omitting both the argument and `AGENTHEAD_PROJECT`
is a usage error.
These are the 23 tools registered in
[`packages/mcp/src/server.ts`](https://github.com/singhharsh1708/agenthead/blob/main/packages/mcp/src/server.ts).
Tool names below are the protocol names; clients may add a server prefix.

> **Unreleased.** v0.3.0, the latest release, registers 22 tools. The `localize`
> tool and the `pack` options `layout`, `recite`, `localize`, `locFiles` and
> `locSymbols` are on main only.

## Evidence tools

| Tool      | Input                                                                                                                            | Result                                                             |
| --------- | -------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `search`  | Required `query`; optional `limit` (1–50, default 10).                                                                           | Full-text matches, metadata and previews up to 300 characters.     |
| `recover` | Exactly one of `handle` or `id`.                                                                                                 | Original filtered text. Binary recovery is refused by MCP.         |
| `ingest`  | Required `kind`, `content`, `source`, `provenance`; optional `produced_by`, `task_id` (both default `mcp`).                      | Evidence `id`, recovery `handle`, `content_hash`.                  |
| `stats`   | No parameters.                                                                                                                   | Evidence total, stale count and counts by kind.                    |
| `pack`    | Required `task`; optional `budget`, `ids`, `limit` (1–50, default 20), `layout`, `recite`, `localize`, `locFiles`, `locSymbols`. | Ordered `items`, omission inventory, token counts and noop status. |

`ingest` kinds are `source`, `tool_output`, `test_result`, `doc`, `decision`,
`error`, `inference`. Provenance is `observed`, `inferred` or `executed`.
Content is nonempty text up to 1,000,000 characters. Sources are one of:

```json
{ "type": "file", "path": "src/main.ts", "start_line": 1, "end_line": 20 }
```

```json
{ "type": "command", "command": "npm test", "exit_code": 0 }
```

```json
{ "type": "url", "url": "https://example.com/spec" }
```

File paths must exist inside the served project; line numbers are positive and
`end_line` must be at least `start_line`. A URL source is metadata: ingest does
not fetch it. Content and command provenance are supplied by the caller.

`pack` takes up to 200 explicit evidence IDs, or selects search matches for the
task. `budget` is optional, an integer from 1 to 10,000,000. Without it, adaptive
packing may return `noop: true`. Omission placeholders occur in both `items` and
`omitted`; do not concatenate the arrays. Reserve model space for metadata beyond
the evidence budget. `layout: "edges"` orders every pack strongest at the ends,
adds `positions` and ends the result with `task` (`"descending"` is an
experimental control that does the same with strict rank order); `recite: true` adds an
instruction to list the evidence items to use, as labelled. `localize: "graph"` also
ranks with graph localization; the pack then carries a `localization` object (see
[graph](graph.md#localization)), whose `status` is `fallback` with a reason when the
graph is missing or stale. `locFiles` and `locSymbols` need `localize: "graph"`;
without it the call is refused. See [packing](packing.md#layout).

## Ledger tools

| Tool            | Input                                                                                                         | Result                                       |
| --------------- | ------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| `ledger_record` | Required `task_id`, `kind`; kind-specific fields below. Optional `provenance`, `produced_by` (default `mcp`). | Appended entry.                              |
| `ledger_status` | Required `task_id`.                                                                                           | `verified`, reasons and `unverified_claims`. |

Kinds are `fact`, `inference`, `change`, `check`, `claim`:

- Facts, inferences and claims take `text`; claims can link `check_ids`.
- Changes take `diff`, or `diff_hash` with `evidence_handle`.
- Checks take `command`, `exit_code`, and `output` or `output_hash`;
  `evidence_handle` can accompany the hash.

Record checks only after running them yourself. The ledger does not execute or
independently attest to commands. See [ledger](ledger.md).

## Memory and link tools

| Tool            | Input                                                               | Result                                                        |
| --------------- | ------------------------------------------------------------------- | ------------------------------------------------------------- |
| `decision_add`  | Required `title`; optional `body`, `status`, `supersedes`, `links`. | New decision.                                                 |
| `decision_list` | Optional `status`, including `superseded`.                          | Decisions, oldest first.                                      |
| `decision_show` | Required `id`.                                                      | One decision.                                                 |
| `task_add`      | Required `title`; optional `status`, `notes`, `links`.              | New task.                                                     |
| `task_list`     | Optional `status`.                                                  | Tasks, oldest first.                                          |
| `task_update`   | Required `id`; optional `title`, `status`, `notes`, `links`.        | Updated task; supplied fields replace, links add.             |
| `links_citing`  | Required `evidence_id`.                                             | Decisions and tasks citing that evidence.                     |
| `links_stale`   | No parameters.                                                      | Stale or missing evidence links; rechecks linked file hashes. |

Decision statuses are `proposed`, `accepted` (default), `rejected`. Task statuses
are `open` (default), `in_progress`, `blocked`, `done`, `cancelled`. Titles allow
1–200 characters; body/notes up to 20,000; links up to 50 evidence IDs.
These schemas reject extra fields. See [memory](memory.md)
for immutable decisions and the credential/reasoning policy.

## Code navigation tools

| Tool          | Input                                                                                      | Result                                                                         |
| ------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------ |
| `definitions` | Required `file`, `line`, `column`.                                                         | Declarations and answering source.                                             |
| `references`  | Required `file`, `line`, `column`.                                                         | Uses excluding declarations, and answering source.                             |
| `localize`    | Required `task`; optional `locFiles` (1–100, default 8), `locSymbols` (1–200, default 15). | Ranked files, symbols and lines with scores and reasons, or a fallback reason. |

`definitions` and `references` update the graph before answering. Lines and UTF-16 columns are one-based.
`source` is `graph` or `lsp`; graph results include `reason`, such as `disabled`.
Language servers are off unless `AGENTHEAD_LSP=on`; enable them only on trusted
projects. See [graph](graph.md).

Stored content and code-navigation paths are wrapped in a `STORED_EVIDENCE`
untrusted-data envelope. It reduces prompt-injection risk but cannot force an
agent to treat content as data. Tool failures set `isError`. Read-only annotations
do not guarantee no execution: navigation may launch a language server when
enabled. `links_stale` can mark evidence stale. See
[security](security.md).

Ledger provenance also accepts `reported` for another agent's command reports.
Reported checks cannot verify a task or back claims; only `executed` checks can.

## Defensive security tools

| Tool                | Input                                      | Result                                                               |
| ------------------- | ------------------------------------------ | -------------------------------------------------------------------- |
| `security_scope`    | No parameters.                             | Validated read-only scope view; does not grant permissions.          |
| `security_findings` | Optional `severity`.                       | Recorded findings inside current scope.                              |
| `security_show`     | Required `id` (finding ID or fingerprint). | Scoped finding with its filtered evidence recovery handle, or null.  |
| `security_scan`     | Optional `tools` and `paths` arrays.       | Offline scan results, skips and evidence IDs; appends audit entries. |

Scans use the same scope, boundary, redaction and output limits as the CLI.
MCP cannot approve sensitive execution or apply patches. Results are untrusted
data envelopes. See [defensive security](security-module.md).

## Architecture diagrams

| Tool      | Input                                                                                             | Result                                                        |
| --------- | ------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `diagram` | Required `kind`; impact also needs `target`. Optional `depth`, `maxNodes`, `symbols`, `evidence`. | Mermaid text and summary stats in an untrusted-data envelope. |

`diagram` requires `kind` (`modules`, `impact` or `overview`); `impact` also
requires `target` (an exact project-relative path or symbol name). Optional
`depth` (0–10,000, default 2), `maxNodes` (1–10,000, default 80), `symbols`
(boolean, default false), and `evidence` (boolean, default false) control the
view. Symbols use remaining space after file clustering; impact anchors and
direct neighbours stay separate even when they exceed the budget. Extra fields
are rejected.

It returns Mermaid flowchart text and summary statistics as `{ mermaid, stats }`,
wrapped in the existing `STORED_EVIDENCE` untrusted-data envelope. It reads the
last indexed graph without parsing source or calling a model or language server.
A missing graph or unknown target is a tool error. Refresh with
`agenthead graph index`. See [diagrams](diagrams.md) for clustering, evidence
annotations and syntactic limits.
