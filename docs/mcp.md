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

| Tool      | Input                                                                                                                                              | Result                                                                    |
| --------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| `search`  | Required `query`; optional `limit` (1–50, default 10).                                                                                             | Full-text matches, metadata and previews up to 300 characters.            |
| `recover` | First call: `handle` or `id`; optional byte `start`, `end`, `max_bytes` (2,048–16,384; default 16,384), line/symbol views. Continue with `cursor`. | UTF-8 `text` or base64 `bytes`, byte offsets and `next_cursor`.           |
| `ingest`  | Required `kind`, `content`, `source`, `provenance`; optional `produced_by`, `task_id` (both default `mcp`).                                        | Evidence `id`, recovery `handle`, `content_hash`.                         |
| `stats`   | No parameters.                                                                                                                                     | Evidence counts and the server’s local `run_id`.                          |
| `pack`    | First call: `task`; optional `budget`, `page_tokens` (1,024–4,000; default 4,000), `ids`, ranking/layout options. Continue with `cursor`.          | One page of ordered `items`, counts, page omission IDs and `next_cursor`. |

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
packing may return `noop: true`. `budget` selects evidence text; `page_tokens`
caps the complete serialized MCP result with the conservative tokenizer estimate,
including the envelope, header, escaping, IDs and continuation. Omitted items and
oversized items have recovery handles in `items`; `omitted_ids` lists only this
page's omissions, and `omitted_count` counts the original pack's omissions.
The header includes `item_count` and `total_tokens` for the immutable pack.
Large metadata moves behind `details_handle` on multipage results; single-page
results instead omit oversized optional metadata and set `metadata_omitted: true`.
Mandatory pins exceeding only the text budget return full text with
`status: "budget_overflow"` and `pinnedOverflow`. Only pins exceeding the serialized
page cap return `status: "pin_overflow"` and recoverable locations.
No item text is cut halfway through. Oversized individual items become recoverable
placeholders. Page with `pack({cursor: next_cursor})`; changing the task, evidence
or ranking requires a new first call. Cursors are `pack_id:offset`, and snapshots
survive store/server restarts. A pack snapshot blob is archived only when the
result needs more than one page; single-page `pack_id` values identify the result
but have no archived snapshot. There is no garbage collection yet for archived
pack snapshots. A stricter secret policy invalidates old snapshots.

`recover({id: "e1", start: 0, end: 50000})` starts a half-open byte interval.
Continue with `recover({cursor: next_cursor})`, optionally choosing `max_bytes`.
The byte cap covers the entire serialized MCP result, including JSON escaping,
base64 expansion and the envelope. Valid UTF-8 text pages return only `text`
(`encoding: "utf8"`), with cuts moved back at most three bytes to a character
boundary. Chunks with invalid UTF-8, NUL or binary control data return only
base64 `bytes` (`encoding: "base64"`). Encode each `text` field as UTF-8 or decode
its `bytes` field from base64, then concatenate the chunks to reassemble the
selected accepted evidence byte for byte, preserving CRLF and empty blobs.
Line views use one-based `start_line`/`end_line`, defaulting to 100 lines; `symbol`
starts a view at the first line containing that literal name. These views resolve
to byte intervals in the same blob. Huge lines still paginate.
Recovery cursors are plain `<handle>:<offset>` values, where a handle is
`sha256:<64-lowercase-hex-digest>:<start>:<end>`. Offsets are validated against the
blob and selected interval. No signing key is created. Missing/corrupted blobs
and snapshots changed by secret filtering fail; restart from a fresh handle.
Extra request keys are ignored, as with `pack`. The first page counts as one
logical recovery; continuation pages validate and read without adding recovery
log rows. Each page still counts separately in MCP tool telemetry.

`pack` and `recover` calls, including rejected arguments, append local-only
`.agenthead/telemetry.jsonl` rows: `run_id`, tool, page cursor, estimated tokens
returned, latency and error status. Writes are best effort and never fail a tool
call. At 5 MiB the file rotates to `telemetry.jsonl.1`, keeping one previous file;
stats reads both. No task text or evidence is logged. Set
`AGENTHEAD_RUN_ID` to group servers in one run; otherwise each server uses a UUID,
also shown by `stats`. Run `agenthead stats tools --run <id> --json` to summarize
calls, errors, tokens per call and latency. Nothing is transmitted. Pack snapshots
and telemetry remain local project storage.

`layout: "edges"` orders every pack strongest at the ends,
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
| `ledger_status` | Required `task_id`. Optional `require_executed`: count only checks with executor metadata.                    | `verified`, reasons and `unverified_claims`. |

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
