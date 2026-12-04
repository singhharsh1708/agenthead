# Benchmark results

Raw reports from the two real-model runs of `cortex-bench` on 2026-12-05. The
JSON files are the evidence. The Markdown files are the same data as the tables
`cortex-bench` prints. The summary and the per-task table are in the
[root README](../README.md#benchmarks).

| Run      | Files                                                                                | Commit                                                                                             | Command                                                                            | Spend |
| -------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ----- |
| Pilot    | [`pilot.json`](2026-12-05/pilot.json), [`pilot.md`](2026-12-05/pilot.md)             | `278bbc4ab3d79b7f65c3f45a6180d27bd0cdced3`, merge of PR #57, the commit before PR #60              | `cortex-bench run --agent claude --repeats 1 --budget-usd 5 --context-budget 4000` | $0.62 |
| Adaptive | [`adaptive.json`](2026-12-05/adaptive.json), [`adaptive.md`](2026-12-05/adaptive.md) | `901b6f8bbac5e6dc5f0ef010c820465253c87e14`, merge of PR #60, with the adaptive pack as the default | `cortex-bench run --agent claude --repeats 3 --budget-usd 5`                       | $1.15 |

Both runs used the model `claude-sonnet-5-5`, the ten tasks in
`packages/bench/tasks/coding`, and the default per-attempt cap of 1 USD. The
spend is the run total in each report: $0.6237329 for the pilot and $1.1466611
for the adaptive run, both under the $5 cap. The reports were written by the
runs themselves and have not been edited. They hold no credentials and no local
paths.

## Reproduce

Needs Node 22, Python 3 for the Python checks, and an Anthropic API key. Both
runs spend real money.

```sh
export ANTHROPIC_API_KEY=...
git checkout 278bbc4ab3d79b7f65c3f45a6180d27bd0cdced3
npm ci && npm run build
npx cortex-bench run --agent claude --repeats 1 --budget-usd 5 --context-budget 4000 --out pilot.json > pilot.md

git checkout 901b6f8bbac5e6dc5f0ef010c820465253c87e14
npm ci && npm run build
npx cortex-bench run --agent claude --repeats 3 --budget-usd 5 --out adaptive.json > adaptive.md
```

Results will not match to the cent: model output varies between runs, which is
the variance the root README lists as a limitation. Prices are the list prices
built into the code as of 2026-12-04; see
[Running Claude](../packages/bench/README.md#running-claude).

## Check the numbers

`compare.mjs` recomputes every figure quoted in the root README from the JSON:

```sh
node bench-results/compare.mjs
```

It prints, for each run, the totals, cost per success, wall time, token
changes, recoveries and the per-task table.
