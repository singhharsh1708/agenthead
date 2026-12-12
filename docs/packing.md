---
title: Packing
nav_order: 11
---

# Packing

A pack selects already ingested evidence for a task. It does not crawl a
repository. The CLI searches the store, rechecks matching file hashes and skips
stale records; MCP accepts explicit `ids` or finds candidates by search. Graph
signals rank those candidates without ingesting more files.

```sh
agenthead ingest src/parser.ts
agenthead ingest test.log --kind test_result
agenthead pack --task "Fix the parser test failure" --budget 2000 --json
```

{% include pack-figure.html wide=true %}

## Query from a saved plan (Unreleased)

```sh
agenthead graph index
agenthead pack --task "Fix the parser" --query-file plan.md --budget 2000 --json
```

`--query-file` reads a UTF-8 plan and can also be used without `--task`. The CLI
first builds the task pack, then re-packs with task plus plan at that pack's
budget. Plan citations expand the evidence search, including graph-resolved
symbols that the task never named. It pins evidence the plan explicitly cites
(code-like references) while it fits the remaining budget; excess citations rank
normally. Repeated IDs appear once. Prose words only boost ranking. Citations
are backtick text, paths with extensions or known paths, calls (`name(`),
camelCase/snake_case identifiers and exact evidence IDs. Slash prose such as
"pass/fail", dotted product names such as "Node.js", and abbreviations such as
"e.g." are prose unless quoted or identified as a path. Retrieval queries only
the task and code-like references, up to 32 queries, 20 matches each and 200 total candidates (including exact backtick ID
lookups). The expanded task-plus-plan search checks each candidate source once;
the separate one-shot task search also checks its matching sources, so a source
can be checked twice by one command. Plans and returned graph metadata pass
through the store secret filter before reporting. Without `--task`, the edges
layout ends with the plan instead of an empty Task section.
Only already ingested, fresh text evidence can be included. Missing graph data
leaves code-like references in `plan_unresolved` and falls back to lexical
retrieval. An empty or unreadable query file fails before packing.

JSON adds `planRepack`: resolved references, `plan_unresolved`, added/dropped sent
IDs, localization, budget, used tokens and pin overflow. `added` lists evidence
the initial pack missed; `plan_unresolved` lists names the graph could not
resolve. Existing task pins keep their usual overflow behavior. The same report is
saved as inference evidence. This option is **off by default and unmeasured**;
retrieval adds no model calls, but sending different context may change usage.

## Selection and compression

The core task router uses deterministic rules for `question`, `bug_fix`,
`feature`, `architecture`, `security_review`, `learning` and `refactor`. Its
confidence is a heuristic. Class policy influences evidence retention and ranking.

Errors, failing test results, task-named source files, and task-related decisions
stay full. Documents are not pinned by requirement wording such as `must` or
`shall`; they can be compressed, excerpted or omitted to fit the text budget,
with their full text available through recovery handles.
Security reviews keep every evidence kind full.
Pinned evidence can exceed the text budget; `pinnedOverflow` reports the excess,
and unpinned evidence is then omitted.

Remaining candidates rank by task matches in paths, word overlap, recency,
duplication, kind policy and optional [graph signals](graph.md).
After pins, up to two relevant implementation files get space first. Generic
README, `package.json` and `__init__.py` files are picked last when the budget is
tight, unless the task names them, matches their body or path, or concerns them
through links in the graph. Selection tries full text, then a worthwhile compressed view, then omission.
When a secondary source file cannot fit in full, an injected graph provider can
supply a Tree-sitter outline: declaration signatures, line numbers and nested
class/interface members, with implementation bodies omitted. The outline uses
the last indexed graph and must match the evidence's full-file SHA-256. Partial,
stale or differently redacted evidence cannot use that outline. The pack picks
the smaller fitting view from the outline and ordinary compression. Without an
outline, a reserved implementation file whose compressed view cannot fit falls
back to a line excerpt around task matches, with line numbers and a recovery
handle. Other files use ordinary compression or omission. Packs never read extra
source files.
Run `agenthead graph index` after changes to refresh outlines.

Compressors recognize test reports, unified diffs, logs and stack traces; other
text uses duplicate folding. A view normally needs to save at least 16 tokens
and 10% of the original. Reserved-target excerpts are exempt from the percentage
threshold, but must still save at least 16 tokens and fit the remaining budget.
Pinned items lead; other selected evidence alternates between the start and end,
with omissions in the middle.

## Graph localization

> **Unreleased.** On main, not in v0.3.0, the latest release.

`agenthead pack --localize graph` (MCP `pack` with `localize: "graph"`, library
`buildPack({ localize: "graph" })`) adds the code graph's localization score as a
ranking feature for candidates that share no word with the task. It is off by
default, and then packs are unchanged. The graph must have been indexed; with no
graph, a stale one, or a provider error, ranking is unchanged and the pack's
`localization` says `status: "fallback"` with a `reason`. When it applies, the pack
reports the ranked files, symbols and lines with their reasons. It applies whenever the pack ranks: when evidence has to be cut, and for a pack
that fits whole when `--layout` is `edges` or `descending`. It composes with
layout: localization changes the ranking, and the layout orders the result. See [graph](graph.md#localization).

## Layout

> **Unreleased.** On main, not in v0.3.0, the latest release.

`--layout ranked|edges|descending` (MCP and library `layout`, bench `--pack-layout`) sets
the order of a pack's items. It never changes what is selected, how it is
compressed or what the budget allows.

- `ranked` is the default and is unchanged: pinned items lead, a pack that
  must cut evidence alternates the rest between its start and end, and a pack
  that fits whole keeps input order.
- `edges` gives every pack the alternating order: pinned items first, then
  rank 1 first, rank 2 last, rank 3 second, rank 4 second to last, and so on, so
  the weakest evidence and the omission placeholders sit in the middle. Long
  contexts are used best at their start and end ([Lost in the Middle](https://arxiv.org/abs/2307.03172)).
  It also puts the task statement last: the CLI prints a `## Task` section
  after the pack, MCP ends its result with `task`, and the bench and conductor
  prompt follow the pack with the task.

- `descending` is an experimental control arm for the `edges` A/B, not a
  recommended mode: pinned items, then strict rank order from strongest to
  weakest, then the omission placeholders, with the task last like `edges`. It
  holds the same contents and the same task position as `edges`, so the two
  differ only in item order.

Ties break on evidence id, so the same input gives the same bytes. Every
pack carries `layout` and `positions`: for each item its zero-based `position`,
its `role` (`pinned`, `evidence` or `omitted`) and its one-based importance
`rank`, absent for pinned items and for a fitting `ranked` pack. The CLI prints
`layout` and `positions` in `--json` only with `edges` or `descending`, and MCP
returns them only with those, so default output keeps its shape.

`--recite` (CLI), `recite` (MCP) and bench `--recite` add one instruction after
the task: list the evidence items you will use, as labelled (`<file path=...>` in
bench and conductor prompts, the `##` heading in CLI output), then do the task. It works with
either layout.

Whether `edges` should become the default depends on a paired benchmark of the
same tasks and pack contents, which has not been run. See
[benchmarks](benchmarks.md).

## Output style and edit context

Packs expose the task router's `outputStyle`. The defaults are `concise` for
`question`, `bug_fix`, `feature` and `refactor`, and `detailed` for
`security_review`, `architecture` and `learning`. The router's `policyFor`
overrides also accept `normal`; security reviews must remain `detailed`.
Concise output is brief, normal adds essential context, and detailed output
explains findings, tradeoffs or teaching steps as needed.

The Claude Code skill, Codex `AGENTS.md` block and Cursor rule written by
`agenthead setup` state these defaults. They ask agents to use small targeted
replacements instead of rewriting whole files, recover omitted or compressed
context only when needed, and stop once the requested work is complete, the
project's required checks pass and the ledger reports verified. Closing summaries
are skipped unless requested. These are agent instructions, not enforced model
settings, and they do not relax the project's checks.

For editing tasks, request edit context:

```sh
agenthead pack --task "Fix src/parser.ts" --budget 2000 --edit-context
```

Library callers pass `includeEditContext: true` to `buildPack`; MCP callers set
the same option on `pack`. Setup's instructions recommend it. The ordered pack
then starts with pinned failing `test_result` items, followed by pinned `source`
file items. Each source item includes `source.path`, `source.start_line` and
`source.end_line`; the CLI prints `likely edit: path:start-end` in its header.
These are the exact one-based, inclusive ranges recorded at ingestion, used as
likely edit locations. Ingest a focused source range for a precise hint; a
whole-file record still describes the whole file. AgentHead does not invent ranges
from failure messages or inspect additional files to predict changes.
Adaptive line hints need a pinned failing test/error or an explicit budget.

Failure output appears once, in full, and source text stays full. The option
changes presentation only: selection, token accounting, pinned overflow,
recovery handles and noop behavior stay the same. Source metadata is outside the
text budget. When no matching evidence is pinned, no edit hints are added. With
the option absent or false, packs retain their usual ordering and omit the
additional source metadata, including when every candidate fits.

## Adaptive budgets and noops

Without an explicit budget, the text budget is one token in twenty of the
candidates, bounded between 1,000 and 4,000. Estimates round up UTF-8 byte counts
using separate rates: 3.2 bytes per token for source code, 4.2 for prose
(documents, decisions and Markdown/text source files), and 3 for unknown formats
such as tool output. Both full evidence and its compressed view use the same
content category. Library callers can inject `TokenCounter.count(text, kind?)`
for exact model-specific counts.

The code and prose rates were calibrated offline using a local tokenizer proxy,
`Qwen/Qwen3.5-2B`, not the target model's tokenizer, at revision
`15852e8c16360a2fea060d615a32b45270f8a8fc`, using Python `tokenizers` and a locally
cached `tokenizer.json`, without model calls. These are proxy measurements, not
calibration against the target Claude or Codex model. The frozen first-party
corpus and exact counts are in core's `compressors/fixtures/token-calibration.json`.
Its eight code samples cover TS, TSX, JS and Python; six prose samples come from
the docs. Measured bytes per token were 3.285 for code and 4.338 for prose;
the rounded rates conservatively overestimate both corpus totals by under 5%.
These averages are estimates, not bounds for every text or model. UTF-8 handles
multibyte text, but language and identifier density still affect error.

To reproduce the measurements with an already installed Python `tokenizers`
package and the matching local vocabulary (the script checks its SHA-256):

```sh
python scripts/calibrate-tokens.py /path/to/tokenizer.json
```

An automatic pack can send nothing (`noop: true`) when:

- Every candidate is a file and their total text is under 6,000 tokens (`small`).
- Everything the pack would pin is a file already named by the task (`named_files`).

Read those files directly. Command output and other non-file evidence prevent
the size rule; pinned non-file evidence also prevents the named-files rule.
Passing `--budget` in the CLI, or `budget` to MCP, forces packing at that budget.

## Pack size: fill, adaptive and minimal

> **Unreleased.** On main, not in v0.3.0, the latest release.

`buildPack` takes a `size` option. The default, `fill`, is what `agenthead pack`
does: add evidence in rank order until the budget is used. Two other sizes treat
the budget as a ceiling, because evidence below some relevance adds tokens and
distraction but not signal:

- `adaptive` stops adding evidence when relevance drops. It ranks as usual, then
  keeps unpinned items while the score is at least `max(minScore, relCutoff x top
score)` (defaults 3 and 0.3) and stops at the first gap between neighbouring
  scores larger than `kneeGap` times the top score (default 0.4). Pinned evidence
  (failing tests, errors, files the task names) always stays. When nothing
  unpinned clears the cutoff and nothing is pinned the pack is a noop
  (`noopReason: "no_relevant"`). Items cut by relevance are not listed as omitted:
  the agent can still read them in the worktree.
- `minimal` keeps pinned evidence and only the files graph localization names,
  or the best lexical matches among implementation files when there is no graph
  (`stop.source` says which), at most 5 files and 1,500 tokens (`minimalTokens`,
  `minimalFiles`). It asks for localization itself.

A sized pack carries `stop`: the mode, `reason` (`all` when nothing was cut,
`budget` when the budget left evidence out, `cutoff`, `knee`, or `minimal`), the
threshold and top score, and how many items were kept and dropped. A fill pack has
no `stop`. The defaults are first guesses, not calibrated: the bench's
`--pack-size` runs the comparison
([benchmarks](benchmarks.md#pack-size-session-reuse-and-cache-stable-prompts)).
`agenthead pack` and MCP do not expose the size yet.

## Reading the result

Core results include `items`, `omitted`, `usedTokens`, `budget`,
`candidateTokens`, `noop` and `pinnedOverflow`. Items are `full`, `view` or
`omitted`. Views and omissions have durable [recovery handles](recovery.md).
The omission inventory duplicates the omission placeholders in `items`; iterate
either representation, never concatenate them. MCP instead returns one capped page
with `pack_id`, `item_count`, `total_tokens`, page-only `omitted_ids`, and
`next_cursor`; it does not repeat the omission inventory. Oversized pins produce
`pin_overflow` with handles. See [MCP](mcp.md#evidence-tools). CLI JSON exposes `items` and an
`omitted` count, plus CLI-specific savings and skipped-record counts.

The selection budget covers evidence text only. MCP separately caps the complete
serialized response with `page_tokens`, including metadata and its envelope. Task prompts, headers, IDs, handles and
omission notes consume additional model context. When all text fits, the pack
keeps input order and does not compress; that is a pack rather than a noop.
