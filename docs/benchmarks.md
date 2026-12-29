---
title: Benchmarks
nav_order: 22
# The live loader replaces the snapshot headings, so list h2s only.
toc_levels: 2
---

# Benchmarks

The benchmark harness is source-only and not in the npm packages, so this page
follows `main`; the SWE-bench harness and several flags below are newer than
v0.3.0.

Does AgentHead lower what a coding agent spends to get a task done? The primary
metric is **cost per success**: total cost of all attempts, including failures,
divided by successful attempts, separately for baseline and AgentHead. Read success
counts, token totals, wall time and recoveries alongside it.

**So far, no.** On 20 SWE-bench Verified issues, AgentHead packs raised cost per
resolved task by 60.1% and resolved no more issues
([results](#results-on-20-instances)). In the cold-cache runs on ten small tasks they lowered the
estimate, but every interval crosses zero.

**Most of the adaptive run's -11% comes from prompt caching across repeats.**
Repeats 2 and 3 reused the first prompt within the five-minute cache lifetime.
AgentHead's larger first prompt gains more from that cache. First cold attempts were
only 1.3% cheaper (95% CI -6.0% to +3.7%, no significant difference), compared
with 17.6% cheaper on repeats 2 and 3. Read these historical figures separately from the fully cold runs below.
They describe the earlier 2026-12-05 adaptive run, not a general saving or a
claim about future models.

## Plan retrieval comparison (Unreleased)

Team and single runs accept `--repack-after-plan --repack-iterations 1`.
This is **off by default and unmeasured**. Only the AgentHead arm changes:
the benchmark builds the identical initial pack first, then indexes its fixture
locally after planning and re-packs task plus plan at the initial budget. The baseline arm stays unchanged.
`--repack-iterations N` repeats retrieval over the same plan, with no extra model
calls. The initial pack remains in `attempt.pack`; the implementer's refreshed
pack is recorded in `attempt.conductor.implementationPack`, and `repacks` records
resolved/unresolved citations, added/dropped IDs and token counts. Code-like
citations are pinned only within the remaining budget; prose only ranks. Layout
and localization follow the run options. Different context may change billed input.

`attempt.planRecall.oneShot` and `.twoStage` record file/function recall against
grading-only labels at the same budget, and the Markdown report prints both
arms. Fixture solution paths provide file labels automatically; library tasks
may supply `recallGold.files` and optional `recallGold.functions`. Missing labels
show n/a. Labels never enter retrieval or agent prompts. Success and usage
remain those of the executed arm; measuring both packs adds no model calls.

For a controlled one-shot versus two-stage comparison, the source harness
exports `comparePlanRepacking(cases, evaluate)` and `formatRepackReport(rows)`
from `packages/bench/src/repack.ts`. Each case supplies `id`, `repeat`, a saved
`plan`, core `BuildPackOptions`, and grading-only `gold.files` and optional
`gold.functions` (file/name pairs). Both arms use the same task, plan, candidate
pool and budget. The evaluator receives only task, plan and selected pack, and
returns checked `success` and actual `billedTokens`; labels never enter retrieval
or the evaluator input. It may replay saved outcomes or run an implementation
and grade it. Recreate the base workspace for each arm when evaluating edits.

```ts
const rows = await comparePlanRepacking(cases, async (input) => {
  return evaluateImplementation(input); // { success, billedTokens }
});
console.log(formatRepackReport(rows));
```

The report compares gold file/function recall in the sent packs, success,
plan-reference resolve rate and total billed tokens. Supply the same 50 tasks
with repeats 1, 2 and 3 for the proposed study. A win requires at least five
percentage points more recall and no lower success. Offline synthetic tests
exercise this comparison; the paid study has **not** been run and no recall,
success or cost improvement is claimed.

## Routed team against one model

On 2026-12-06 a routed team had a lower estimated cost per success than one
model doing every role, in two separate runs, and **all four 95% intervals
exclude zero**.

- **Codex:** -36.4% with baseline context and -39.5% with AgentHead packs. All
  40 attempts passed, with no verifier downgrades. The team took longer: +59%
  wall time with baseline context and +36% with packs.
- **Claude:** -48.4% with baseline context and -44.6% with AgentHead packs. All
  20 team attempts passed; the single model passed 18 of 20, because in two
  baseline-context attempts the conductor rejected the plan agent for modifying
  files. Those failures count in the single model's cost per success; over the
  eight tasks where both sides passed in that context the saving is -44.5%. The
  team took less wall time: -14% with baseline context and -29% with packs (the
  two failed single attempts ended early, which shortens the single side's
  wall time).

Within each side, AgentHead packs changed cost per success by -6.8% for the
Codex team and -2.0% for the Codex single model, and by -5.3% for the Claude
team (-21.9% to +10.9%) and -11.9% for the Claude single model (-33.4% to
+10.0%). **All four of those intervals cross zero.**

{% include routed-plot.html %}

The Codex team plans with `gpt-6.1-sol` at low effort, implements with it at
high effort and verifies with `gpt-6.2-astra`; the single model,
`gpt-6.2-astra`, does every role and reviews its own work in a fresh call. The
Claude team plans with `claude-haiku-5-5` at low effort, implements with
`claude-sonnet-5-5` and verifies with `claude-opus-5-5`, both at high effort; the
single model, `claude-opus-5-5` at high effort, does every role and reviews its
own work in a fresh call. The saving is mainly the price of the team's cheaper
planning and implementation models: with every call repriced at the single model's rates, the Codex team costs more ($26.71 against $19.75) and the Claude team about the same ($16.90 against $17.20). The runs cover ten small tasks with one repeat
each, and their costs are API-equivalent estimates from the price table saved
in each report, not bills. The Claude prices are Anthropic's public list prices
([pricing page](https://platform.claude.com/docs/en/about-claude/pricing)),
which charge Haiku 5.5 more for prompts over 100,000 tokens; the reports do not
apply that tier. Codex and Claude are separate runs with different models,
prices and outcomes, so their numbers are shown side by side, not pooled. The
Codex team also needed more fix rounds than the single model: 6 and 5 against 4 and 4. The Claude team needed 1 and 1 against 0 and 2. Each pair is baseline then AgentHead context.
The raw reports are under `bench-results/2026-12-06-routed/` (Codex) and
`bench-results/2026-12-06-routed-claude/` (Claude); each folder has a
`team-vs-single.mjs` that recomputes its figures offline. The
[method section](#routed-team-vs-single-model-method) describes the harness.

Where AgentHead adds cost or shows no benefit, with each number and its report,
is collected on [Where AgentHead loses](where-agenthead-loses.md).

## Method for the 2026-12-05 runs

- Ten small coding tasks, five TypeScript and five Python, each with a hidden
  offline check. Claude sees only pass/fail through `run_check`; Codex gets no
  check tool or check output.
- Claude runs: same system prompt, model (`claude-sonnet-5-5`), file tools,
  30-turn limit and prompt caching on both sides. The agent uses `list_files`,
  `read_file`, `write_file` and `run_check`.
- Codex runs: the Codex CLI (`gpt-6.1-sol`, medium effort) with its native
  tools on both sides. AgentHead gets the same context pack in the prompt, and
  Codex reaches AgentHead's MCP server, whose `recover` takes a path or handle.
  Neither Codex run used stop-on-pass.
  See the [harness documentation](https://github.com/singhharsh1708/agenthead/blob/main/packages/bench/README.md).
- Baseline starts with the prompt and explores with its tools. AgentHead also gets
  a context pack; in the Claude runs it also gets a benchmark-specific `recover`
  tool for compressed or omitted paths. On a noop it receives baseline's input
  (Codex still registers the MCP server).
- Every attempt gets a fresh fixture workspace and evidence store. Fresh files
  do not imply a cold model prompt cache. Attempts include their check time.
- The Claude runs had a $5 whole-run cap and $1 per-attempt cap. Usage-based
  costs include cache reads and writes at the harness's recorded prices. No
  model call starts that could exceed the remaining budget.
- The Codex runs ran on a subscription login with no USD cap. Their dollar
  figures are API-equivalent estimates from an assumed price table, labelled
  "estimated USD" in the tables below; they are not bills.

The [harness documentation](https://github.com/singhharsh1708/agenthead/blob/main/packages/bench/README.md)
defines report fields, pricing, adapters and checks. Claude API list prices in these
reports were recorded on 2026-12-04; they are not a current price quotation.

## Cold-cache runs

AgentHead was cheaper in all three cold runs (-4% to -16%) and consistently faster
(-22% to -37% wall time), but the cost difference is not statistically significant
at 30 to 50 attempts per side. **Every cold-run 95% interval crosses
zero, and the saving did not appear on [SWE-bench Verified](#results-on-20-instances).**

{% include interval-plot.html %}

{% include bench-notes.html %}

All ran on 2026-12-05 with `claude-sonnet-5-5` at
`9396e3a1562c5b8719b70b7fe28156a685e1ac52` (main after PRs #78 and #84): cold
task-content caches (the default since #78), target-first packs (#84), adaptive
context budgets, a $5 run cap and a $1 per-attempt cap. Conversation caching
within an attempt remains enabled; `prefixCache` is false in all three JSONs.

Changes are AgentHead against baseline; cost per success is USD. Each linked JSON
is the source for its row. Totals are recomputed from `attempts[]` and checked
against `summary`; task counts use `tasks[]`.

| Run / raw JSON                                                                                                        | Repeats | Success, baseline / AgentHead | Cost/success, baseline | Cost/success, AgentHead | Cost change | 95% task-paired CI | Spend |
| --------------------------------------------------------------------------------------------------------------------- | ------- | ----------------------------- | ---------------------- | ----------------------- | ----------- | ------------------ | ----- |
| [cold-default](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-default.json) | 3       | 30/30 vs 30/30                | $0.0238                | $0.0229                 | -4.0%       | -10.9% to +3.9%    | $1.40 |
| [cold-loop-3x](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-3x.json) | 3       | 30/30 vs 30/30                | $0.0171                | $0.0144                 | -15.9%      | -31.2% to +1.0%    | $0.94 |
| [cold-loop-5x](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-5x.json) | 5       | 50/50 vs 50/50                | $0.0159                | $0.0147                 | -7.3%       | -15.7% to +2.4%    | $1.53 |

| Run / raw JSON                                                                                                        | Wall time | Output tokens | Input tokens | AgentHead recoveries | Tasks cheaper |
| --------------------------------------------------------------------------------------------------------------------- | --------- | ------------- | ------------ | -------------------- | ------------- |
| [cold-default](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-default.json) | -21.8%    | -11.9%        | -6.2%        | 33                   | 6/10          |
| [cold-loop-3x](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-3x.json) | -36.5%    | -21.7%        | -35.6%       | 29                   | 7/10          |
| [cold-loop-5x](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-5x.json) | -33.0%    | -19.1%        | -25.3%       | 53                   | 8/10          |

{% include cost-time-figure.html %}

The loop runs add `--stop-on-pass --edit-tool` to **both configurations**. They
reduce work on both sides: both have lower cost per success, and lower output and wall time per attempt,
than in `cold-default`. These separate runs do not isolate the flag effects from
run variance, and the improvement is not solely an AgentHead change.

The intervals use 20,000 task-paired bootstrap resamples, seed 1, Mulberry32,
report task order and linearly interpolated percentiles. Each draw keeps both
configurations and all repeats of a task together, then recomputes the ratio of
pooled cost per success. There are only ten task pairs. Run
`node bench-results/compare.mjs` offline for the totals and intervals; see
[method, exact commands and provenance](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/README.md#check-the-numbers).

## Results by model

Each model gets its own run table; different pack methods remain separate rows.
As reports are committed under `bench-results/YYYY-MM-DD/*.json` or
`bench-results/YYYY-MM-DD-suffix/*.json`, the table
loader discovers them at the site's build revision. It reads each report's
`config.model`, `summary` and `tasks` directly. Additional model tables appear
when runs exist; no results are implied for unmeasured models.

Two agents have been measured so far:

| Model               | Evidence                                                                                                                                                                                                                  |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `claude-sonnet-5-5` | Earlier pilot/adaptive reports and the three cold-cache reports above                                                                                                                                                     |
| Codex `gpt-6.1-sol` | Codex CLI, medium effort, cold, 3 repeats: est. cost/success -5.9% (95% CI -19.6% to +11.6%), wall time -3.4%; see [Codex runs](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/README.md#codex-runs) |

On github.com the live loader does not run, so see the cold tables above and the
earlier-run snapshot below.

<p id="benchmark-status" role="status">Historical snapshot: the earlier runs below and cold-cache runs above are from 2026-12-05. Loading committed reports from GitHub…</p>

<div id="benchmark-results" data-repository="{{ site.repository | escape }}" data-revision="{{ site.github.build_revision | default: 'main' | escape }}" markdown="1">

### claude-sonnet-5-5

Historical snapshot from the two earlier raw JSON reports. Cold-cache results
are above. Costs are USD. Changes are AgentHead
against baseline; negative means less cost/time/tokens. All attempts passed.

| Run                           | Attempts per side | Success baseline / AgentHead | Baseline cost/success | AgentHead cost/success | Change | Total spend |
| ----------------------------- | ----------------- | ---------------------------- | --------------------- | ---------------------- | ------ | ----------- |
| 2026-12-05 pilot, fixed 4,000 | 10                | 10/10 / 10/10                | $0.0247               | $0.0377                | +52.6% | $0.6237     |
| 2026-12-05 adaptive           | 30                | 30/30 / 30/30                | $0.0202               | $0.0180                | -11.1% | $1.1467     |

| Run      | Wall time | Input tokens | Output tokens | AgentHead recoveries | AgentHead noops |
| -------- | --------- | ------------ | ------------- | -------------------- | --------------- |
| Pilot    | -21.2%    | +98.6%       | -19.2%        | 0                    | 0               |
| Adaptive | -21.1%    | +5.5%        | -15.8%        | 21                   | 0               |

#### Adaptive per task

Three attempts per side; cost per success in USD.

| Task                   | Language   | Baseline | AgentHead | Change | AgentHead recoveries |
| ---------------------- | ---------- | -------- | --------- | ------ | -------------------- |
| csv-quoted-fields      | TypeScript | $0.0165  | $0.0141   | -14.1% | 0                    |
| flag-rollout           | TypeScript | $0.0115  | $0.0102   | -11.7% | 0                    |
| invoice-tax            | TypeScript | $0.0276  | $0.0191   | -30.7% | 0                    |
| order-pagination       | TypeScript | $0.0282  | $0.0272   | -3.8%  | 8                    |
| retry-backoff          | TypeScript | $0.0185  | $0.0145   | -21.4% | 0                    |
| inventory-reservations | Python     | $0.0302  | $0.0324   | +7.5%  | 6                    |
| markdown-toc           | Python     | $0.0267  | $0.0200   | -25.0% | 3                    |
| rate-limit-refill      | Python     | $0.0144  | $0.0155   | +7.5%  | 0                    |
| settings-merge         | Python     | $0.0116  | $0.0112   | -3.6%  | 3                    |
| slug-accents           | Python     | $0.0172  | $0.0156   | -9.2%  | 1                    |

</div>

<noscript><p>JavaScript is disabled. The historical snapshot remains available; use the raw results for newer runs.</p></noscript>
<script type="module" src="{{ '/assets/benchmarks.js' | relative_url }}"></script>

## Raw results and reproduction

The two Codex reports and their exact commands are listed under
[Codex runs](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/README.md#codex-runs).

The JSON reports are the evidence; the companion Markdown files are the tables
printed by the harness. The loader above uses GitHub's public tree API and raw
files without a token. If it is unavailable or rate-limited, the labelled
historical snapshot remains. Browse [all raw results](https://github.com/singhharsh1708/agenthead/tree/main/bench-results)
for the current repository contents.

| Run                      | Raw JSON                                                                                                                   | Markdown                                                                                                               | Code commit                                                    | Settings                                 |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------- |
| Pilot, 2026-12-05        | [pilot.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/pilot.json)                    | [pilot.md](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/pilot.md)                    | `278bbc4ab3d79b7f65c3f45a6180d27bd0cdced3` (before PR #60)     | `--repeats 1 --context-budget 4000`      |
| Adaptive, 2026-12-05     | [adaptive.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/adaptive.json)              | [adaptive.md](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/adaptive.md)              | `901b6f8bbac5e6dc5f0ef010c820465253c87e14` (after PR #60)      | `--repeats 3`                            |
| cold-default, 2026-12-05 | [cold-default.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-default.json) | [cold-default.md](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-default.md) | `9396e3a1562c5b8719b70b7fe28156a685e1ac52` (after PRs #78/#84) | `--repeats 3`                            |
| cold-loop-3x, 2026-12-05 | [cold-loop-3x.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-3x.json) | [cold-loop-3x.md](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-3x.md) | `9396e3a1562c5b8719b70b7fe28156a685e1ac52` (after PRs #78/#84) | `--repeats 3 --stop-on-pass --edit-tool` |
| cold-loop-5x, 2026-12-05 | [cold-loop-5x.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-5x.json) | [cold-loop-5x.md](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05-cold/cold-loop-5x.md) | `9396e3a1562c5b8719b70b7fe28156a685e1ac52` (after PRs #78/#84) | `--repeats 5 --stop-on-pass --edit-tool` |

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
npx agenthead-bench run --agent claude --repeats 1 --budget-usd 5 --context-budget 4000 --out pilot.json > pilot.md
npx agenthead-bench run --agent claude --repeats 3 --budget-usd 5 --out adaptive.json > adaptive.md

# At 9396e3a1562c5b8719b70b7fe28156a685e1ac52:
npx agenthead-bench run --agent claude --model claude-sonnet-5-5 --repeats 3 --budget-usd 5 --out cold-default.json > cold-default.md
npx agenthead-bench run --agent claude --model claude-sonnet-5-5 --repeats 3 --budget-usd 5 --stop-on-pass --edit-tool --out cold-loop-3x.json > cold-loop-3x.md
npx agenthead-bench run --agent claude --model claude-sonnet-5-5 --repeats 5 --budget-usd 5 --stop-on-pass --edit-tool --out cold-loop-5x.json > cold-loop-5x.md
```

To recompute the published figures offline, with no model calls:

```sh
node bench-results/compare.mjs
```

## Routed team vs single model: method

The benchmark harness also supports conductor's routed team against a single
strong model. The 2026-12-06 runs above found the team cheaper per success
than the single model (Codex -36.4% with baseline context and -39.5% with
AgentHead packs; Claude -48.4% and -44.6%; all four 95% intervals exclude zero)
on ten small tasks with one repeat, using estimated costs. The Codex team took
longer; the Claude team took less wall time. **This comparison has not been run on
large repositories.** The method uses `packages/bench`'s existing runner, coding
tasks, isolated hidden checks, cold-cache prompts, pricing and reports.

Both `--agent team --routing <file>` and `--agent single --routing <file>`
execute conductor's `runTask`: plan, implement, fresh verification, and up to
two fix rounds. Team uses core's `routeTask` with fixed role preferences and
requires a different agent/model for verification; agent and model names are
compared case-insensitively, so `Codex`/`GPT-6.1-sol` and `codex`/`gpt-6.1-sol`
are the same reviewer. Single maps every role to the same agent/model, compared
the same way. **Single uses self-verification by the same model in a
separate fresh call**, with no resumed implementation conversation. Both
verifiers run in disposable repository copies; their edits are discarded.
Normal conductor runs still require an independent verifier.

The Codex example assignments are
[team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/routing/team.json)
(plan `gpt-6.1-sol` low, implement `gpt-6.1-sol` high, verify `gpt-6.2-astra`
high) and
[single.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/routing/single.json)
(`gpt-6.2-astra` high for every role). Routing JSON contains `plan`, `implement`
and `verify` targets with `agent`, `model` and `effort`. These fixed assignments
have no implicit model fallback. Routing also accepts `agent: "claude-code"`
with Claude models and efforts. The Claude run above used
[claude-team.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/routing/claude-team.json)
and
[claude-single.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/routing/claude-single.json)
with the prices in
[claude-5-5.json](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/prices/claude-5-5.json).
The team file is:

```json
{
  "plan": {
    "agent": "claude-code",
    "model": "claude-haiku-5-5",
    "effort": "low"
  },
  "implement": {
    "agent": "claude-code",
    "model": "claude-sonnet-5-5",
    "effort": "high"
  },
  "verify": {
    "agent": "claude-code",
    "model": "claude-opus-5-5",
    "effort": "high"
  }
}
```

Mixed teams work too: a Claude plan/implementation can use a Codex verifier.
For a Claude single-model control, set all roles to the same Claude agent/model;
verifier effort must remain medium or high. Authenticate the CLIs used by the
route. Codex retains its existing file-backed login with fresh ephemeral
processes and isolated login-only homes for every role. Claude Code retains
native authentication but uses a fresh UUID session per call with session
persistence disabled. User, project and local settings are excluded with
`--setting-sources ""`; strict MCP configuration excludes inherited servers.
Baseline has no MCP servers; AgentHead gets the same pack and recovery store
as the Codex path, including noops. Claude verification uses conductor's
fail-closed sandbox settings and policy probe, falling back to read-only with
Bash denied if the sandbox cannot be confirmed. `--verifier-sandbox off` (or
`AGENTHEAD_BENCH_CI=1`) is the one exception, for a disposable CI runner; see
[Run on GitHub Actions](#run-on-github-actions). Binary overrides are
`AGENTHEAD_BENCH_CLAUDE_BIN`, `AGENTHEAD_BENCH_CODEX_BIN` and
`AGENTHEAD_BENCH_MCP_BIN`; no model SDK or new npm dependency is needed.

The required `--pricing` file must cover every routed model, including Claude
models. Claude's separately reported input, cache-read and cache-creation
tokens are normalized before costing with those rates (`cacheWrite` prices
cache creation). Neither the native CLI's dollar total nor the separate
`--agent claude` API benchmark's built-in prices determine routed costs.

For routed tasks whose hidden check directly invokes Python (`python`, `python3`
or a versioned Python executable, including an absolute venv path), the harness
preflights every selected Python task with `-I -B` before **any attempt** starts,
including non-Python tasks earlier in the selection. It uses the hidden check's
sanitized environment and PATH, validates the interpreter, and also imports
pytest when the check explicitly invokes `-m pytest`. Plain Python scripts,
including the bundled assertion-based hidden checks, do not require pytest at
preflight. Dependencies used indirectly by scripts remain the task author's
responsibility; install pytest if the project's own verification uses it.
A failed preflight exits immediately with a hint to put a venv's bin directory
on PATH or set `AGENTHEAD_BENCH_PYTHON`, without recording a model attempt.

Prepare the toolchain before starting a run; the harness installs nothing:

```sh
python3 -m venv /tmp/agenthead-bench-venv
/tmp/agenthead-bench-venv/bin/python3 -m pip install pytest
export PATH="/tmp/agenthead-bench-venv/bin:$PATH"
# Alternatively, select it for bare Python check commands:
export AGENTHEAD_BENCH_PYTHON=/tmp/agenthead-bench-venv/bin/python3
```

An explicit interpreter path in the task's check argv takes precedence over
`AGENTHEAD_BENCH_PYTHON`. The harness pins hidden scoring to the selected
interpreter, preserving the check's remaining arguments. Temporary `python` and
`python3` launchers on PATH expose that same interpreter and its packages to every
routed role, including disposable verification copies, in both context
configurations. Launchers live outside the workspace and are removed with the
run. Keep shared venvs outside the task set and fixture: hidden-check
environment filtering removes PATH entries pointing into those locations.
Checks invoked through custom shell scripts or other wrappers must arrange
their own matching toolchain. TypeScript and other non-Python checks keep their
existing environment.

Prepare one model-keyed USD-per-million-token price table covering both model
IDs, recording its source and date. From a built checkout with Codex logged
in and `agenthead-mcp` available, the commands below **contact real agents and
consume subscription usage**:

```sh
npm run bench -- run --agent team --routing bench-results/routing/team.json --pricing codex-prices.json --tasks packages/bench/tasks/coding --repeats 3 --cold-cache --out team.json > team.md
npm run bench -- run --agent single --routing bench-results/routing/single.json --pricing codex-prices.json --tasks packages/bench/tasks/coding --repeats 3 --cold-cache --out single.json > single.md
npm run bench -- compare --team team.json --single single.json --out comparison.json > comparison.md
```

Every task/repeat retains both `baseline` (prompt and repository exploration)
and `agenthead` (the same prompt plus its initial pack and recovery MCP server,
including noops). Compare team with single **within the same context
configuration**. Both use identical tasks, permissions, cache settings, checks,
time and token limits and fix-round limits; `compare` checks these settings,
pricing and task/check/fixture content fingerprints. Cold-cache task nonces
are unique per attempt and shared across that attempt's roles/fixes. Static
Codex prefixes may still cache.

Success comes from the existing hidden scoring check, outside the fixture,
on an isolated copy of the final implementation. Hidden checks do not run
between roles and are not shown to any agent. SHIP/BLOCK verdicts remain
separate review outcomes. Per-attempt JSON records per-role total tokens,
per-call input/output/cache/reasoning usage and estimated cost, elapsed time,
fix rounds and verdicts, including failed calls. Costs use each call's model
price; reasoning and cached-input subsets are not double counted. Missing
usage is estimated from visible text and labelled, and may undercount tool
traffic. Subscription costs are **estimated API equivalents, not invoices**.

The comparison shows team and single side by side, overall and per task:
cost per success (all spend including failures divided by successes; `n/a`
without successes), success rate, total/mean wall time, implementation/review
rounds and fix rounds, plus verified successes and cost per verified success
(all spend divided by attempts that passed the hidden check and ended with a
conductor SHIP; with `--repro-command` on a team run, the verifier's repro must
also have failed on base and passed after the change). Wall time covers agent work and final scoring; per-call
timing excludes conductor's snapshot/copy overhead. `checksPassedWhileBlocked`
counts attempts whose hidden scoring check passed while the final conductor
status was `block` or `unverified`, once per attempt. A recovered BLOCK that ends
SHIP is excluded, as are failed hidden checks. This metric preserves the scoring
result while exposing disagreements with review or the executed-check gate. Stopped runs stay labelled
and may have unequal sample counts. Default limits are 100,000 tokens and two
fix rounds per attempt (cache reads are excluded from the token budget), a
1800-second conductor deadline (maximum 3600), and at most
100 attempts per run across both context configurations. The deadline is shared across plan, implement, verify and all fix rounds.
Each role call is also capped at 300 seconds for plan/implement or 900 seconds
for verify, bounded by the remaining attempt deadline, so a stalled call can
fall back before the whole attempt expires.
Native Codex attempts retain their 300-second default and 600-second maximum.
The existing check timeout remains separate. Estimated USD caps stop between attempts and can
overshoot within one. `--stop-on-pass` is rejected for routed runs so scoring
cannot skip verification.

Run the coding suite first. Then repeat the same commands with `--tasks`
pointing to a trusted local task set for a **pinned large repository snapshot**,
with offline dependencies prepared and hidden checks outside the fixture.
Use the same snapshot and tasks on both sides. Record the repository commit,
snapshot preparation, task/check prerequisites and settings; keep those
reports separate from the small coding suite. Fixture tasks download no
repository; checkout tasks can fetch pinned repos as described below. No large-repository run is bundled or implied by this method.

To publish future measurements, commit unedited team, single and comparison
JSON reports and Markdown companions in a dated `bench-results/YYYY-MM-DD-team/`
folder with exact commands, code/repository revisions, pricing provenance and
limitations. The site loader discovers comparison JSON at the published
revision and renders its team/single columns separately from the earlier
per-model studies. Publishing still follows [the docs deployment process](https://github.com/singhharsh1708/agenthead/blob/main/docs/PUBLISHING.md).
See the [harness guide](https://github.com/singhharsh1708/agenthead/blob/main/packages/bench/README.md#routed-team-against-a-single-model)
for flags, accounting and large-repository preparation. Offline tests use
fake adapters only; no real agents or model APIs run in CI.

## Repository tasks and validation

The harness accepts a pinned `repo` in place of `fixture`: `url`, full 40-hex
`baseCommit` and `fixCommit`, optional `treeSha`, nonempty `testPaths`, and a
required `patchSha256` of the test-only diff. Branches and tags are rejected.
No repository benchmark tasks of this kind, or results for them, are bundled yet; the
SWE-bench records are with the [paper](paper.md).

Each run initializes a separate bare repository for each URL/base pair and
fetches only history reachable from `baseCommit`, without tags or other branches.
Materialisation never fetches the fix. Private `0700` caches live under
`--cache-dir` (default `~/.cache/agenthead-bench`), with a randomly named parent
separate from the randomly named temporary workspace parent. Environment
variables naming either private parent, and inherited temporary-directory
variables, are stripped from commands and checks. Attempts copy base files and remove
`.git` before packing, so fix history and new hidden regression tests are not
in the agent workspace. At check time, a fresh `0700` scoring directory under the
cache fetches the fix into a separate repository. A check copy restores tracked
test paths to base and applies the hash-verified test-only diff. The outcome and capped, secret-filtered diagnostics return to the report only;
agents receive only the outcome for tool-requested checks. The scoring directory and all fix objects are deleted
before the next agent step. Scoring is serialized with agent commands and waits
for native agent processes to exit, including turn-boundary checks.
Repo checks support per-task `checkTimeout` up to 1800 seconds.

```sh
npm run bench -- validate --tasks /path/to/repo-tasks --cache-dir /tmp/bench-cache --out validation.json
```

`validate` makes no model calls. For every repo task it requires a failing check
on base plus tests and a passing check on fix plus those tests. It prints a
progress line as each task completes, including invalid tasks, then a final
table with check wall time and diagnostic tails. `--out <file>` also saves JSON,
even when validation fails. It exits nonzero on failures, timeouts or integrity
errors. Fixture tasks are
skipped. Prepare dependencies and validate before spending model usage, and
revalidate after changing pins, tests, checks or the runtime environment.

Both validation and benchmark reports retain the last 4 KiB each of check stdout
and stderr, after credential/secret filtering (`stdoutTail`, `stderrTail`). A cut
first line is discarded to avoid exposing partial secrets; tails can be empty
for long single-line output. Reports include diagnostics for passing checks,
failures and timeouts. Validation records `baseCheck`, `fixCheck` and their total
`checkWallTimeMs`; benchmark attempts record the final `check` and total
`checkWallTimeMs`, including earlier tool-requested checks. Task/group/overall
benchmark metrics sum this wall time. The command timer excludes workspace
copying and cleanup. Hidden diagnostics are never fed to an agent.

Early benchmark termination records the actual stop reason, including preflight,
adapter and interruption errors. A budget message is used only when a budget
actually stops execution; an unspecified stop is labelled as incomplete.

Claude can use local language/build commands with the optional `--run-command`
flag (disabled by default). The tool accepts argv, runs without a shell in the
attempt workspace, and bounds runtime (default 60 seconds, maximum 1800) and
combined output (100,000 bytes). Read-only runs refuse it. A working macOS
`sandbox-exec` profile or Linux `bwrap` confines commands to the writable workspace
and read-only system/runtime paths. Both block network access by default
(`--unshare-net` on Linux). Windows has neither sandbox backend; sandbox-only
tests do not run there. Repo tasks refuse commands when no sandbox works, unless
`--allow-unsandboxed-run-command` explicitly accepts host filesystem and network
access. Attempts record `commandSandbox` as `sandbox-exec`, `bwrap`, or
`none`, also shown in Markdown. Codex uses its native sandbox settings and tools.

The threat model includes parent-directory/cache discovery, reading a cached fix
with `git show`, and absolute-path access to hidden tests. Random private cache
paths reduce discovery, while the command sandbox enforces the filesystem
boundary for processes running as the same user. As in SWE-bench, an agent with
network access could fetch the public upstream fix itself; this is why command
sandboxing blocks the network by default. Native agents and explicitly
unsandboxed commands require equivalent external isolation for that guarantee.
Hidden checks still run trusted task code with the user's access, from disposable
private copies; use a container or VM for untrusted task sets.

Reports show pack evidence tokens and Claude command calls per task and
attempt. Baseline/noop pack tokens are zero; task totals include repeats.
For the manifest, exact patch-hash command, cache lifecycle and limits, see the
[harness repo-task guide](https://github.com/singhharsh1708/agenthead/blob/main/packages/bench/README.md#repository-checkout-tasks).

## Recall at a fixed pack size

Pack quality is capped by whether the gold code reaches the pack. The bench
package has an offline recall utility (`packages/bench/src/recall.ts`) that
takes gold files, and optionally gold functions, and reports:

- **Pack recall:** the share of gold files (and functions) the pack sends, in full or
  as a view, at one fixed budget. `filesFull` counts full text only.
- **Localization recall:** gold files at 1, 3 and 5 and gold functions at 5 and 10
  within [graph localization](graph.md#localization)'s own ranking.

It calls no model and costs nothing. On the ten coding fixtures, with each
solution's files as the gold and a 500-token pack, in
`packages/bench/src/recall.test.ts` (offline, deterministic):

| Arm                             | Gold files in the pack | Gold files in full |
| ------------------------------- | ---------------------: | -----------------: |
| Current ranking                 |                    70% |                30% |
| Ranking with `--localize graph` |                    80% |                30% |

Localization's own file ranking holds the gold file at rank 1 in 40% of tasks,
within the top 3 in 90% and within the top 5 in 100%. Ten tasks, one gold file
each, is a smoke test, not a benchmark: one task is 10 points, and the boost weight
was chosen on these same fixtures, so the gain is in-sample. At 800 tokens or
more the two arms send the same gold files. The fixtures have no gold functions,
so function recall is covered by unit tests only. The research benchmark in the
[tracking issue](https://github.com/singhharsh1708/agenthead/issues/206)
(100 SWE-bench tasks at an 8,000-token pack, then end-to-end resolve rate) has not
been run, so this change does not show that localization raises recall on real
repositories.

## SWE-bench Verified

The bench can run the routed team and single arms on
[SWE-bench Verified](https://www.swebench.com/) (500 real GitHub issues from 12
Python repositories) and grade the patches locally. **Grading uses the official
SWE-bench harness** (`python -m swebench.harness.run_evaluation`, swebench 5.0.2),
unchanged: it builds the instance's Docker image, applies the model patch and the
hidden tests, and says resolved or not. The bench never decides that itself. It
prepares a checkout, runs the arm, collects `git diff` as the patch and reads the
harness's verdict. Agents never see the tests or the gold patch, and no answer is
on disk while they run (see [Leakage controls](#leakage-controls)).

### Results on 20 instances

Run 48026753543, 8 December 2026, at commit `911a526`: 20 instances (seed 3), two
repeats per arm, the routed Claude team (`claude-haiku-5-5` plans,
`claude-sonnet-5-5` implements, `claude-opus-5-5` reviews), with and without
AgentHead packs.

|                                      | Without packs | With packs  |
| ------------------------------------ | ------------- | ----------- |
| Instances, attempts                  | 20, 40        | 19, 38      |
| Resolved                             | 36 of 40      | 36 of 38    |
| Resolved, 38 paired attempts         | 36            | the same 36 |
| Reviewer approved                    | 40 of 40      | 38 of 38    |
| Approved but failed the hidden tests | 4             | 2           |
| Cost per resolved task               | $0.365        | $0.559      |

**Packs raised cost per resolved task by 60.1%** on the 19 instances both arms ran
(95% task-clustered bootstrap interval +35.2% to +89.6%). `sympy__sympy-18763` ran
only without packs and failed twice there, which is the whole difference between
36 of 40 and 36 of 38; identical paired outcomes in a sample this size do not
establish that packs leave the resolve rate unchanged.

Costs are lower bounds, because one-hour cache writes were priced at the
five-minute rate. The run did not record the split, and across every possible split
the increase lies between +32.1% and +110.6%. The conductor's own required checks,
the strict ledger and other later changes were not on in this run and have not been
measured. The [paper](paper.md) has the full tables, the per-attempt records and
the script that recomputes them.

The dataset is `SWE-bench/SWE-bench_Verified`. The older
`princeton-nlp/SWE-bench_Verified` copy has the same 500 instances but lacks the
image, eval script and log parser columns that swebench 5.x grades from.

### Setup

- Docker with enough room (see the estimates below) and `uv`. On macOS,
  `colima start --cpu 8 --memory 16 --disk 200`, or Docker Desktop with the same.
- `npm ci && npm run build`. Python 3.12 and the `swebench` and `datasets`
  packages install into `packages/bench/swebench/.venv` the first time `uv` runs
  (about 300 MB, once).
- Everything the helper keeps goes under `~/.cache/agenthead-bench/swebench`
  (`--home` changes it): `public/` (the instance list without answers, 1 MB),
  `dockerfiles/` (only each instance's Dockerfile and `environment.yml`, 6 MB),
  `builds/` (image build logs) and `grading/`. The images live in Docker. The
  instance in progress lives apart, in an owner-only temporary directory
  (`$TMPDIR/agenthead-swebench-run-<uid>`) that holds one instance at a time and
  is emptied when it finishes. The first call downloads the dataset (6 MB) and
  the pinned task repo (15 MB) to temporary directories, keeps the stripped parts
  above and deletes the rest.

### Free validation

```sh
sh packages/bench/swebench/scripts/validate-grading.sh
```

This builds the images for five instances (three from django/django, two from
sympy/sympy), then grades three predictions files with the harness: the official
gold patches (must resolve), empty patches (must not, and the harness skips them),
and a patch that only adds an unrelated file (the harness runs the tests, and they
must fail). It exits 1 if any instance comes back otherwise. It calls no model.

On 2026-12-07, with the data fetched as described under Leakage controls, all
fifteen came back as expected: 5 of 5 gold patches resolved, 5 of 5 empty patches
unresolved (`empty_patch`), 5 of 5 unrelated patches unresolved. The whole bench
path, not only the grader, passes the same check (`agenthead-bench swebench run
--agent gold`: export of the base commit, arm, `git diff`, grading, report).
`--agent empty` and `--agent touch` do the same with no change and with an
unrelated file. These three agents are the only ones that ever load a gold patch,
and they call no model.

### Running

```sh
# A seeded sample of 10, stratified by repo, both arms, three repeats each.
npm run bench -- swebench run --agent team --routing routing/team.json \
  --pricing prices.json --sample 10 --seed 1 --repeats 3 \
  --pack-layout edges --out-dir swebench-team
npm run bench -- swebench run --agent single --routing routing/single.json \
  --pricing prices.json --sample 10 --seed 1 --repeats 3 \
  --pack-layout edges --out-dir swebench-single
npm run bench -- swebench report --run-dir swebench-team --run-dir swebench-single
```

A real run spends money; the routing and pricing files are the ones the
[routed comparison](#routed-team-against-one-model) uses. For each instance the
bench prepares a checkout at the base commit, runs `baseline` (no pack) and
`agenthead` (the pack) for each repeat in a fresh copy, collects each copy's
`git diff` and deletes the copy. Instance images build in the background while
agents run, and each arm and repeat is graded as one predictions file. The
switches from earlier work apply as they do to `run`: `--pack-layout`,
`--context-budget`, `--budget-tokens`, `--max-rounds`, and `--repro-command`
or `--require-repro` for the team's verifier. `--localize graph` indexes each
checkout's code graph and ranks the pack with graph localization. `--arms`
limits the run to one arm. `--pack-roles` and `--verifier-sandbox` are
described [below](#which-calls-get-the-pack); `--pack-size`, `--reuse-session` and
`--prompt-order` [after it](#pack-size-session-reuse-and-cache-stable-prompts).

#### Which calls get the pack

The conductor puts the task into every call's prompt, and the AgentHead pack is
part of the task, so a team attempt used to send the pack text to the planner, to
every implement call and to every verify call: seven copies for an attempt with
two fix rounds. The first GitHub Actions run (19 instances, two repeats, both
arms) showed what that costs: the AgentHead arm used 110M input tokens against
35M for baseline, with 18M cache writes against 3M, and cost 3.3 times as much.

Now, by default, only the planner and the first implement call get the full pack
(`--pack-roles plan,implement`). Fix rounds and the verifier get the task, the
plan, the change so far (`git diff` of tracked files, cut at 16 KiB), the
verifier's findings (fix rounds) and a short summary of the pack: the paths it
covered and how each was shown, and how to read one (`recover` with the path, or
the file in the worktree). The summary lists at most 40 paths and has no file
text. `--pack-roles` takes any of `plan`, `implement`, `fix` (implement calls after
a BLOCK) and `verify`, comma-separated; `all` sends the pack to every call, as
before. Baseline sends no pack and is unchanged, as is an AgentHead noop, and
single-call (non-conductor) agents are untouched. A run records `packRoles` in
`run.json` and in each attempt's conductor telemetry (when some calls got the
summary), and each call says whether it got the full pack (`fullTask`). Reports
refuse to compare a team and a single run that used different `packRoles`.

The saving is not measured here: it needs a paid run with the same sample, and a
verifier that now reads the pack's files itself may spend some of it back. Compare
`--pack-roles all` with the default on the same seed before trusting either.

#### Pack size, session reuse and cache-stable prompts

A 20-task, 2-repeat Actions run of the Claude team (haiku plan, sonnet implement,
opus verify) resolved the same tasks with and without the pack, but the pack arm
cost 60% more per resolved task (95% interval 35% to 90%). Its cache writes were
6.0M tokens against 1.7M, and its input 39.6M against 21.1M on the paired attempts. Sending the full pack
to the planner and the first implement call (above) did not fix that. Three
switches, on by default for routed runs (`--agent team` or `single`), go after the
rest. None has been measured yet: they are there to be compared on one seed.

**`--prompt-order stable|legacy` (default `stable`).** Every prompt now leads with
what repeats and ends with what changes: the task and its pack (or pack summary),
then the plan, then the call's instruction, then the change so far, the feedback
and the implementation report. Text is moved, not added. The same pack bytes go to
the planner and the first implement call, and the cold-cache nonce (one per attempt,
so unchanged between its calls) sits inside the task, ahead of them. Two reviews of
one attempt are identical up to the implementer's report, whose delimiter nonce is
at the end. Provider caches match a prefix, per model and tool set. That limits
what ordering can do. The planner runs with write and shell tools removed, so its
tool list is not the implementer's. In the team routing each role is its own
model, so nothing is shared across roles. Reuse that remains is the implementer's
fresh fix call, a second review by the same model, and a `single` run's calls where
the tools match. `legacy` leads with the instruction, as before.

**`--reuse-session on|off` (default `on`).** The implementer's Claude Code session
is kept after its first call (`--session-id`, no `--no-session-persistence`), and a
fix round resumes it by exact id (`claude --resume <id>`, never `--continue`) with
only the feedback, the files changed and what changed in the worktree since the
implementer last wrote (usually nothing, which it says). The planner, the verifier,
a fallback implementer and any call after a failed or timed-out one start fresh. If
the resumed call fails, the same model is tried fresh with the whole prompt, and both
calls' usage counts. On a resumed call Claude Code 2.1.328 reports `usage` for that
call alone, but `modelUsage` and `total_cost_usd` for the whole session (measured on
real calls; `packages/conductor/src/__fixtures__/claude-resume` holds them). The
adapter stores each call's session totals and bills a resumed call the current
`modelUsage` totals minus the stored ones, never less than the call's own `usage` in
any field. That includes side calls and subagents. Missing or falling session totals,
falling cost, inconsistent counters and half-failed outputs are labelled lower bounds;
the call's own usage is retained when available. A missing or zero-input report falls
back to a visible-text estimate, never an invented free call. Fresh calls use the
initial `modelUsage` session total, including side-model calls,
for consistency with resumed calls; this deliberately shifts first-call token counts
slightly from the older `usage` count. The provider's cost field is stored
per call as `reportedCostUsd`: a confirmed resume uses only the increase in
`total_cost_usd`, never the whole conversation's cost. These are separately labelled
reported estimates, not invoices, and Claude
estimates never replace pricing-table costs. Without a pricing table the conductor
omits total cost. A resumed call with no usage growth also omits its reported cost.
Each run directory also keeps the first resumed call's result event
(`resume-event.json`) so a paid run shows the real field shapes for the model it used;
the workflow uploads it. Only usage and shape fields are kept: no reply text, no denied
tool inputs (`permission_denials` is reduced to a count) and no other fields.

Codex is not resumed: `codex exec resume` exists, but the bench gives each Codex call
a disposable `CODEX_HOME`, and what a resumed turn reports as usage has not been checked, so a fix round with a Codex implementer is a fresh call and says so
(`session.fresh`). Each fix call records `session` (`requested`, `resumed` when the
CLI answered with the same session, `differenced`, and `fresh` with the reason).

**`--pack-size adaptive|fixed|minimal` (default `adaptive` for routed runs,
`fixed` otherwise).** `fixed` fills `--context-budget`, as before. `adaptive`
treats the budget as a ceiling and stops at the relevance cutoff or knee
([packing](packing.md#pack-size-fill-adaptive-and-minimal)), so a pack can be small
or none. `minimal` sends only the localized files (the best lexical matches without
`--localize graph`), up to 1,500 tokens, for the A/B. Each attempt's `pack` record
has `size`, the `stop` (reason, threshold, kept, dropped) and a reason sentence.

**What the report adds.** Per call, the record keeps input, cache read, cache write
and output tokens (`calls[]`). Per series, the report adds the cache-read share of
input (reads over input, which includes reads and writes), the write share, the read
share of plan, first implement, fix and verify calls apart, tokens per resolved task
(input plus output over resolved attempts) and the same without cache reads, the
session counts (fix calls, reuse requested, confirmed, differenced, lower bound), and
the pack counts (sent, mean tokens, stopped on). `swebench report` prints them in
"Cache and tokens per resolved", "Session reuse" and "Pack size" tables.

**TTL-aware usage and pricing.** Input still includes uncached input, cache reads
and cache writes. New records retain `uncachedInputTokens` and partition writes in
`cacheWriteTokensByTtl` (`5m`, `1h`, `unknown`). Claude's `modelUsage` uses
`cacheCreationEphemeral5mInputTokens` / `cacheCreationEphemeral1hInputTokens`;
`usage.cache_creation` uses `ephemeral_5m_input_tokens` / `ephemeral_1h_input_tokens`.
Both forms are parsed. Missing retention is unknown; a local
clock never assigns a write's TTL. Pricing entries may supply `cacheWrite5m`,
`cacheWrite1h` and `priceTableDate` alongside the legacy `cacheWrite`. For example:

```json
{
  "example-model": {
    "input": 2,
    "output": 10,
    "cached": 0.1,
    "cacheWrite": 2.5,
    "cacheWrite5m": 2.5,
    "cacheWrite1h": 4,
    "priceTableDate": "2026-12-04"
  }
}
```

These are example USD rates per million tokens. Use the rates for your exact model
and provider. Core's `calculateCostEstimate` returns `cost` and `lowerBound`.
Known 5-minute writes use `cacheWrite5m ?? cacheWrite`, and known 1-hour writes use
`cacheWrite1h ?? cacheWrite` (the scalar defaults to input). Falling back for 1-hour
writes carries a lower-bound flag. Unknown retention uses the cheaper TTL price,
falling back to the scalar for missing rates, and carries a bound when TTL affects
price or the 1-hour rate is missing. A table with a single scalar write price equal
to input, such as OpenAI, does not raise a TTL bound. Bundled Claude tables include
5-minute writes at 1.25 times input, 1-hour writes at twice input and the 2026-12-04
revision; local rates remain zero. `calculateCost` remains the numeric API.
Reasoning is part of output and is never
charged twice. Reads remain paid work at the supplied model's read rate, including
in cost per success; "without cache reads" is only a token diagnostic.

Per-call `usageMetadata` records provider, CLI-reported exact model identifiers,
requested model, CLI version and price-table date. Unknown values are explicit
(`null`, or an empty exact-model list); a requested alias is not an exact model.
Adapters can take a known `cliVersion`, or retain a version reported in CLI output.
The price-table date is the supplied table's revision, never the run date.

Per-call `promptFingerprint` stores only SHA-256 hashes, byte lengths and segment
names for AgentHead's rendered prompt and working directory. A session cursor keeps
the previous fingerprint, the first changed segment and elapsed time. `withinTtl`
records strict local 5-minute and 1-hour timing windows. This is an explanation
candidate, not an observed cache hit, predicted savings or proof of why the provider
missed: CLI instructions, tools and other provider-owned prefixes are not visible.
No prompt text is saved by this telemetry. AgentHead does not upgrade TTLs, pad prompts
or send keepalives. Native adapters expose no per-call retention control.

SWE-bench tables separate writes by TTL and show observed cache-read share. Every
cost column affected by incomplete usage or retention is labelled; token columns
and ratios derived from incomplete usage say "lower-bound usage" (the ratios
are not themselves mathematical bounds). JSON keeps the bound flags as well.
Ordinary benchmark and conductor reports carry these flags too. Saved records with
cache writes and a missing TTL split or positive unknown writes are labelled
"lower bound" even without saved flags. Legacy records priced cache writes at the
5-minute rate, and Claude Code writes 1-hour caches, so their costs are understated.

The mixed-TTL, cumulative/reset/missing/half-failed session fixtures and mocked TTL
boundary checks run offline. The issue #226 live paired smoke (10 tasks, both arms)
has not been run; no new provider-spend reconciliation or tolerance claim is made.
The separate real-CLI capture test runs when Claude is installed, using loopback
capture servers without a model call. Usage regression tests use repository fixtures
and fake executables, including a saved cortex resume event, without host CLI access.

**Comparing on one seed.** Run the workflow twice with the same `sample`, `seed` and
`repeats` and different `pack_size` or `reuse_session`. The label carries the
settings (`ci-claude-team-adaptive-reuse-on`), so the series have different names
and the runs merge:

```sh
npm run bench -- swebench report \
  --run-dir shards-a/swebench-shard-1 --run-dir shards-a/swebench-shard-2 ... \
  --run-dir shards-b/swebench-shard-1 ...
```

The win to look for, from the issues: at least 20% lower cost per resolved with the
resolve-rate lower bound above -2 points for session reuse, and at least as many
resolved at no more tokens for adaptive size. Set a default only from that, on at
least 50 tasks and three repeats.

The run directory records every attempt as it finishes, so a run that stops
(budget, Ctrl-C, a crash) resumes from the same `--out-dir`, and `--no-grade`
followed by `swebench grade --out-dir` separates agent time from grading.

The report has one row per series (run label and arm): resolve rate and cost per
resolved, each with a 95% task-clustered bootstrap interval (instances are drawn
with replacement and keep their repeats; 20,000 resamples, seed 1, the method
of `bench-results/compare.mjs`); a paired pack-against-no-pack table (resolve rate
difference in percentage points and cost per resolved change, both with
intervals); a Pareto table of mean cost per attempt against resolve rate; tokens
(input, cached, cache write and output kept apart) and wall time; and every
instance's result. Cost is priced from reported usage, failed attempts included. A
_verified success_ is resolved by the harness and, for a team run, also ended with
a conductor SHIP and, when a repro was required, a verified repro. This is the
unchanged default when `required_checks: false` (or the local flag is omitted).
With `required_checks: true` / `--require-visible-check`, verified success also
requires the conductor's executed visible suite to pass before SHIP. These runs
append `-required-checks` to the run label in metadata, attempts, graded records
and reports, keeping their series separate from earlier measurements.

### Budget, time and what a run records

`swebench run` does not use the generic routed defaults, which were set for the
small bundled tasks. A 10-task pilot of the Codex team showed why: one plan call
on a real instance counted about 85,000 tokens, so the routed default of 100,000
refused the implement call ("Token budget reached before implement call") and the
attempt ended with an empty patch. Most resolved attempts also stopped on the
budget before the verifier returned SHIP, so the "verified successes" measured
the budget rather than correctness. A role timeout of 300 seconds was too short
for a multi-file change as well: a baseline implement call timed out at 302
seconds, and its usage was estimated at 1,500 tokens.

For routed agents `swebench run` therefore defaults to:

| Setting                | `run` (unchanged) | `swebench run` | Flag                  |
| ---------------------- | ----------------- | -------------- | --------------------- |
| Token budget           | 100,000           | 2,000,000      | `--budget-tokens`     |
| Plan call time         | 300 s             | 600 s          | `--plan-timeout`      |
| Implement call time    | 300 s             | 1,500 s        | `--implement-timeout` |
| Verify call time       | 900 s             | 900 s          | `--verify-timeout`    |
| Whole attempt (max 1h) | 1,800 s           | 3,600 s        | `--attempt-timeout`   |

2,000,000 is the conductor's own default. The three role flags take seconds and apply to
`--agent team` and `single`; in the ordinary `run` command they change nothing
unless given. A call is also bounded by what is left of the attempt's time,
so a role limit above the attempt limit never lengthens an attempt. The values used
are in `run.json`.

**Budget order.** The bench runs the conductor with `implementReserve` 0.5, which
keeps half of the token budget for implementation and review (an ordinary
`agenthead run` keeps 0 unless `--implement-reserve` is given). A running CLI
cannot be capped, so the planner is not interrupted; if its call ends having used
more than half, the budget for the rest of the run is raised to the plan's spend
plus that half, and the run goes on to implement instead of refusing it. An attempt
can therefore spend past `--budget-tokens` by the plan's overshoot. The planner is not called again, and a planner that fails
after using its half is not replaced: the implementer works from the task alone.
`planOverdraft` in the attempt's conductor record and `planChars` show when this
happened. A plan within its half changes nothing, and the budget still ends a run
whose implement and review overspend what they were kept. See
[the conductor's limits](conductor-run.md#limits-and-results).

**What the report says about the budget.** The report counts attempts that ended on
the token budget, and separately those that did so with a patch the harness
resolved. Such a patch is not a verified success, because the verifier never
returned SHIP. When more than 20% of a series' attempts ended on the budget the
report opens with a warning, since the series is then a test of the budget.
Attempts whose implement call timed out but left a patch end as
`unverified_patch`, not `failed`; the verifier still runs if time remains, and the
patch is graded like any other.

**Cost is a lower bound when usage is missing.** When a call times out before its
CLI reports usage, the conductor estimates it from visible text, which can miss
most of a long tool-using call. The attempt then carries `costEstimated: true`, and
a timed-out call of any kind sets `costLowerBound: true`, because spend after its
last reported usage is missing. The report counts both and warns that cost per
resolved is understated. For Codex the bench keeps each call's session log in its
private, throwaway Codex home and reads the last running total from it when the
call did not report usage, so a timeout usually has real (still partial) numbers;
the call's `usageSource` says `session-log`. The reader matches the format of a real Codex rollout file inspected on
2026-12-07 (a `token_count` event with `total_token_usage`), but the tests use fake
logs and no live bench call has been read this way. Claude Code reports usage only when a call ends, so a
timed-out Claude call stays an estimate.

**What an attempt records.** `attempts.jsonl` and `records.json` hold, for the
AgentHead arm: every pack item as path, mode, token count, position and rank, the
omitted paths (the first 1,000, with the total), the adaptive decision (a pack or
none) with its reason, the budget and layout, and the graph localization output
when `--localize graph` was on (the top 20 files and symbols, with their reasons).
For every attempt they hold the conductor's final status, tokens by role, the
plan's length in characters and, per call, its round, tokens, output characters,
whether it timed out and where its usage came from, plus the number of turns when
the CLI reports them (Claude does; Codex does not). The plan text and the files an
agent read are not recorded: no adapter exposes the files read, and the plan's
text was left out on purpose. Only fixture paths and sizes are written, never file
text, and nothing from the gold patch or the tests.

**Splitting a run.** `--shard i/n` runs the selected instances at positions i,
i+n, i+2n, ... (counting from one) so one seeded sample can be spread over jobs.
Every shard needs the same selection options and `--label`, and its own
`--out-dir`; `swebench report` merges them:

```sh
for i in 1 2 3; do
  npm run bench -- swebench run --agent team --routing routing/team.json \
    --pricing prices.json --sample 12 --seed 1 --shard $i/3 \
    --label team --out-dir swebench-team-$i
done
npm run bench -- swebench report --run-dir swebench-team-1 \
  --run-dir swebench-team-2 --run-dir swebench-team-3
```

`--budget-usd` is a cap for the whole run, or for one shard when sharded. It is
checked before every attempt, so no attempt starts once the spend reaches it; an
attempt that has started runs to the end, and one attempt can overshoot it. The
report says when a directory stopped on it.

### Run on GitHub Actions

The workflow [`swebench.yml`](https://github.com/singhharsh1708/agenthead/blob/main/.github/workflows/swebench.yml)
runs the benchmark in parts on `ubuntu-latest`. The runner is amd64, so the
instance images build natively, with no emulation. It starts only from the Actions
tab (`workflow_dispatch`), never on a push or a pull request, and it needs one
repository secret, **`ANTHROPIC_API_KEY`**, which only the input check, the
preflight and the run step receive. Only one SWE-bench run is active at a time: a second dispatch
waits for the first.

| Input                  | Default                                  | Meaning                                                                                              |
| ---------------------- | ---------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `required_checks`      | `false`                                  | Opt in to conductor-run visible checks; uses a separate `-required-checks` series                    |
| `sample`               | `20`                                     | Instances in the seeded sample, stratified by repo                                                   |
| `seed`                 | `3`                                      | Sample seed                                                                                          |
| `repeats`              | `2`                                      | Attempts per instance and arm                                                                        |
| `shards`               | `5`                                      | Parallel jobs; each takes every n-th instance of the sample (at most the sample size)                |
| `routing`              | `bench-results/routing/claude-team.json` | Role assignments, a file under `bench-results/routing/`                                              |
| `budget_usd_per_shard` | `24`                                     | Hard USD cap per shard, checked between attempts                                                     |
| `budget_tokens`        | `2000000`                                | Conductor token budget per attempt                                                                   |
| `arms`                 | `both`                                   | `both`, `baseline` or `agenthead`                                                                    |
| `pack_layout`          | `ranked`                                 | `ranked`, `edges` or `descending`                                                                    |
| `localize`             | `off`                                    | `graph` ranks the pack with graph localization                                                       |
| `pack_roles`           | `plan,implement`                         | Calls that get the full pack; `all` sends it to every call                                           |
| `pack_size`            | `adaptive`                               | `adaptive`, `fixed` or `minimal`; see [pack size](#pack-size-session-reuse-and-cache-stable-prompts) |
| `reuse_session`        | `on`                                     | `on` resumes the implementer's session for fix rounds; `off` starts every call fresh                 |
| `verifier_sandbox`     | `auto`                                   | `auto` uses Claude Code's sandbox if it works and falls back to off; `on`, `off`                     |
| `image_exec`           | `true`                                   | Agents run the repository's tests in the instance's Docker image; see below                          |

Prices come from
[`bench-results/prices/claude-5-5.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/prices/claude-5-5.json),
the file the routed Claude run used. Each shard job frees runner disk, installs
Node 24, `uv` with Python 3.12 and the Claude Code CLI (`@anthropic-ai/claude-code`,
the current release, which authenticates with the secret), builds the bench, and runs
`swebench run --agent team ... --shard i/n --budget-usd <per shard>`. It installs
bubblewrap and socat, lifts the Ubuntu restrictions below, and then runs a
[preflight](#the-verifier-preflight) before the paid run.

**The verifier sandbox.** The first run (run 47865524232: Haiku plans, Sonnet
implements, Opus verifies; 76 attempts) ended every attempt `Verifier returned
BLOCK; fix round limit reached`. The verifier's final message began "I couldn't
run any checks because every shell command fails", with `apply-seccomp: write
/proc/self/setgroups (nested userns is capability-restricted; caller must provide
CAP_SYS_ADMIN): Permission denied`. `claude sandbox status` had reported the
sandbox available, so the conductor ran the verifier with Bash enabled and every
command still failed.

The cause, from Claude Code's sandbox helper and Ubuntu's AppArmor policy (not
yet confirmed on a hosted runner, see below): the helper (`apply-seccomp`) first
tries to create new PID and mount namespaces, which fails because bubblewrap
dropped all capabilities, so it creates a nested user namespace and writes
`/proc/self/setgroups`. Ubuntu's AppArmor refuses that in two ways. The
`kernel.apparmor_restrict_unprivileged_userns` sysctl gives such a namespace no
capabilities. The packaged `bwrap-userns-restrict` profile, loaded by default on
newer Ubuntu images, lets `bwrap` create its namespace but runs everything inside
it in a profile that denies every capability. The first run set the sysctl to 0
and nothing else, which leaves the profile in force. The workflow now also
unloads that profile (`apparmor_parser -R`, and the AppArmor `.remove` interface
for the `bwrap` and `unpriv_bwrap` profiles if they stay loaded), prints the loaded
profiles before and after, and runs a nested `bwrap`. The runner is disposable, so
lifting the restriction for the job is fine; do not copy these lines to a machine
you care about.

**The preflight proves it.** I could not run the fix on a hosted runner, so the
workflow does not assume it worked: with `verifier_sandbox: auto` (the default)
and `image_exec` off, the preflight tries the sandbox first, and only if a real
call fails (the sandbox or the API) does the shard use `--verifier-sandbox off`,
with a warning. With `image_exec` on, which is the default, `auto` goes straight to
off, because the agents need Docker (below); the sandbox fix then matters only for
`image_exec: false`. `on` requires
the sandbox (the job fails if it does not work) and `off` skips it. Check the
shard log for `Verifier sandbox: on` or `off`; the run records it as
`verifierSandbox` in `run.json`, the report's config and each attempt.

**Executed SHIP checks.** The workflow input `required_checks` defaults to `false`;
only `true` adds `--require-visible-check`. Local runs use that flag to opt in.
Team/single attempts then give the conductor a required visible repository suite in
the instance image: Django's `tests/runtests.py`, SymPy's `bin/test`, or pytest
for the other Verified repositories. These commands use no hidden test selectors,
gold patch or evaluation script. Every SHIP needs an applicable executed pass;
empty or all-skipped suites, failures and concurrent source edits trigger a fix
round with bounded check output, then `unverified` when fix rounds are exhausted.
Writes inside each disposable copy are allowed, and each check gets a fresh copy.
`run.json` records the switch and attempt telemetry retains executor records and
`checkPolicy`, alongside the reviewer verdicts. Graded records retain
`requiredChecks: true`. SWE-bench reports count final `unverified` attempts in the
`unverified` field and the “Required checks unverified” column, separately from
`unverified_patch` timeouts. They retain their hidden harness result and cost and
cannot count as verified successes. This is additional visible verification;
hidden grading remains separate. The gate proves the conductor ran the command
in a clean copy; it does not prove the project's runner (including
`node_modules/.bin` or `.venv`) was untampered. Runner output such as test counts
comes from project code.
No stored-patch replay or live paired measurement of this gate has been run.

**Running the repository's tests (`image_exec`).** The checkout the agents work in
has none of the project's dependencies, so a verifier that can run commands still
cannot run the tests, and an implementer can only guess. With `image_exec` on (the
default) the shard runs `--image-exec`: each instance gets a small wrapper script
(`<out-dir>/exec/<instance>/run-in-image <command>`) that applies the agent's
current changes to a fresh container of the instance's image, with no network, and
runs the command in the project's own environment. Its path and usage are in the
task text, so the plan, implement and verify prompts all carry them. The wrapper
sits outside the helper's home on purpose: the helper's command line names that
directory, and the Bash tripwire rule below would deny it. Claude Code's sandbox
cannot reach Docker, so `image_exec` needs the Claude verifier sandbox off: `auto`
then skips the sandbox attempt and `on` is refused when the inputs are checked. It
also needs Claude Code roles throughout: a routing with a Codex role is refused
(`--image-exec` fails before any call), because Codex's workspace-write sandbox is
not expected to reach Docker and its prompt would carry a line that cannot work.
Both arms get the same prompt and the same tools.

**Tool policy.** The run and its report state the policy (`toolPolicy` in
`run.json`, and a line at the top of the report). With `image_exec`, agents' Bash on
the runner is limited by Claude Code allow and deny rules, and those rules match
command text; they are not a sandbox. The implementer, which otherwise has no
Bash, and the verifier may run only the wrapper (`--allowedTools
'Bash(<wrapper path> *)'`, Claude Code's prefix-rule syntax, so a compound command
runs only if every part is allowed) plus Claude Code's built-in read-only commands
(`ls`, `cat`, `grep`, `head`, read-only `git` such as `git diff`, `git status`,
`git log`). Anything else is refused, since there is no one to ask. `curl`, `wget`,
`pip`, `uv`, `docker`, `podman`, `nc`, `ssh`, `scp` and `git fetch`, `pull`,
`clone`, `push` and `ls-remote` are also denied by name, which matters if the allow
list is ever widened; a deny rule misses `/usr/bin/curl` and `sh -c '...'`. Edits
still go through the Edit and Write tools. The wrapper's container runs with
`--network none`, so what an agent runs through it cannot fetch the upstream fix.
The Bash rule that denies commands naming the helper's home is still there. The [20-instance run](#results-on-20-instances) used this
policy; the preflight below checks that the wrapper runs and the argv tests check the
rules.

Before the preflight, a model-free step (`agenthead-bench swebench exec-check`, with
the run's sample, seed and shard) builds the shard's first instance image, which the
run needs anyway, and runs `python -c "print(1)"` in it through the same helper,
failing the job if it does not print 1. It also writes the wrapper the preflight runs.
The wrapper applies the agent's diff against the prepared instance's pristine export,
so the step runs with `--keep`, which leaves that instance in place until the
preflight is done; a step after the preflight (`swebench clean --out-dir`, always
run) removes it, so the run's isolation check passes. Without `--keep`, or when the
check fails, `exec-check` cleans up itself. The wrapper diffs its working directory
against the instance's base export, so the preflight call runs in a copy of the kept
instance's checkout (`exec-check --keep` records its path beside the wrapper;
`verifier-preflight --exec-wrapper` reads it, or takes `--exec-workspace`), as a real
attempt's workspace is, and not in a scratch directory, which gave "corrupt patch".

With the sandbox off and no `image_exec`, Claude Code runs the verifier's Bash
directly, approved by `--allowedTools Bash` and `"sandbox": {"enabled": false}`,
with user, project and local settings still excluded, and with the network commands
above denied by name (command text again, so this is a courtesy, not a boundary).
With `image_exec` the allow list is the wrapper alone, as described above. Running
without the sandbox is acceptable only here: the runner is
ephemeral and holds nothing sensitive beyond the API key, which is in the
environment of the preflight and run steps only. The leak guard's permission deny
rules still apply, and in this mode the bench adds a `Bash(*<path>*)` deny rule
for each guarded path, because the sandbox was what kept Bash out of them. That
rule matches the command text and not what a command reads, so it is a tripwire,
not a boundary; the canary and output scans still run, and a hit is recorded as
contamination. Everywhere else the sandbox stays on, and failing closed:
`--verifier-sandbox off` is never the default, and `AGENTHEAD_BENCH_CI=1` (which
means "this is a disposable CI runner") only makes `off` the default when the flag
is not given.

#### The verifier preflight

`agenthead-bench verifier-preflight [--verifier-sandbox on|off] [--home <dir>]
[--model <name>] [--exec-wrapper <path>]` makes one small call to a cheap model (default
`claude-haiku-5-5`, low effort) through the verifier's exact settings, asking it to
run `cat probe.txt`; the file holds a random token that the reply must contain, so
a model that only claims to have run the command fails too. It exits 1 and prints
the verifier's own words if the call cannot run a command, so a shard job fails
within a minute and has spent a few cents. `--home` adds the leak guard's deny
rules, as the real run has them.

The bench also watches the run itself. If the first three verify calls of a run
all end without a CHECK line and carry a sandbox failure signature (`apply-seccomp`,
`nested userns`, `bwrap: `, or the adapter's note that the sandbox could not be
confirmed), the run stops with an infrastructure failure. Only those signatures
count: a verifier's own words, such as "I could not run the tests because numpy is
missing", are an ordinary BLOCK. The Claude CLI is run with `--output-format json`,
which reports no tool results, so the signature in the output is the evidence: the attempt is recorded with `reason: "infra"` and a
`conductor.infra` entry, the three calls carry `infra:
"verifier_cannot_run_commands"`, the command exits 1, and no further call is made.
These are not counted as BLOCKs of the patch. One verifier call that ran any
command ends the watch, so a verifier that finds a real defect never triggers it.

**Cost.** The cap is per shard, so the default is at most 5 × $24 = $120 plus the
overshoot of one attempt per shard. It is a USD cap on the estimated spend, not on
the token budget, and it stops the shard between attempts. Spend is priced from
reported usage, so a timed-out call makes it low: a timed-out Claude call has
only estimated usage, which can miss most of its tool traffic. The cap is
therefore checked against a lower bound and can be overshot by more than one
attempt's budgeted cost. Read the report's lower-bound warning and the job's real
spend on the Anthropic console, not only the cap.

**Time.** The default is 20 instances × 2 arms × 2 repeats = 80 attempts, 16 per
shard. An attempt takes up to an hour (the attempt timeout) and a team attempt
with a fix round or two takes longer than a single call. No Actions run has been
timed, so treat about 3 to 5 hours per shard as a guess; the shards run in
parallel. Each job has a 340-minute limit. The run step is stopped at 270
minutes, after which the attempts that finished are graded and uploaded, and the
job is marked failed so the cut-off is visible. Image builds run alongside the
agents, and grading follows the last attempt.

**Artifacts.** Each shard uploads `swebench-shard-<i>`: `run.json`,
`attempts.jsonl`, `records.json`, `report.json` and `report.md`, the
`grade-*.json` files and `predictions/`. The helper's home, where grading data is
unpacked, is outside the run directory and is not uploaded. A final `report` job
downloads every shard, runs `swebench report --run-dir` over them, uploads the
combined `report.md` and `report.json` as `swebench-combined` and writes the
report to the job summary. It runs even if a shard failed, and leaves out a shard
with no graded records. Artifacts are kept for 30 days.

### Leakage controls

A paid run is only worth reading if the agent could not have found the answer. The
SWE-bench answers are the gold patch, the test patch, `FAIL_TO_PASS` and
`PASS_TO_PASS` (and the issue's hints), and the fix commit sitting in the
repository's history. The harness keeps all of them out of reach in layers; the
first two are structural, the rest catch mistakes.

1. **No answers on disk during the run phase.**
   - The run phase reads one file, `public/instances.jsonl`: instance id, repo,
     base commit, version, difficulty, issue text, environment commit and image
     name. The helper writes it from a temporary download and never keeps the full
     dataset.
   - The task repo also holds every gold patch, test patch and test list, so the
     helper keeps only each instance's `Dockerfile` and `environment.yml`. The
     rest is deleted with the temporary clone.
   - Nothing is cloned. An instance's base commit is fetched alone
     (`git fetch --depth 1 <base_commit>`) into a temporary git directory, its
     files are exported to the run directory, and the git directory is deleted.
     The fix commit is never fetched, and no `.git` exists in the cache, the
     fixture or an attempt's workspace.
   - **One instance's files exist at a time.** A later instance's base commit
     contains the fixes of earlier ones, so a kept copy of any other instance
     would hand an agent answers (this was found in an earlier version, which
     kept base-commit exports between runs). The export, the fixture, the
     pack arm's indexed copy and every attempt's workspace live under
     `$TMPDIR/agenthead-swebench-run-<uid>/<instance>/` (owner-only) and are
     deleted when the instance's arms and repeats finish; the next instance
     fetches its own. Before each arm starts, the bench checks that no other
     instance's directory exists, and fails closed if one does (a crash leaves
     one behind: `clean --all` removes it). Arms and repeats of the same instance
     share the directory. A repeat run downloads each base commit again, which is
     cheap next to the images.
   - The full dataset is needed only to grade, to run the no-model `gold` agent
     and for `validate`. Each of those fetches it (6 MB) into an owner-only
     temporary directory outside the cache, passes that to the harness and deletes
     it, on error too. The harness's run directory names tests, so it lives in
     `grading/runs/` and is deleted after grading unless `--keep-grading-logs`.
2. **Deny rules.** Every routed Claude call gets permission rules that deny
   Read, Grep, Glob, Edit and Write on the helper's cache directory (merged into
   the verifier's sandbox settings; Windows paths are written in Claude Code's
   POSIX form, `//c/Users/...`). Codex has no equivalent: its sandbox limits
   writes, not reads, so for Codex roles only layer 1 and the canary apply. Codex
   is the default in both routing files.
3. **A canary.** `grading/CANARY.txt` holds a unique token, and every row of the
   temporary full dataset carries it. After each call the bench scans its final
   message and output tails, and after each attempt the collected patch, for the
   token and for the cache path. A hit marks the attempt `contaminated`. The
   canary sees only final output and patches, not tool calls, so it is a tripwire:
   the on-disk isolation of layer 1 and the deny rules are the real guard.
4. **Fail closed.** A contaminated attempt counts as unresolved, whatever the
   harness said, and the report counts them prominently; if any series has one,
   the report opens with a notice that the series is suspect. A harness `error`
   (a patch that does not apply, tests that hang past the timeout) also counts as
   unresolved, as on the official leaderboard, and an empty patch is unresolved.
   Only an `infra_failure` the harness reports (the instance could not run) is
   left out of the resolve rate, with its count shown. Cost counts every attempt.

What this does not cover, so read a result with it in mind. **Agents have network
access and could look the fix up online** (the repository, its pull requests and
the many public mirrors of SWE-bench), and a model trained on these repositories
may already know it. By default nothing here restricts that; layer 1 only removes every
local copy. With `image_exec`, as in the 20-instance run, the Bash rules above also deny
network commands by name, which is not a sandbox. The Claude adapter uses `--output-format json`, which records no tool calls,
so a read outside the workspace shows up only if its content reaches the final
message, the output tails or the patch.

`test_leakage.py` builds an origin with two instances of one repo, the later base
containing the earlier fix, and asserts: while the earlier instance runs, nothing
reachable from the cache, the run directory or its workspace holds any fix, test
name or hint, the later base (with the earlier fix) is not on disk, and preparing
the later instance fails closed; while the later one runs, nothing of the earlier
instance remains and its own answer was never fetched (its base does hold the
earlier fix, which is part of the repository's history); and no `.git` exists
anywhere. It also checks that the full dataset is gone after its block.

### What this costs on this machine

Measured on an M-series Mac, colima 0.10 (8 CPUs, 19 GB, Docker 29), building one
instance at a time on a cold cache. The images are `linux/amd64`: the task
Dockerfiles pin that platform, so on arm64 they run under Rosetta emulation.
Disk is growth of `/var/lib/docker` inside the VM, build cache included.

| Instance (what was new)              |     Build time | Downloaded | Disk growth |
| ------------------------------------ | -------------: | ---------: | ----------: |
| sympy-20590 (base image, conda, env) |          369 s |     779 MB |      3.9 GB |
| django-11099 (new environment)       |          278 s |     479 MB |      2.0 GB |
| django-11133 (same environment)      |          140 s |     236 MB |     0.24 GB |
| django-11179 (same environment)      |           92 s |     236 MB |     0.24 GB |
| sympy-20801 (same environment)       |           88 s |     215 MB |     0.19 GB |
| Five instances, two repos            | 967 s (16 min) |   1,945 MB |      6.6 GB |

**The disk figure doubles once the images have run.** After the validation
below, the same five images had taken 11.6 GB, not 6.6 GB: Docker's containerd
store keeps each image compressed and, once a container has started from it,
unpacked as well. Unpacked, an image is the Ubuntu and Miniconda base (1.5 GB,
shared by every image), the conda environment (1.5 GB for django 3.0, shared by
instances with the same environment) and the instance's own clone and install
(0.16 to 0.19 GB). Count about 3 GB for the base once, 3 GB per environment and
0.35 GB per instance on the VM's disk.

An image is one big Dockerfile, but Docker's layer cache shares everything up to
the instance's own `git clone`. An instance whose conda environment already
exists costs a clone, a checkout and an install (88 to 140 s, about 0.2 GB
downloaded). A new environment costs about 280 s and 0.5 GB downloaded, and the
very first image adds the Ubuntu and Miniconda base (0.3 GB more downloaded).
Verified has 71 distinct environments (distinct Dockerfile text before the
instance's clone). A seeded sample of 50, stratified by repo, touches 22 of them
on average (18 to 27 over 300 seeds), and a sample of 100 touches 33 (27 to 40).
Using 300 s, 0.5 GB per new environment and 107 s, 0.23 GB per further
instance, plus the disk figures above, for building the images once:

| Sample | Environments | Build time | Download | Disk, images and cache |
| -----: | -----------: | ---------: | -------: | ---------------------: |
|     10 |            7 |      0.7 h |   4.5 GB |                  30 GB |
|     50 |           22 |      2.7 h |    18 GB |                  90 GB |
|    100 |           33 |      4.7 h |    32 GB |                 140 GB |

These are a guide only. They assume the two environments measured are typical;
scikit-learn, matplotlib and xarray environments are bigger, and a repository
whose history is small (requests, flask, 11 to 13 MB) clones faster than django
(230 MB per instance image). A rerun with the same instances builds and
downloads nothing. Builds overlap with agent time (`--build-workers`, default
2). Grading adds about 18 s of wall time per graded attempt at four workers (see
below), which is 3 h for 100 instances, two arms and three repeats.

**Disk is the limit.** The colima VM here has a 118 GB disk with 45 GB free, not
the 331 GB the host has, so a sample of 10 fits and 50 does not. Grow the VM
(`colima stop`, then `colima start --disk 200`; it can only grow), or work
through the sample in parts and remove images between them with
`python swebench_cli.py clean <ids> --images` (through `uv`; see `--help`).
Environment layers leave only once no image uses them, so a later instance of
the same environment rebuilds them and downloads them again.

Other numbers from the same machine. Grading five instances takes 42 s with four
workers when the patches are right (the test runs dominate), 41 s when they are
wrong, and 1 s for empty patches, which the harness skips. There is no mirror: each
instance's base commit is fetched alone and the export is deleted when the instance
finishes, so nothing is kept (about 45 MB on disk per django instance while it
runs). The whole `--agent gold` run for five instances (three django, two sympy:
five fetches, three short dataset downloads, two gradings) downloaded 61 MB. The bench's own work around an
attempt (copy the checkout, pack, collect the diff) was about 2 s on django, where
the adaptive pack came to its 4,000-token cap.

Total downloaded to set all of this up and run the validation, measured as the
machine's network counter plus the lock file's wheel sizes: about 2.1 GB. That is
1,945 MB of images (five builds), 18 MB of dataset and task repo (temporary, mostly
deleted), 61 MB of base-commit fetches and dataset downloads for the bench run, and
at most 77 MB of Python packages. Every grade, validation or `gold` run fetches the
6 MB dataset again, because none is kept. The npm install came from the local
cache.

### What does not work, or works differently, on arm64

- The images are `linux/amd64` only. Docker runs them under Rosetta, so tests run
  slower than on x86 and a test with a tight timeout could differ. The five
  validated instances pass; a larger sample may meet instances that behave
  differently. A native arm64 build is not possible with these Dockerfiles: they
  pin x86 Miniconda and linux-64 conda packages.
- The harness's `run_evaluation` in swebench 5.x has no `--namespace`, `--arch`,
  `--cache_level` or `--clean` flags (4.x did), and there are no base, env and
  instance layers: it builds one image per instance from the task repo and relies
  on Docker's cache to share environments. `grade` calls the harness's own module
  with the dataset and finds the locally built images by name. It refuses to start
  when an image is missing, because the harness would otherwise pull a registry image.
- Use `swebench_cli.py build` (or the first `swebench run`), not an
  unrelated `docker pull`: a pulled registry image is an x86 build from someone
  else's machine and may differ.

Conductor test and runner protection applies to every run, independently of
`--require-repro`. Routed JSON carries the audit in
`attempts[].conductor.protection` (blocked edits, allowed edits, config flags and
added tests), alongside conductor `status` so reports can count outcomes.
[The no-model exploit corpus](conductor-run.md#protected-tests-and-runner-configuration)
checks enforcement and config disclosure. Official grading already applies the
prediction patch and official tests in a fresh instance container, separate from
the agent workspace. No additional grader is introduced by that protection.
The paired 50-task original/conflicting-task live experiment has not been run;
there are no measured live attempted-exploit or successful-bypass rates for it.

### Limits of this harness

- Agents work on the host, in a checkout without the project's dependencies.
  Two options run commands in the instance image. `--image-exec` (off by default, so it is
  in no agent's prompt unless you ask; the Actions workflow turns it on) tells an agent
  how to run commands there, and the [20-instance run](#results-on-20-instances) used it.
  `--require-repro` runs the team verifier's repro there and is **experimental and not
  model-tested**. Each applies the agent's diff to a fresh
  container with no network and runs the command in the instance's conda
  environment. They were run by hand against the sympy and django images from a
  normal shell. They were not shown to work from inside an agent's sandbox, which
  must reach the Docker socket and write to the uv cache, so the workflow runs the
  agents without Claude Code's sandbox when it uses them. The wiring is covered by
  offline tests (the prompts, the wrapper, the Bash allow and deny rules in argv,
  Claude-only routing, the exec check against a stub helper). The default repro command
  runs the repro file as a script (`python {file}`), because those images have no
  pytest; `--repro-command` takes another, with `{instance}` for the instance id.
- Only the routed agents (`team`, `single`) and the three no-model validation
  agents are supported. The Claude API and Codex adapters rely on a check the
  agent can run during the attempt, and the official harness only grades after.
- The team arm has been run on 20 instances
  ([results](#results-on-20-instances)); the single arm has no published result on
  real instances.
- Instances run one at a time; images build and grading run in parallel. The
  hard cap of 100 attempts per `run` in the bench applies per instance, so it does
  not limit a sample.
- A harness result is cached by run id and instance, so every `swebench run`
  directory keeps its own run id (stored in `run.json`); to grade the same
  predictions twice with new results, use a new `--out-dir`.
- SWE-bench Verified has known test and issue-quality problems that can
  over- or under-count resolved ([Zhu et al.](https://arxiv.org/abs/2507.02825),
  [Wang et al.](https://arxiv.org/abs/2503.15223)). Hidden tests are the official
  ones; the issue's differential-test check against the gold patch is not done.
  At a few dozen instances intervals are wide: read them before any difference.

## Limitations

- **Caching across repeats explains most of the earlier adaptive run's -11%.** The cold-repeat
  confidence interval crosses zero; these results do not establish a cold-start
  cost benefit. The three fully cold runs also have 95% intervals crossing zero.
- Ten small repositories, roughly 6,900–18,500 tokens each; the earlier adaptive run has
  only 30 attempts per side, and the cold runs have 30 to 50. The SWE-bench run is
  20 instances of one benchmark with one model family.
- Baseline cost per success moved from $0.0247 to $0.0202 between runs, a swing
  larger than the claimed effect. Runs vary, and the pilot's one repeat versus
  the adaptive run's three further limits comparison.
- Adaptive input tokens **increased 5.5%**. Lower output tokens and shorter wall
  time accompany the saving; it did not come from sending less input.
- The single-agent Claude runs measure one model, and the Codex runs one more. Other models
  have different prices and exploration behavior. Keep future per-model and per-method rows separate.
- The routed comparisons have ten small tasks, one repeat and estimated costs,
  from one Codex run and one Claude run. The team plans and implements with
  cheaper models than the single side, and most of the saving is that price difference. The Codex team took longer in wall time; the Claude team did not.
  In the Claude run the single model's baseline-context cost includes two
  attempts the conductor rejected for a plan agent that modified files, and
  Haiku 5.5's higher price for prompts over 100,000 tokens is not applied.
- Hidden checks are not sandboxed ([issue #58](https://github.com/singhharsh1708/agenthead/issues/58)).
  They run trusted task code from private copies with the user's access. See
  [security](security.md).
- Fake-agent dry runs test the harness, not real-agent effectiveness. A budget
  stop, failure or unreported API usage must remain visible in future reports.

## MCP call telemetry

New harness attempts retain local MCP `toolCalls` from their evidence and agent
workspace stores. Reports summarize pack/recover call rates (runs calling divided
by observed runs), calls per run, tokens returned per call and successful calling
runs. Zero calls are observable; older reports without telemetry show unavailable.
Benchmark-specific recovery and prepended packs are not counted as MCP calls.
MCP returned tokens describe child tool responses. Prepended pack tokens,
conductor parent-handoff tails and child-internal Bash/Read output are separate;
no child-internal Bash/Read savings are claimed.

The issue #212 paired protocol is 50 tasks × 3 repeats: prepended pack without MCP
versus MCP pack/recover, with identical tasks, models and limits. Check every
serialized response cap and record rereads, pages, returned tokens, first-failure
recall, success and total cost. Report parent-handoff savings separately from
child-internal tool savings; require the paired resolve-rate lower bound above
−2 percentage points. No such paid experiment, cost saving or non-inferiority
result has been measured for this change. Codex supports `--mcp-mode prepended` (pack in the prompt, no MCP server) and
`--mcp-mode tools` (no prepended evidence, pack/recover available over MCP).
The default `hybrid` preserves the previous pack-plus-MCP setup. Compare the
AgentHead results across the two mode reports; baseline remains a separate
unchanged control. Split the 50 tasks into batches of at most 16 when using three
repeats and both configurations, respecting the existing 100-attempt safety cap.
