# Benchmark results

Raw reports from seven real-model runs (five Claude, two Codex) of `agenthead-bench` on 2026-12-05, and two routed team vs single runs on 2026-12-06 (Codex and Claude). The
JSON files are the evidence. The Markdown files are the same data as the tables
`agenthead-bench` prints. The summary is in the
[root README](../README.md#benchmarks); the full tables, including per task, are
on the [benchmarks page](../docs/benchmarks.md).

AgentHead was named Cortex when these runs were made, and the tool was
`cortex-bench`. The saved files are unchanged, so they still name the AgentHead
arm `cortex` (`summary.cortex`, `tasks[].cortex`, `attempts[].configuration`),
and the Markdown tables label it `cortex`. `compare.mjs` reads that name as
`agenthead`. The commands below use the current binary name.

| Run      | Files                                                                                | Commit                                                                                             | Command                                                                               | Spend |
| -------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- | ----- |
| Pilot    | [`pilot.json`](2026-12-05/pilot.json), [`pilot.md`](2026-12-05/pilot.md)             | `278bbc4ab3d79b7f65c3f45a6180d27bd0cdced3`, merge of PR #57, the commit before PR #60              | `agenthead-bench run --agent claude --repeats 1 --budget-usd 5 --context-budget 4000` | $0.62 |
| Adaptive | [`adaptive.json`](2026-12-05/adaptive.json), [`adaptive.md`](2026-12-05/adaptive.md) | `901b6f8bbac5e6dc5f0ef010c820465253c87e14`, merge of PR #60, with the adaptive pack as the default | `agenthead-bench run --agent claude --repeats 3 --budget-usd 5`                       | $1.15 |

The two earlier runs used the model `claude-sonnet-5-5`, the ten tasks in
`packages/bench/tasks/coding`, and the default per-attempt cap of 1 USD. The
spend is the run total in each report: $0.6237329 for the pilot and $1.1466611
for the adaptive run, both under the $5 cap. The reports were written by the
runs themselves and have not been edited. They hold no credentials and no local
paths.

## Cold-cache runs

All three ran on **2026-12-05**, using **`claude-sonnet-5-5`** at
**`9396e3a1562c5b8719b70b7fe28156a685e1ac52`**, main after PRs #78 and #84.
The commit and date are run provenance supplied with the reports, rather than
fields in the JSON. The commit is on main.

| Run          | Files                                                                                  | Commit    | Model               | Date       | Spend |
| ------------ | -------------------------------------------------------------------------------------- | --------- | ------------------- | ---------- | ----- |
| cold-default | [JSON](2026-12-05-cold/cold-default.json), [Markdown](2026-12-05-cold/cold-default.md) | `9396e3a` | `claude-sonnet-5-5` | 2026-12-05 | $1.40 |
| cold-loop-3x | [JSON](2026-12-05-cold/cold-loop-3x.json), [Markdown](2026-12-05-cold/cold-loop-3x.md) | `9396e3a` | `claude-sonnet-5-5` | 2026-12-05 | $0.94 |
| cold-loop-5x | [JSON](2026-12-05-cold/cold-loop-5x.json), [Markdown](2026-12-05-cold/cold-loop-5x.md) | `9396e3a` | `claude-sonnet-5-5` | 2026-12-05 | $1.53 |

Exact commands for these settings, from a built checkout of that commit:

```sh
npx agenthead-bench run --agent claude --model claude-sonnet-5-5 --repeats 3 --budget-usd 5 --out cold-default.json > cold-default.md
npx agenthead-bench run --agent claude --model claude-sonnet-5-5 --repeats 3 --budget-usd 5 --stop-on-pass --edit-tool --out cold-loop-3x.json > cold-loop-3x.md
npx agenthead-bench run --agent claude --model claude-sonnet-5-5 --repeats 5 --budget-usd 5 --stop-on-pass --edit-tool --out cold-loop-5x.json > cold-loop-5x.md
```

`config` in each JSON records `coldCache: true` (the default since #78),
`contextBudget: "adaptive"`, `budget: 1`, `runBudget: 5`, and
`prefixCache: false`. The loop reports set both `stopOnPass` and `editTool` to
true; the default report sets both to false. The flags apply to baseline and
AgentHead. Target-first selection is part of the recorded code commit (#84), not
a report field or a separate command flag. Cold task content prevents sharing
its cache across attempts; conversation caching still works within an attempt.

Unrounded spend, the sum of both sides' `totalCost`, is **$1.4022967**,
**$0.9430614** and **$1.5298074**, respectively. All attempts passed on both
sides: 30/30, 30/30 and 50/50. There were no noops or unreported costs. The raw
reports are kept as generated.

## Codex runs

Both ran on **2026-12-05** with the Codex CLI 0.166.0 as the agent, model
**`gpt-6.1-sol`** at **medium** reasoning effort, cold task content, built at
**`47f468aa07f7c44c32e6525120be11114c6912ec`** (main after PR #87, the Codex
adapter). Codex ran on a subscription login, so there is no per-call bill: cost
is an **API-equivalent estimate** from [`prices/codex-gpt-6.1-sol.json`](prices/codex-gpt-6.1-sol.json)
($2 input, $0.10 cached input, $10 output per million tokens, an assumed table based on
third-party reports of `gpt-6.1-sol` pricing, not an official quote), and the reports record `costBasis: "estimated"`.

| Run         | Files                                                                                  | Repeats | Successes      | Est. cost/success | 95% task-paired CI | Wall time |
| ----------- | -------------------------------------------------------------------------------------- | ------- | -------------- | ----------------- | ------------------ | --------- |
| codex-pilot | [JSON](2026-12-05-codex/codex-pilot.json), [Markdown](2026-12-05-codex/codex-pilot.md) | 1       | 10/10 vs 10/10 | -14.3%            | -30.2% to +5.0%    | +32.1%    |
| codex-3x    | [JSON](2026-12-05-codex/codex-3x.json), [Markdown](2026-12-05-codex/codex-3x.md)       | 3       | 30/30 vs 30/30 | -5.9%             | -19.6% to +11.6%   | -3.4%     |

The 3-repeat run supersedes the pilot. Its cost interval crosses zero, the same
picture as the Claude cold runs; the pilot's wall-time slowdown did not hold up.

```sh
npm run bench -- run --agent codex --model gpt-6.1-sol --effort medium --pricing bench-results/prices/codex-gpt-6.1-sol.json --repeats 1 --max-attempts 40 --attempt-timeout 600 --out codex-pilot.json > codex-pilot.md
npm run bench -- run --agent codex --model gpt-6.1-sol --effort medium --pricing bench-results/prices/codex-gpt-6.1-sol.json --repeats 3 --max-attempts 80 --attempt-timeout 600 --out codex-3x.json > codex-3x.md
```

## Routed team vs single run (Codex)

Run on **2026-12-06** with the Codex CLI as the agent, ten bundled coding tasks
(`packages/bench/tasks/coding`), 1 repeat, cold task content, both context
configurations. The two reports have one attempt per task and configuration, 20
each, 40 in total; every attempt passed its hidden check. The commit the run
was built from is not recorded with the shards, so none is claimed here.

| File                                                                                             | Contents                                                                                          |
| ------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| [`team.json`](2026-12-06-routed/team.json), [`.md`](2026-12-06-routed/team.md)                   | `--agent team`: plan `gpt-6.1-sol` low, implement `gpt-6.1-sol` high, verify `gpt-6.2-astra` high |
| [`single.json`](2026-12-06-routed/single.json), [`.md`](2026-12-06-routed/single.md)             | `--agent single`: `gpt-6.2-astra` high for every role, verified by a separate fresh call          |
| [`comparison.json`](2026-12-06-routed/comparison.json), [`.md`](2026-12-06-routed/comparison.md) | `agenthead-bench compare` of the two reports, side by side per task                               |
| [`team-vs-single.mjs`](2026-12-06-routed/team-vs-single.mjs)                                     | Recomputes the team vs single figures below from the two reports                                  |

Routing is [`routing/team.json`](routing/team.json) and
[`routing/single.json`](routing/single.json). Costs are API-equivalent
estimates from the per-model rates saved in each report's `config.pricing`
($2 / $0.10 cached / $10 per million tokens for `gpt-6.1-sol`, $8 / $0.40 / $40
for `gpt-6.2-astra`), not invoices; `costBasis` is `"estimated"`. Estimated run
totals: team $12.25, single $19.75.

| Context   | Team $/success | Single $/success | Team vs single | 95% task-paired CI | Team wall time |
| --------- | -------------- | ---------------- | -------------- | ------------------ | -------------- |
| baseline  | 0.6342         | 0.9971           | -36.4%         | -46.1% to -22.7%   | +58.9%         |
| AgentHead | 0.5910         | 0.9776           | -39.5%         | -58.0% to -20.4%   | +36.0%         |

Within each report, AgentHead against baseline (`node bench-results/compare.mjs
bench-results/2026-12-06-routed/team.json
bench-results/2026-12-06-routed/single.json`): team -6.8%
(-30.2% to +14.4%), single -2.0% (-10.3% to +10.4%). Both cross zero. The
conductor recorded no verifier downgrades in any attempt (no `downgradeReason`
anywhere in the reports). Team wall time is longer. It also took more fix rounds than single, 6 and 5
(baseline and AgentHead context) against 4 and 4, which the data alone does not
explain.

The team vs single intervals use the same bootstrap as above, with team as the
treated side and the single run as the baseline, in the team report's `tasks[]`
order. With ten tasks and one repeat they say little about other task sets.

The reports come from ten shard runs of two tasks each (`team-s0..4`,
`single-s0..4`). Their settings were identical and none stopped early. They were
merged by concatenating `attempts[]` in shard order and rebuilding `summary`,
`groups` and `tasks` with `buildReport` from `packages/bench`; `config` is the
shards' shared config, so `maxAttempts` (8) is the per-shard cap, not the merged
total. Reports were scrubbed of local paths before committing: the Python
venv path under a home directory became `<bench-venv>` and per-user
`/private/var/folders` temporary directories became `<tmp>/`. Scratch paths
that agents chose themselves under `/private/tmp` are left as generated. The
repository's `SecretFilter` found nothing to redact in either file.

## Routed team vs single run (Claude)

Run on **2026-12-06** with Claude Code as the agent for every role, on the same
ten tasks, 1 repeat, cold task content and both context configurations as the
Codex run above. Each report has 20 attempts. The commit the run was built from
is not recorded with the shards, so none is claimed here.

| File                                                                                                           | Contents                                                                                                       |
| -------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| [`team.json`](2026-12-06-routed-claude/team.json), [`.md`](2026-12-06-routed-claude/team.md)                   | `--agent team`: plan `claude-haiku-5-5` low, implement `claude-sonnet-5-5` high, verify `claude-opus-5-5` high |
| [`single.json`](2026-12-06-routed-claude/single.json), [`.md`](2026-12-06-routed-claude/single.md)             | `--agent single`: `claude-opus-5-5` high for every role, verified by a separate fresh call                     |
| [`comparison.json`](2026-12-06-routed-claude/comparison.json), [`.md`](2026-12-06-routed-claude/comparison.md) | `agenthead-bench compare` of the two reports, side by side per task                                            |
| [`team-vs-single.mjs`](2026-12-06-routed-claude/team-vs-single.mjs)                                            | Recomputes the team vs single figures below from the two reports                                               |

Routing is [`routing/claude-team.json`](routing/claude-team.json) and
[`routing/claude-single.json`](routing/claude-single.json). Costs are
API-equivalent estimates from the per-model rates in
[`prices/claude-5-5.json`](prices/claude-5-5.json), saved in each report's
`config.pricing`: Anthropic's public list prices from the
[pricing page](https://platform.claude.com/docs/en/about-claude/pricing), checked
on 2026-12-06 (per million tokens: Haiku 5.5 $0.10 input / $0.125 cache write /
$0.01 cache read / $0.50 output; Sonnet 5.5 $2 / $2.50 / $0.10 / $10; Opus 5.5
$4 / $5 / $0.20 / $20). The table is the up-to-100,000-token tier for Haiku 5.5;
the page charges more for prompts over 100,000 tokens and the reports do not
apply that tier. `costBasis` is `"estimated"`. Estimated run totals: team $10.27,
single $17.20.

| Context   | Team $/success | Single $/success | Team vs single | 95% task-paired CI | Team wall time |
| --------- | -------------- | ---------------- | -------------- | ------------------ | -------------- |
| baseline  | 0.5276         | 1.0233           | -48.4%         | -59.5% to -37.7%   | -13.6%         |
| AgentHead | 0.4998         | 0.9017           | -44.6%         | -52.7% to -31.7%   | -29.0%         |

Successes: team 10/10 and 10/10 (baseline and AgentHead context); single 8/10 and
10/10. The two single failures were baseline-context attempts on
`inventory-reservations` and `rate-limit-refill`, recorded as `agent_error`
(`Conductor failed: No plan agent succeeded: claude-code: plan agent modified
files; an independent review is required`): the conductor rejected the Opus plan
agent for editing files, so no hidden check was run. Cost per success includes
those attempts ($0.51 of the single baseline's $8.19), and they ended early, which
shortens the single baseline's wall time. Over the eight tasks where both sides
passed in baseline context, the team is -44.5% against single, so the headline
saving does not rest on them. Mean wall time per attempt: team 2.58 min
(baseline) and 2.25 min (AgentHead), single 2.99 and 3.16 min.

Within each report, AgentHead against baseline (`node bench-results/compare.mjs
bench-results/2026-12-06-routed-claude/team.json
bench-results/2026-12-06-routed-claude/single.json`): team -5.3%
(-21.9% to +10.9%), single -11.9% (-33.4% to +10.0%). Both cross zero. The
conductor recorded no verifier downgrades in any attempt. Fix rounds were 1 and 1
for the team (baseline and AgentHead context) and 0 and 2 for single.

The intervals use the same method as the Codex run: team as the treated side, in
the team report's `tasks[]` order, 20,000 resamples, seed 1. With ten tasks and
one repeat they say little about other task sets, and the team's cheaper planning
and implementation models are not separated from routing itself.

The reports come from ten shard runs of two tasks each (`team-s0..4`,
`single-s0..4`) with identical settings, none stopped early. They were merged the
same way as the Codex reports (concatenate `attempts[]` in shard order, rebuild
`summary`, `groups` and `tasks` with `buildReport`; `maxAttempts` (8) is the
per-shard cap), and `comparison.json` comes from `buildRoutedComparison`. Reports
were scrubbed of local paths before committing: per-user `/var/folders` temporary
directories became `<tmp>/`. Scratch paths that agents chose themselves under
`/private/tmp` are left as generated, with the session directory already shown
as `[REDACTED:high-entropy]` by the bench's own secret filter. The repository's
`SecretFilter` found nothing further to redact in either file.

## Reproduce

Needs Node 22, Python 3 for the Python checks, and an Anthropic API key. These
commands call a real model and spend money.

```sh
export ANTHROPIC_API_KEY=...
git checkout 278bbc4ab3d79b7f65c3f45a6180d27bd0cdced3
npm ci && npm run build
npx agenthead-bench run --agent claude --repeats 1 --budget-usd 5 --context-budget 4000 --out pilot.json > pilot.md

git checkout 901b6f8bbac5e6dc5f0ef010c820465253c87e14
npm ci && npm run build
npx agenthead-bench run --agent claude --repeats 3 --budget-usd 5 --out adaptive.json > adaptive.md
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

It defaults to all seven reports; paths can also be supplied explicitly. The
script also prints intervals for the pilot and adaptive runs. The adaptive
interval (-20.1% to -1.9%) is inflated by warm caching across repeats and is not
a cold-start result. It
recomputes totals from `attempts[]`, checks them against `summary` and `tasks[]`,
and prints config, successes, spend, cost per success, wall time, token changes,
recoveries, noops, tasks cheaper and each task's cost per success.

The **95% task-paired bootstrap** draws ten tasks with replacement, preserving
both configurations and all repeats/failures for each task. Each resample
computes `(AgentHead total cost / AgentHead successes) / (baseline total cost /
baseline successes) - 1`. It does not average task percentages or treat repeats
as independent tasks. It uses **20,000 resamples**, a **Mulberry32 PRNG reset to
seed 1 for each report**, the JSON's `tasks[]` order, and the 2.5th/97.5th
percentiles with linear interpolation at `(n - 1) * p` (type 7). A resample
with undefined cost per success makes the interval unavailable; it is never
silently dropped. No dependencies or network access are needed.

| Source JSON                                            | Cost/success change | Recomputed 95% CI |
| ------------------------------------------------------ | ------------------- | ----------------- |
| [cold-default.json](2026-12-05-cold/cold-default.json) | -4.0%               | -10.9% to +3.9%   |
| [cold-loop-3x.json](2026-12-05-cold/cold-loop-3x.json) | -15.9%              | -31.2% to +1.0%   |
| [cold-loop-5x.json](2026-12-05-cold/cold-loop-5x.json) | -7.3%               | -15.7% to +2.4%   |

Bootstrap endpoints depend on the PRNG and task order as well as the seed.
The published values above are the script's recomputed values; all three
intervals still cross zero.

Sources for every reported metric are the linked JSON's `config` (model, repeats,
flags and caps), `summary.baseline`/`summary.cortex` (checked totals and cost per
success), `tasks[].baseline`/`tasks[].cortex` (task pairing and cheaper-task
counts), and the underlying `attempts[]` (cost, passed, token counts, recoveries,
noops and elapsed milliseconds). Percent changes are `(AgentHead / baseline - 1) *
100`; spend adds both configurations. The CI is derived by the method above.
Commit/date provenance comes from the run inventory, as described above.

## Local models

[`routing/local-team.json`](routing/local-team.json) has a local Qwen model plan
and implement through Codex and Ollama, with a cloud Claude model verifying.
[`routing/local-single.json`](routing/local-single.json) runs every role on the
local model (`--agent single`, self-verification). Both use
[`prices/local-qwen3.8.json`](prices/local-qwen3.8.json): a local model's own
rates are zero, and its `reference` rate (here the `claude-sonnet-5-5` list
price, copied from [`prices/claude-5-5.json`](prices/claude-5-5.json)) prices
its tokens as an "equivalent cloud cost". Reports show cloud spend, local spend
(always 0) and that equivalent apart. The benchmark refuses a local model whose
pricing entry is not zero-rated with a reference rate. See
[Local models](../docs/local-models.md).

```sh
npm run bench -- run --agent team --routing bench-results/routing/local-team.json --pricing bench-results/prices/local-qwen3.8.json ...
```
