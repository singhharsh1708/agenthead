---
title: Benchmarks
nav_order: 18
---

# Benchmarks

Does Cortex lower what a coding agent spends to get a task done? The primary
metric is **cost per success**: total cost of all attempts, including failures,
divided by successful attempts, separately for baseline and Cortex. Read success
counts, token totals, wall time and recoveries alongside it.

**Most of the adaptive run's -11% comes from prompt caching across repeats.**
Repeats 2 and 3 reused the first prompt within the five-minute cache lifetime.
Cortex's larger first prompt gains more from that cache. First cold attempts were
only 1.3% cheaper (95% CI -6.0% to +3.7%, no significant difference), compared
with 17.6% cheaper on repeats 2 and 3. Treat the cold figure as the honest one
until every attempt starts cold. These figures describe the 2026-12-05 adaptive
run, not a general saving or a claim about future models.

## Method for the 2026-12-05 runs

- Ten small coding tasks, five TypeScript and five Python, each with a hidden
  offline check. The model sees only pass/fail through `run_check`.
- Same system prompt, model (`claude-sonnet-5-5`), file tools, 30-turn limit and
  prompt caching on both sides. The agent uses `list_files`, `read_file`,
  `write_file` and `run_check`.
- Baseline starts with the prompt and explores with file tools. Cortex also gets
  a context pack and a benchmark-specific `recover` tool for compressed/omitted
  paths. On a noop it receives exactly baseline's input and tools.
- Every attempt gets a fresh fixture workspace and evidence store. Fresh files
  do not imply a cold model prompt cache. Attempts include their check time.
- Both recorded runs had a $5 whole-run cap and $1 per-attempt cap. Usage-based
  costs include cache reads and writes at the harness's recorded prices. No
  model call starts that could exceed the remaining budget.

The [harness documentation](https://github.com/singhharsh1708/cortex/blob/main/packages/bench/README.md)
defines report fields, pricing, adapters and checks. API list prices in these
reports were recorded on 2026-12-04; they are not a current price quotation.

## Results by model

Each model gets its own run table; different pack methods remain separate rows.
As reports are committed under `bench-results/YYYY-MM-DD/*.json`, the table
loader discovers them at the site's build revision. It reads each report's
`config.model`, `summary` and `tasks` directly. Additional model tables appear
when runs exist; no results are implied for unmeasured models.

On github.com the live loader does not run, so see the historical snapshot below.

<p id="benchmark-status" role="status">Historical snapshot: the two runs below are from 2026-12-05. Loading committed reports from GitHub…</p>

<div id="benchmark-results" data-repository="{{ site.repository | escape }}" data-revision="{{ site.github.build_revision | default: 'main' | escape }}" markdown="1">

### claude-sonnet-5-5

Historical snapshot from both raw JSON reports. Costs are USD. Changes are Cortex
against baseline; negative means less cost/time/tokens. All attempts passed.

| Run                           | Attempts per side | Success baseline / Cortex | Baseline cost/success | Cortex cost/success | Change | Total spend |
| ----------------------------- | ----------------- | ------------------------- | --------------------- | ------------------- | ------ | ----------- |
| 2026-12-05 pilot, fixed 4,000 | 10                | 10/10 / 10/10             | $0.0247               | $0.0377             | +52.6% | $0.6237     |
| 2026-12-05 adaptive           | 30                | 30/30 / 30/30             | $0.0202               | $0.0180             | -11.1% | $1.1467     |

| Run      | Wall time | Input tokens | Output tokens | Cortex recoveries | Cortex noops |
| -------- | --------- | ------------ | ------------- | ----------------- | ------------ |
| Pilot    | -21.2%    | +98.6%       | -19.2%        | 0                 | 0            |
| Adaptive | -21.1%    | +5.5%        | -15.8%        | 21                | 0            |

#### Adaptive per task

Three attempts per side; cost per success in USD.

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

</div>

<noscript><p>JavaScript is disabled. The historical snapshot remains available; use the raw results for newer runs.</p></noscript>
<script type="module" src="{{ '/assets/benchmarks.js' | relative_url }}"></script>

## Raw results and reproduction

The JSON reports are the evidence; the companion Markdown files are the tables
printed by the harness. The loader above uses GitHub's public tree API and raw
files without a token. If it is unavailable or rate-limited, the labelled
historical snapshot remains. Browse [all raw results](https://github.com/singhharsh1708/cortex/tree/main/bench-results)
for the current repository contents.

| Run                  | Raw JSON                                                                                                   | Markdown                                                                                               | Code commit                                                | Settings                            |
| -------------------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ----------------------------------- |
| Pilot, 2026-12-05    | [pilot.json](https://github.com/singhharsh1708/cortex/blob/main/bench-results/2026-12-05/pilot.json)       | [pilot.md](https://github.com/singhharsh1708/cortex/blob/main/bench-results/2026-12-05/pilot.md)       | `278bbc4ab3d79b7f65c3f45a6180d27bd0cdced3` (before PR #60) | `--repeats 1 --context-budget 4000` |
| Adaptive, 2026-12-05 | [adaptive.json](https://github.com/singhharsh1708/cortex/blob/main/bench-results/2026-12-05/adaptive.json) | [adaptive.md](https://github.com/singhharsh1708/cortex/blob/main/bench-results/2026-12-05/adaptive.md) | `901b6f8bbac5e6dc5f0ef010c820465253c87e14` (after PR #60)  | `--repeats 3`                       |

The pilot sent fixed 4,000-token packs and long recovery handles; it lost on all
ten tasks with no recoveries. PR #60 introduced adaptive budgets, path-based
benchmark recovery and noops. The adaptive run was cheaper on eight tasks and
more expensive on two. Every coding task packed, so it measured no noops.
The prompts changed and repeat counts differ: the runs are not a like-for-like
before/after comparison. `--context-budget 4000` restores a fixed budget, but
only the pilot's code commit reproduces its full prompt format.

From a built checkout of the corresponding commit, these commands reproduce the
settings. They require Python 3 and `ANTHROPIC_API_KEY`, **call a real model and
spend money**. Results vary:

```sh
npx cortex-bench run --agent claude --repeats 1 --budget-usd 5 --context-budget 4000 --out pilot.json > pilot.md
npx cortex-bench run --agent claude --repeats 3 --budget-usd 5 --out adaptive.json > adaptive.md
```

To recompute the published figures offline, with no model calls:

```sh
node bench-results/compare.mjs
```

## Limitations

- **Caching across repeats explains most of the -11%.** The cold-repeat
  confidence interval crosses zero; these results do not establish a cold-start
  cost benefit.
- Ten small repositories, roughly 6,000–15,000 tokens each; the adaptive run has
  only 30 attempts per side. Large-repository testing is still to come.
- Baseline cost per success moved from $0.0247 to $0.0202 between runs, a swing
  larger than the claimed effect. Runs vary, and the pilot's one repeat versus
  the adaptive run's three further limits comparison.
- Adaptive input tokens **increased 5.5%**. Lower output tokens and shorter wall
  time accompany the saving; it did not come from sending less input.
- The two 2026-12-05 runs measure only one model. Other models have different
  prices and exploration behavior. Keep future per-model and per-method rows separate.
- Hidden checks are not sandboxed ([issue #58](https://github.com/singhharsh1708/cortex/issues/58)).
  They run trusted task code from private copies with the user's access. See
  [security](security.md).
- Fake-agent dry runs test the harness, not real-agent effectiveness. A budget
  stop, failure or unreported API usage must remain visible in future reports.
