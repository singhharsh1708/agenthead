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
