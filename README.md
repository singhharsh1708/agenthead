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

After building, run the six bundled tasks from the repository root in both `baseline` (raw context) and `cortex` (packed context) configurations. The fake agent runs locally with no API key. The command writes JSON to `report.json` and prints a side-by-side Markdown table to stdout.

```sh
npx cortex-bench run --tasks packages/bench/tasks --agent fake --fake-recover --repeats 3 --out report.json
```

With these settings, the fake copies `input.txt` to `answer.txt` and passes 6 of 18 attempts in each configuration (36 attempts total). The large incident fixture exceeds the default context budget, so Cortex uses fewer input tokens even after the fake recovers one packed item per attempt (3 recoveries total). See the [benchmark package](packages/bench/README.md) for metrics, pricing, task manifests and the `AgentAdapter` interface.

## Code graph

[`@atelyohq/cortex-graph`](packages/graph/README.md) indexes TypeScript, JavaScript
and Python into a project's `.cortex/graph.db` using precompiled Tree-sitter WASM.
It provides definitions, references, calls and file importers, with content-hash
incremental indexing and a reported file reuse percentage.
