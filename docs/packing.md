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
cortex ingest src/parser.ts
cortex ingest test.log --kind test_result
cortex pack --task "Fix the parser test failure" --budget 2000 --json
```

## Selection and compression

The core task router uses deterministic rules for `question`, `bug_fix`,
`feature`, `architecture`, `security_review`, `learning` and `refactor`. Its
confidence is a heuristic. Class policy influences evidence retention and ranking.

Errors, failing test results, task-named source files, and task-related decisions
and requirements stay full. Security reviews keep every evidence kind full.
Pinned evidence can exceed the text budget; `pinnedOverflow` reports the excess,
and unpinned evidence is then omitted.

Remaining candidates rank by task matches in paths, word overlap, recency,
duplication, kind policy and optional [graph signals](graph.md).
After pins, up to two relevant implementation files get space first. Generic
README, `package.json` and `__init__.py` files are picked last when the budget is
tight. Selection tries full text, then a worthwhile compressed view, then omission.
Compressors recognize test reports, unified diffs, logs and stack traces; other
text uses duplicate folding. A view normally needs to save at least 16 tokens
and 10% of the original. Pinned items lead; other selected evidence alternates
between the start and end, with omissions in the middle.

## Adaptive budgets and noops

Without an explicit budget, the text budget is one token in twenty of the
candidates, bounded between 1,000 and 4,000. The token estimate is one token per
three UTF-8 bytes, rounded up; it is not a model tokenizer.

An automatic pack can send nothing (`noop: true`) when:

- Every candidate is a file and their total text is under 6,000 tokens (`small`).
- Everything the pack would pin is a file already named by the task (`named_files`).

Read those files directly. Command output and other non-file evidence prevent
the size rule; pinned non-file evidence also prevents the named-files rule.
Passing `--budget` in the CLI, or `budget` to MCP, forces packing at that budget.

## Reading the result

Core and MCP results include `items`, `omitted`, `usedTokens`, `budget`,
`candidateTokens`, `noop` and `pinnedOverflow`. Items are `full`, `view` or
`omitted`. Views and omissions have durable [recovery handles](recovery.md).
The omission inventory duplicates the omission placeholders in `items`; iterate
either representation, never concatenate them. CLI JSON exposes `items` and an
`omitted` count, plus CLI-specific savings and skipped-record counts.

The budget covers evidence text only. Task prompts, headers, IDs, handles and
omission notes consume additional model context. When all text fits, the pack
keeps input order and does not compress; that is a pack rather than a noop.
