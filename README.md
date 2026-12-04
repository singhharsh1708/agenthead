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

After building, run the five bundled tasks from the repository root. The fake agent runs locally with no API key. The command writes JSON to `report.json` and prints the Markdown table to stdout.

```sh
npx cortex-bench run --tasks packages/bench/tasks --agent fake --repeats 3 --out report.json
```

With the default settings, the fake copies `input.txt` to `answer.txt` and passes 3 of 15 attempts. See the [benchmark package](packages/bench/README.md) for pricing, task manifests and the agent interface.
