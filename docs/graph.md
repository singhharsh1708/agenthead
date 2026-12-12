---
title: Code graph
nav_order: 15
---

# Code graph

`@agenthead/graph` parses TypeScript, TSX, JavaScript, JSX and Python with
pinned, precompiled Tree-sitter WASM grammars. It writes `.agenthead/graph.db`.
Indexing needs no Python interpreter or language server. Content hashes let an
unchanged file reuse its extraction; reports include file reuse percentage.

```sh
agenthead graph index
agenthead definitions src/main.ts:12:7
agenthead references src/parser.ts:3:17 --json
```

Use real project paths and positions, with one-based lines and UTF-16 columns.
Navigation updates the graph first. CLI output identifies the answering source;
JSON/MCP use `source: "graph"` or `source: "lsp"`, with a graph fallback `reason`.

## What the graph knows

The graph records definitions, references, textual calls and imports. The library
also queries importers and dependencies. It resolves relative JS/TS imports and
Python module paths within its supported inventory. External packages, tsconfig
aliases and nonliteral imports are not resolved.

This is a syntactic graph. Name matches can include unrelated same-named symbols;
they do not resolve shadowing, receiver types or dynamic dispatch. Parse errors
are reported while valid portions are still indexed.

## Pack ranking

CLI and MCP packs use the last indexed graph if it exists. They do not create or
refresh it, so run `agenthead graph index` after source changes. Signals rank supplied
evidence by directed import distance from task-named files/symbols and, for change
tasks, reverse-dependency impact. They do not add evidence to the store. Missing
graph data leaves graph-free ranking unchanged.

The same injected provider supplies cached Tree-sitter outlines for secondary
source evidence that cannot fit in full. Outlines contain declaration signatures
and nested member structure, with full-file hash checks and recovery handles.
See [packing](packing.md) for fallback and token-estimation behavior.

Library callers can map prefixed evidence paths through
`loadGraphSignals(project, { mapPath })`. For example:

```ts
const signals = loadGraphSignals(project, {
  mapPath: (path) => path.replace(/^workspace\//, ""),
});
```

The mapper must be deterministic and idempotent, since canonical graph paths
also pass through it. It applies to task path tokens, distance roots and targets,
change roots and outline requests. Results remain canonical graph paths; normal
boundary and exclusion checks still apply after mapping. Bench, MCP and CLI use
this loader, with identity mapping by default.

## Localization

> **Unreleased.** On main, not in v0.3.0, the latest release.

Pack quality is capped by whether the right code gets in at all, so the graph can
also say where to look. Localization ranks files, then functions, then lines, from
the last indexed graph. It is off unless asked for: `agenthead pack --localize graph`,
the MCP `pack` option `localize: "graph"`, and `agenthead run --localize graph` for
the planner. `agenthead localize --task "<text>" --json` and the MCP `localize` tool
return the candidates without packing.

1. **Files.** Seeds are files the task names, files whose symbol names or path words
   match the task, files that use identifiers the task writes as code, and, in a
   pack, files whose own text matches the task. Each seed spreads half its weight
   to the files it imports and to the files that import it, two hops deep (a
   truncated personalized PageRank over import and dependent edges). The top 8 are
   kept (`--loc-files`).
2. **Functions.** Symbols in those files score by name match to the task, by call
   edges to and from matched symbols, and by mentions of task identifiers. The top
   15 are kept (`--loc-symbols`).
3. **Lines.** Inside the kept functions, spans that mention a task identifier or sit
   on a stack frame (`file.ts:42`, `at f (file.ts:42:7)`,
   `file:///abs/file.ts:42:7`, `File "x.py", line 42`) in the task are marked.

Each candidate has a score and its reasons, such as `imported by src/api.ts` or
`2 hops from src/pricing.ts`. Plain lowercase words in the task ("flag", "request")
match symbol names as words only; camelCase, snake_case, dotted names, backticked
names and `name()` calls count as exact identifiers. The same task and graph always
give the same result: ties break by path, then line.

In a pack, the file score is one more ranking feature, and it goes only to
candidates whose text and path share no word with the task. The pack already ranks
lexical matches, and on the bench's ten coding fixtures boosting them too lost
recall at small budgets (see [benchmarks](benchmarks.md#recall-at-a-fixed-pack-size)).
Localization rescues the files that ranking cannot see, such as a caller two imports
away. It applies whenever the pack ranks: when evidence has to be cut, and for a pack
that fits whole when `--layout` is `edges` or `descending`. A default-layout pack
that fits whole, or a noop, reports no localization.

The graph is a rebuildable hint, so every failure falls back to ordinary ranking:

- No graph, or an unreadable one: `fallback`, reason `no_graph`.
- A graph that cannot localize or has nothing for the task: reason `unavailable`.
- A stale graph: reason `stale`. A pack compares the SHA-256 of each whole-file
  `source` record (one that starts at line 1) with the hash the graph recorded.
  Excerpts from a later line and records of other kinds, such as a security
  finding with a file source, are not copies of the file and are ignored; a path
  with several whole copies is fresh if any one matches. Files that match none
  are not ranked, and when half or more of the checked files differ the graph is
  not used. A partial record that starts at line 1 looks like a whole file, so
  evidence that holds only such excerpts of a file can read as stale.
  `agenthead localize` and the MCP `localize` tool hash the files on disk and report
  `stale` the same way.
- A provider error: reason `error`.

Only the first 10,000 characters of the task are read, and at most 50 stack frames,
so a pasted log cannot make localization slow. With a path mapper, as the bench
uses, candidates are limited to files the caller holds evidence for, because the
mapper cannot turn a graph path back into the caller's.

Symbols are stored by name, not extent. A function is taken to run to the line
before the next function at its depth or shallower, so line spans near the end of a
function can be attributed to the one before it. Localization does not run tests,
read source text, or rank by failing-versus-passing coverage.

## Optional language servers

By default, navigation answers from the graph. For a trusted project, enabling
`AGENTHEAD_LSP=on` lets navigation first query installed TypeScript/JavaScript and
Python language servers (`typescript-language-server` and `pyright-langserver`).
Unavailable or unhealthy servers fall back to graph results.

```sh
AGENTHEAD_LSP=on agenthead definitions src/main.ts:12:7
```

Set the variable in the MCP server's environment to enable it there. A language
server runs with your permissions, can read beyond AgentHead's boundary and may run
code from the project. Returned locations are boundary-checked, but the server
itself is not sandboxed. Leave this disabled on untrusted projects. See
[security](security.md) and the
[package API](https://github.com/singhharsh1708/agenthead/blob/main/packages/graph/README.md).

## Architecture diagrams

Render the indexed graph as Mermaid, SVG or an offline HTML page with
`agenthead diagram modules|overview` or `agenthead diagram impact <path|symbol>`.
Optional evidence counts come from the existing core store. See
[architecture diagrams](diagrams.md) for depth limits, clustering and examples.
