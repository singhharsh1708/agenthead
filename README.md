# Cortex

Cortex is a local-first context layer for coding agents, shipped as a TypeScript library, a CLI and an MCP server. It is in early development.

## Build and test

Requires Node 22 (see `.nvmrc`).

```sh
npm ci
npm run build
npm test
```

Also available: `npm run lint`, `npm run typecheck`, `npm run format` and `npm run format:check`.

## Benchmark dry run

After building, run the seven bundled tasks from the repository root in both `baseline` (raw context) and `cortex` (packed context) configurations. The fake agent runs locally with no API key. The command writes JSON to `report.json` and prints a side-by-side Markdown table to stdout.

```sh
npx cortex-bench run --tasks packages/bench/tasks --agent fake --fake-recover --repeats 3 --out report.json
```

With these settings, the fake passes 9 of 21 attempts in each configuration (42 attempts total). The large incident fixture exceeds the default context budget, so Cortex omits its logs. One task needs a line from the omitted worker log: the fake recovers that log in each Cortex attempt (3 recoveries total) and still uses fewer input tokens than baseline. Without `--fake-recover`, Cortex fails that task and passes 6 of 21. See the [benchmark package](packages/bench/README.md) for metrics, pricing, task manifests and the `AgentAdapter` interface.

## Code graph

[`@atelyohq/cortex-graph`](packages/graph/README.md) indexes TypeScript, JavaScript
and Python into a project's `.cortex/graph.db` using precompiled Tree-sitter WASM.
It provides definitions, references, calls and file importers, with content-hash
incremental indexing and a reported file reuse percentage.
