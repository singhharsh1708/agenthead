# Cortex

Cortex is a local-first context layer for coding agents, shipped as a TypeScript library, a CLI and an MCP server. It is in early development. Cortex runs locally and never calls a model: **no API key is needed**, whether your coding agent uses a subscription (including Claude Pro or Max through Claude Code) or an API account. Only the real-agent benchmark needs a key; the fake benchmark agent works offline.

## Documentation

Read the [documentation site](https://singhharsh1708.github.io/cortex/) or browse
the same pages in this repository:

- [What Cortex is](docs/index.md)
- [Install](docs/install.md)
- [Quick start: Claude Code, Codex CLI, Cursor and any MCP client](docs/quick-start.md)
- [Claude Code integration and hooks](docs/integrations/claude-code.md)
- [Claude Code plugin](docs/integrations/claude-code-plugin.md)
- [Codex CLI integration](docs/integrations/codex.md)
- [Cursor integration](docs/integrations/cursor.md)
- [Generic MCP integration](docs/integrations/generic.md)
- [CLI reference](docs/cli.md)
- [MCP tool reference](docs/mcp.md)
- [Packing](docs/packing.md)
- [Recovery](docs/recovery.md)
- [Verification ledger](docs/ledger.md)
- [Project memory](docs/memory.md)
- [Code graph](docs/graph.md)
- [Security](docs/security.md)
- [Threat model](docs/threat-model.md)
- [Benchmarks: method, raw results, results by model and limitations](docs/benchmarks.md)
- [FAQ](docs/faq.md)
- [Contributing](docs/contributing.md)
- [Offline source and attribution audit](docs/attribution-audit.md)

Maintainers: [GitHub Pages publishing setup](docs/PUBLISHING.md). GitHub builds
`docs/` with a remote Jekyll theme; no local documentation build is required.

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

## Attribution

The [source and dependency audit](THIRD_PARTY_NOTICES.md) records pinned versions,
licences, uses and decisions for dependencies, grammar binaries and fixtures.
Each package ships its own `THIRD_PARTY_NOTICES.md` with the applicable legal texts.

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
npx cortex-bench run --agent claude --budget-usd 5 --repeats 3 --stop-on-pass --edit-tool --prefix-cache --out claude.json
```

Baseline attempts start from the task prompt and explore the repository with file tools; Cortex attempts also get the pack and a `recover` tool, unless Cortex decides a pack would not pay, when they send exactly what baseline sends. Comparisons now start each attempt with a unique task-content nonce (`--cold-cache`, enabled by default); `--no-cold-cache` allows warm repeats. Both configurations support `--stop-on-pass`, `--edit-tool` and `--prefix-cache`, and JSON attempts include per-request usage and turn counts. See [Running Claude](packages/bench/README.md#running-claude) for the tools, prices and budgets.

## Benchmarks

The benchmark asks whether Cortex lowers what a coding agent spends to get a task done. The primary metric is cost per success: the total cost of all attempts divided by the number of successful attempts, worked out separately for the baseline and for Cortex. Failed attempts count towards cost, so a configuration cannot look cheap by failing. Wall time, input and output tokens, and recoveries are reported next to it.

### Setup

- Ten small coding tasks, five in TypeScript and five in Python, each with a hidden offline check that decides success. The agent sees only the pass or fail result through `run_check`.
- Both configurations get the same system prompt, tools, model (`claude-sonnet-5-5`), limit of 30 model calls per attempt and prompt caching.
- The baseline explores the repository itself with file tools. Cortex gets a context pack in the first message and a `recover` tool that reads the original of anything the pack shortened or left out.
- A hard USD cap on the whole run: no model call starts that could take the run past it.

Raw reports, commits and reproduction commands are in [`bench-results/`](bench-results/README.md).

### Earlier runs

Both earlier runs solved every attempt in both configurations. Percentages are Cortex against baseline, from the `summary` object of each JSON report. The adaptive run's -11% is inflated by prompt caching across repeats; on cold first attempts alone the difference is about 1% and not significant (see Limitations).

| Run                                                      | Attempts per side | Success, baseline / Cortex | Cost per success, baseline | Cost per success, Cortex | Change in cost per success | Wall time | Output tokens | Input tokens | Recoveries |
| -------------------------------------------------------- | ----------------- | -------------------------- | -------------------------- | ------------------------ | -------------------------- | --------- | ------------- | ------------ | ---------- |
| Pilot, fixed 4,000-token pack, before PR #60, 2026-12-05 | 10                | 10/10 vs 10/10             | $0.0247                    | $0.0377                  | +53%                       | -21%      | -19%          | +99%         | 0          |
| Adaptive pack, after PR #60, 2026-12-05                  | 30                | 30/30 vs 30/30             | $0.0202                    | $0.0180                  | -11%                       | -21%      | -16%          | +5.5%        | 21         |

Total spend was $0.62 for the pilot and $1.15 for the adaptive run.

Per task in the adaptive run, three attempts per side. Cost per success is in USD; the change is Cortex against baseline, so a negative number means Cortex was cheaper.

| Task                   | Language   | Baseline | Cortex  | Change | Cortex recoveries |
| ---------------------- | ---------- | -------- | ------- | ------ | ----------------- |
| csv-quoted-fields      | TypeScript | $0.0165  | $0.0141 | -14.1% | 0                 |
| flag-rollout           | TypeScript | $0.0115  | $0.0102 | -11.7% | 0                 |
| invoice-tax            | TypeScript | $0.0276  | $0.0191 | -30.7% | 0                 |
| order-pagination       | TypeScript | $0.0282  | $0.0272 | -3.8%  | 8                 |
| retry-backoff          | TypeScript | $0.0185  | $0.0145 | -21.4% | 0                 |
| inventory-reservations | Python     | $0.0302  | $0.0324 | +7.5%  | 6                 |
| markdown-toc           | Python     | $0.0267  | $0.0200 | -25.0% | 3                 |
| rate-limit-refill      | Python     | $0.0144  | $0.0155 | +7.5%  | 0                 |
| settings-merge         | Python     | $0.0116  | $0.0112 | -3.6%  | 3                 |
| slug-accents           | Python     | $0.0172  | $0.0156 | -9.2%  | 1                 |

Cortex was cheaper on eight tasks and lost on two, `inventory-reservations` and `rate-limit-refill`, each by 7.5%. In the pilot it lost on all ten.

### Cold-cache runs

Cortex was cheaper in all three cold runs (-4% to -16%) and consistently faster
(-22% to -37% wall time), but the cost difference is not statistically significant
at 30 to 50 attempts per side. **Every cold-run 95% interval still crosses zero:
the effect is suggestive, not yet significant.**

All ran on 2026-12-05 with `claude-sonnet-5-5` at
`9396e3a1562c5b8719b70b7fe28156a685e1ac52` (main after PRs #78 and #84): cold
task-content caches (the default since #78), target-first packs (#84), adaptive
context budgets, a $5 run cap and a $1 per-attempt cap. Conversation caching
within an attempt remains enabled; `prefixCache` is false in all three JSONs.

Changes are Cortex against baseline; cost per success is USD. Each linked JSON
is the source for its row. Totals are recomputed from `attempts[]` and checked
against `summary`; task counts use `tasks[]`.

| Run / raw JSON                                                  | Repeats | Success, baseline / Cortex | Cost/success, baseline | Cost/success, Cortex | Cost change | 95% task-paired CI | Spend |
| --------------------------------------------------------------- | ------- | -------------------------- | ---------------------- | -------------------- | ----------- | ------------------ | ----- |
| [cold-default](bench-results/2026-12-05-cold/cold-default.json) | 3       | 30/30 vs 30/30             | $0.0238                | $0.0229              | -4.0%       | -10.9% to +3.9%    | $1.40 |
| [cold-loop-3x](bench-results/2026-12-05-cold/cold-loop-3x.json) | 3       | 30/30 vs 30/30             | $0.0171                | $0.0144              | -15.9%      | -31.2% to +1.0%    | $0.94 |
| [cold-loop-5x](bench-results/2026-12-05-cold/cold-loop-5x.json) | 5       | 50/50 vs 50/50             | $0.0159                | $0.0147              | -7.3%       | -15.7% to +2.4%    | $1.53 |

| Run / raw JSON                                                  | Wall time | Output tokens | Input tokens | Cortex recoveries | Tasks cheaper |
| --------------------------------------------------------------- | --------- | ------------- | ------------ | ----------------- | ------------- |
| [cold-default](bench-results/2026-12-05-cold/cold-default.json) | -21.8%    | -11.9%        | -6.2%        | 33                | 6/10          |
| [cold-loop-3x](bench-results/2026-12-05-cold/cold-loop-3x.json) | -36.5%    | -21.7%        | -35.6%       | 29                | 7/10          |
| [cold-loop-5x](bench-results/2026-12-05-cold/cold-loop-5x.json) | -33.0%    | -19.1%        | -25.3%       | 53                | 8/10          |

The loop runs add `--stop-on-pass --edit-tool` to **both configurations**. They
reduce work on both sides: both have lower cost per success, and lower output and wall time per attempt,
than in `cold-default`. These separate runs do not isolate the flag effects from
run variance, and the improvement is not solely a Cortex change.

The intervals use 20,000 task-paired bootstrap resamples, seed 1, Mulberry32,
report task order and linearly interpolated percentiles. Each draw keeps both
configurations and all repeats of a task together, then recomputes the ratio of
pooled cost per success. There are only ten task pairs. Run
`node bench-results/compare.mjs` offline for the totals and intervals; see
[method, exact commands and provenance](bench-results/README.md#check-the-numbers).

### Results by model

Only one model has been measured so far. Keep different models and methods separate.

| Model               | Evidence                                                        |
| ------------------- | --------------------------------------------------------------- |
| `claude-sonnet-5-5` | Earlier pilot/adaptive runs and the three cold-cache runs above |
| Codex               | Unmeasured; no benchmark report yet                             |

### What changed between the runs

The pilot sent a fixed 4,000-token pack, with a 64-character recovery handle on every item, on every turn, and the agent never recovered anything. PR #60 changed three things:

- **Adaptive budget.** The pack is sized from the candidates, one token in twenty, between 1,000 and 4,000 tokens.
- **No handles.** The Claude pack lists omitted files by path and `recover` takes a path, so the first message dropped from about 18 KB to about 5 KB.
- **Noop.** When a pack would not pay, for example when the task names every file it needs, Cortex sends exactly what the baseline sends. No attempt in the adaptive run was a noop, because every task packs.

Bench numbers from before and after PR #60 are not comparable, because the prompt Cortex sends changed. `--context-budget 4000` reproduces the old setup.

### Limitations

- **Most of the -11% comes from prompt caching across repeats.** The three repeats of each task ran back to back, within the five-minute cache lifetime, so repeats 2 and 3 read the first prompt from cache. Cortex's pack makes that prompt larger, so it gains more from the cache. Split by repeat, Cortex was 1.3% cheaper on the first, cold repeat (95% CI -6.0% to +3.7%, no real difference) and 17.6% cheaper on repeats 2 and 3. Read the cold figure as the honest one for this historical run. New comparisons default to `--cold-cache`, isolating task-content caches between attempts; the pilot and earlier adaptive run predate that default. The fully cold runs above still have intervals crossing zero.
- The tasks are small, 6,000 to 15,000 tokens of repository each, with 10 to 50 attempts per side across the published runs.
- Runs vary. The baseline cost per success was $0.0247 in the pilot and $0.0202 in the adaptive run for the same configuration, a swing larger than the effect measured. The pilot had one attempt per task and the adaptive run three, so the two are not a like-for-like pair, but the gap is a fair guide to the noise.
- Input tokens went up by 5.5% in the adaptive run. The saving comes from fewer output tokens and shorter wall time, not from sending less.
- One model: `claude-sonnet-5-5`. Other models have other prices and may explore differently.
- The hidden checks are not sandboxed; see [issue #58](https://github.com/singhharsh1708/cortex/issues/58). Each check runs from a private copy of the workspace, but a task set is trusted code.
- The large-repository test is still to come. These tasks were chosen so context selection matters, but their repositories are small.

### How it is tested

`npm test` runs tests across the core, CLI, MCP, graph and bench packages, including documentation links and benchmark report loading. CI runs lint, format check, typecheck and build as well. The bench tests use mocked API clients, so they spend nothing. The security tests cover the secret filter, the workspace boundary, the untrusted-evidence envelope that wraps MCP results, and the isolation of task checks; the [threat model](docs/threat-model.md) maps each threat to its defence and test.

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

## Agent integrations

Run setup in the project root after building and putting `cortex` and
`cortex-mcp` on your `PATH` (see the linked integration pages).

| Client             | Setup                                                       | Guide                                                               |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------- |
| Claude Code        | `cortex setup claude-code`                                  | [Project setup](docs/integrations/claude-code.md)                   |
| Codex CLI          | `cortex setup codex`                                        | [Codex](docs/integrations/codex.md)                                 |
| Cursor             | `cortex setup cursor`                                       | [Cursor](docs/integrations/cursor.md)                               |
| Any MCP client     | `cortex setup generic`                                      | [Generic MCP](docs/integrations/generic.md)                         |
| Claude Code plugin | `claude plugin install --scope project cortex@cortex-local` | [Marketplace installation](docs/integrations/claude-code-plugin.md) |

The file-writing setup commands merge existing configuration, back it up,
refuse symbolic links and malformed config, and support `--remove`. Repeated
setup or removal writes nothing. Generic setup prints JSON without writing files.

### Claude Code

`cortex setup claude-code` registers `cortex-mcp` in the project's `.mcp.json`
and adds a Cortex skill. `--hooks` also adds hooks that store Bash output as
evidence and, when a task is set, keep Claude from stopping once while that task
is not verified. `--remove` undoes it. See
[Claude Code integration](docs/integrations/claude-code.md).
