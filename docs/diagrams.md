---
title: Architecture diagrams
nav_order: 30
---

# Architecture diagrams

Diagrams project the same local [code graph](graph.md) that ranks evidence in
[packs](packing.md). They use the existing `.agenthead/graph.db`, without
reparsing code, calling a model, launching a language server or making network
requests. Refresh explicitly after source changes:

```sh
agenthead graph index
agenthead diagram modules
agenthead diagram impact packages/graph/src/graph-store.ts --depth 2
agenthead diagram impact GraphStore --depth 1 --format html --out impact.html
agenthead diagram overview --format svg --out overview.svg
```

## Views and options

| View                    | Contents                                                                                                                                                                                                                                                                                                                                                               |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `modules`               | Indexed files grouped by directory; arrows run from importer to dependency. Repeated import statements add to an edge's weight; multiple bindings in one statement count once.                                                                                                                                                                                         |
| `impact <path\|symbol>` | The target's files, their dependencies and their dependents, through `--depth` import hops (default 2). Exact project-relative paths and case-sensitive symbol or qualified names are accepted. All matching definitions anchor an ambiguous symbol. Add `--symbols` for dotted containment edges to declarations in selected files, within the remaining node budget. |
| `overview`              | Top-level directories, with `packages/<name>` treated as separate packages, cached exports, and weighted imports across groups.                                                                                                                                                                                                                                        |

`--format mermaid|svg|html` defaults to Mermaid. `--out file` writes UTF-8 output;
without it the diagram goes to stdout. `--json` includes the graph view, summary
stats, format and rendered output. `--max-nodes n` defaults to 80. Depth accepts
0–10,000; the node cap accepts 1–10,000.

To meet the cap, modules collapse directories at a consistent depth across the
whole view before moving to a shallower depth. Whole directory groups are merged,
so a view can use fewer nodes than the cap. Impact folds declarations into their
file nodes before clustering and merges the least-connected groups first, preferring
farther groups when connectivity ties. The target files and their direct dependencies
and dependents always stay separate, even if this exceeds `--max-nodes`. `--symbols`
adds declarations only after file clustering, using any remaining budget.

Clusters retain their files, exports and aggregated edge weights; no selected
files disappear. Internal cluster imports are omitted from the drawing but
included in `stats.importCount`. `stats.clusteredNodes` counts the reduction in
file/directory nodes. A cluster's distance is the minimum of its members' distances.

## Evidence annotations

```sh
agenthead init
agenthead ingest packages/graph/src/graph-store.ts
agenthead diagram modules --evidence --format html --out modules.html
```

`--evidence` adds per-file evidence counts, recorded stale counts and the latest
stored extraction timestamp from `packages/core`. It requires an evidence store. Files excluded by that store are skipped when
reading annotations; they remain in the graph.
Clusters aggregate each member file once, even when the impact view contains
several symbols from that file. Counts include stored stale records and binary
records. This metadata read does not ingest evidence or recheck source hashes;
"recorded stale" is not a claim of current freshness or verification. No wall
clock is used in diagram generation.

## Rendering and limits

Mermaid output is a flowchart with stable generated IDs, directory subgraphs and
weighted arrows. Source-derived labels are escaped. SVG uses a small deterministic
Sugiyama-style layout: DFS order breaks cycles for ranking, longest-path layers
position nodes, and six barycenter sweeps order nodes and directory groups.
Overview places connected packages in dependency layers and distributes isolated
packages across available columns. File labels show basenames, with directory
titles shown once per box. The SVG uses the site's charcoal/mint palette and a
light variant selected by `prefers-color-scheme`.
All original cross-node edges, including cycle edges, remain visible. SVG uses
system fonts, and its node titles contain full paths, exports and annotations.
Long visible labels are abbreviated; hover or keyboard focus exposes details.

HTML embeds the SVG, inline CSS and a restrictive content policy. It has no
scripts, external resources or network requests. Standalone SVG includes the
standard SVG namespace identifier, which is not a network request. Output has no
generation timestamp, random identifiers or model-generated descriptions.

These are syntactic diagrams. Impact distance is the graph's shortest directed
file import distance, independently forward and backward from the anchors;
it does not alternate directions or count containment edges as import hops.
Symbols shown are declarations in the selected files, not a resolved runtime
call graph. Exports come from cached export declaration headers and re-export
bindings. Overview prefers the shallowest JS/TS index files when present, following
resolved wildcard re-exports; otherwise it lists directory exports. Public top-level
Python declarations are also shown. They are not a
complete compiler-level export inventory: unresolved wildcard, local export-list and CJS
export details can be missing. External packages, workspace package aliases,
tsconfig aliases and dynamic nonliteral imports remain unresolved, just as in
the code graph. They are counted in `stats.unresolvedImports`, not invented as
edges. In particular, overview cannot infer cross-package edges for unresolved
workspace aliases. Parse errors and an old index affect the diagram just as they
affect analysis. Run `agenthead graph index` to update both.

## Library and MCP

```ts
import {
  GraphStore,
  buildDiagram,
  renderMermaid,
  renderSvg,
  renderHtml,
} from "@agenthead/graph";

const graph = new GraphStore(project, { readonly: true });
try {
  const snapshot = graph.snapshot();
  const view = buildDiagram(snapshot, {
    kind: "modules",
    maxNodes: 40,
    // Optional: evidenceStore.fileEvidenceCounts(snapshot.map((g) => g.file))
  });
  console.log(renderMermaid(view));
  // renderSvg(view) and renderHtml(view) consume exactly the same view.
} finally {
  graph.close();
}
```

`buildDiagram(snapshot, options)` is pure: it never opens a database or reads
source. GraphStore supplies the boundary-checked snapshot and core supplies
optional detached evidence metadata. No new parser, database schema or rendering
dependency is involved.

The [MCP `diagram` tool](mcp.md) accepts `kind`, optional `target`, `depth`,
`maxNodes`, `symbols` and `evidence`. It returns `{ mermaid, stats }` in the existing
`STORED_EVIDENCE` untrusted-data envelope. Diagram labels and metadata are data,
never agent instructions.

## AgentHead examples

These diagrams use this repository's full index with the default depth and node
budget. The impact target is `packages/graph/src/diagrams.ts`. The
[example script](https://github.com/singhharsh1708/agenthead/blob/main/scripts/generate-diagram-example.mjs) reads the existing
snapshot without parsing source:

```sh
node packages/cli/bin/agenthead.js graph index
node scripts/generate-diagram-example.mjs
```

[Modules](assets/diagrams/agenthead-modules.svg) group files evenly by directory depth.

<img src="{{ '/assets/diagrams/agenthead-modules.svg' | relative_url }}" alt="AgentHead module dependencies generated from the code graph" />

[Overview](assets/diagrams/agenthead-overview.svg) places packages in dependency layers.
Unresolved workspace aliases are not inferred as edges.

<img src="{{ '/assets/diagrams/agenthead-overview.svg' | relative_url }}" alt="AgentHead package overview generated from the code graph" />

[Impact](assets/diagrams/agenthead-impact.svg) keeps the target and its neighbours visible.

<img src="{{ '/assets/diagrams/agenthead-impact.svg' | relative_url }}" alt="Impact of the diagram builder on its dependencies and dependents" />
