# Cortex

Cortex is a local-first context layer for coding agents, shipped as a TypeScript library, a CLI and an MCP server. It is in early development.

## Verification ledger

Each task has an append-only ledger in the project's evidence database: facts
read, inferences drawn, changes made, checks run (command, exit code, filtered
output) and claims. A task is verified only when it has a change and every
command run since the last change last passed as an `executed` check, so "done"
can be checked against what was actually run. A claim is backed only by the
latest run of its command since the last change.

```sh
cortex ledger add change --task fix-42 --diff-file change.diff
npm test > test.log 2>&1; code=$?
cortex ledger add check --task fix-42 --command "npm test" --exit-code "$code" --output-file test.log
cortex ledger status --task fix-42 --require   # exit 1 unless verified
```

`cortex ledger status` exits 0 either way; `--require` makes it a gate. The same
ledger is served as the MCP tools `ledger_record` and `ledger_status`. The
ledger records what the caller reports and runs nothing itself. See the
[core package](packages/core/README.md#verification-ledger).

## Project memory

Decisions (`D1`, `D2`, ...) and tasks (`T1`, ...) live in the same database, so
every agent on the project reads one record through `cortex decision` and
`cortex task`, or the MCP `decision_*` and `task_*` tools. `cortex links citing
<evidence-id>` lists the decisions and tasks that link to a piece of evidence,
and `cortex links stale` lists links whose evidence is stale or missing (MCP
`links_citing` and `links_stale`). Memory refuses
credentials and text that looks like model reasoning. The reasoning check is an
accident guard, not a defence, and it has known false positives; see the
[field policy](packages/core/README.md#field-policy).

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
npx cortex-bench run --tasks packages/bench/tasks/dry-run --agent fake --fake-recover --repeats 3 --out report.json
```

With these settings, the fake passes 9 of 21 attempts in each configuration (42 attempts total). Cortex sends no pack in 18 of its 21 attempts, and the report counts them: five tasks are tiny, and `incident-summary` names the one file it needs, so those attempts get baseline's input. `incident-trace` uses the same large incident fixture without naming a file, so Cortex packs it and omits its logs. That task needs a line from the omitted worker log: the fake recovers that log in each Cortex attempt (3 recoveries total) and still uses about half of baseline's input tokens. Without `--fake-recover`, Cortex fails that task and passes 6 of 21. See the [benchmark package](packages/bench/README.md) for metrics, pricing, task manifests and the `AgentAdapter` interface.

To benchmark a real agent, `--agent claude` runs a Claude model through the Messages API on ten bundled TypeScript and Python coding tasks. It reads the key from `ANTHROPIC_API_KEY`, spends real money, and stops before it could pass the `--budget-usd` cap:

```sh
npx cortex-bench run --agent claude --budget-usd 5 --repeats 3 --out claude.json
```

Baseline attempts start from the task prompt and explore the repository with file tools; Cortex attempts also get the pack and a `recover` tool, unless Cortex decides a pack would not pay, when they send exactly what baseline sends. See [Running Claude](packages/bench/README.md#running-claude) for the tools, prices and budgets.

## Code graph

[`@atelyohq/cortex-graph`](packages/graph/README.md) indexes TypeScript, JavaScript
and Python into a project's `.cortex/graph.db` using precompiled Tree-sitter WASM.
It provides definitions, references, calls and file importers, with content-hash
incremental indexing and a reported file reuse percentage. Its optional
`LspBridge`, from `@atelyohq/cortex-graph/lsp`, asks an installed language server,
such as typescript-language-server or pyright, for definitions and references, and
falls back to the graph.

```sh
cortex graph index                    # build or update .cortex/graph.db
cortex definitions src/main.ts:12:7   # file:line:column, one-based
cortex references src/parser.ts:3:17 --json
```

The last two update the graph first and print `Source: language server` or
`Source: graph name matches (...)`; `--json` gives `source`, and `reason` for
the graph. The MCP server has the same `definitions` and `references` tools,
with results in its untrusted-data envelope. A language server can run code
from the project, so both answer from the graph alone unless their environment
sets `CORTEX_LSP=on`, which you should do only for projects you trust.

## Claude Code

`cortex setup claude-code` registers `cortex-mcp` in the project's `.mcp.json`
and adds a Cortex skill. `--hooks` also adds hooks that store Bash output as
evidence and, when a task is set, keep Claude from stopping once while that task
is not verified. `--remove` undoes it. See
[Claude Code integration](docs/integrations/claude-code.md).
