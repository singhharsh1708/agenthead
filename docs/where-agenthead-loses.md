---
title: Where AgentHead loses
description: The known cases where AgentHead adds cost or shows no benefit, each with its number and the committed report or issue it comes from.
nav_order: 32
---

# Where AgentHead loses

The benchmark tables are long and the good news sits next to the bad. This page
collects the bad news in one place: where AgentHead adds cost, shows no
measurable benefit, or failed. Every figure links to the report or issue it
comes from. Paths below are in the
[repository](https://github.com/singhharsh1708/agenthead); the method and the
full tables are on the [benchmarks page](benchmarks.md).

| Where it loses                                    | The number                                                                                                      | Source                                                                                                               |
| ------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| Packs on SWE-bench Verified                       | +60.1% cost per resolved task (95% interval +35.2% to +89.6%), no more issues resolved                          | [Paper](paper.md)                                                                                                    |
| Reviewer approves wrong patches                   | all six patches that failed SWE-bench's hidden tests were approved, out of 78 attempts                          | [Paper](paper.md)                                                                                                    |
| Packs on small tasks, cold cache: not significant | -4.0%, -15.9%, -7.3% cost per success; every 95% interval crosses zero                                          | [`2026-12-05-cold/`](https://github.com/singhharsh1708/agenthead/tree/main/bench-results/2026-12-05-cold)            |
| An early pilot                                    | +52.6% cost per success, +98.6% input tokens                                                                    | [`2026-12-05/pilot.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/pilot.json) |
| Small samples                                     | 20 SWE-bench issues and ten small tasks; below 6,000 tokens the CLI prints no pack                              | [Benchmarks](benchmarks.md#limitations), [issue #71](https://github.com/singhharsh1708/agenthead/issues/71)          |
| Codex team routing: slower                        | +58.9% wall time with baseline context, +36.0% with packs; 6 and 5 fix rounds against 4, 4                      | [`2026-12-06-routed/`](https://github.com/singhharsh1708/agenthead/tree/main/bench-results/2026-12-06-routed)        |
| Planner edits files (fixed)                       | 2 of 10 Claude single-model baseline attempts failed; planners are read-only since #198, not yet re-benchmarked | [issue #161](https://github.com/singhharsh1708/agenthead/issues/161)                                                 |
| Verifier misses                                   | a real defect missed by both verifiers on NonlinearSolve.jl #1037                                               | [issue #142](https://github.com/singhharsh1708/agenthead/issues/142)                                                 |
| Windows on Node 22 (fixed)                        | needed a C++ toolchain; fixed in #167, no toolchain needed on any Node version                                  | [Install](install.md#platform-coverage), [issue #166](https://github.com/singhharsh1708/agenthead/issues/166)        |
| Languages outside the graph                       | graph, outlines and ranking signals cover TypeScript, JavaScript and Python only                                | [Code graph](graph.md)                                                                                               |
| A plain "be brief" prompt                         | never benchmarked as its own arm                                                                                | [issue #187](https://github.com/singhharsh1708/agenthead/issues/187)                                                 |

## Packs cost more on SWE-bench Verified

On 20 SWE-bench Verified issues with two attempts per side, a team of Haiku 5.5
(plans), Sonnet 5.5 (implements) and Opus 5.5 (reviews) cost 60.1% more per
resolved task with AgentHead packs than without them (95% interval +35.2% to
+89.6%). The packs bought nothing for it: on the 38 paired attempts both sides
resolved the same 36. One issue ran only without packs, so the comparison covers
19 issues.

Most of the extra cost is in the implementation calls, $9.16 with packs against
$2.83 without. Input tokens rose from 21.1 to 39.6 million on the paired attempts
while output hardly changed. One explanation, not measured, is that the agents
still explored with their own tools, so the pack added to what they read instead
of replacing it.

The costs are lower bounds: Claude Code writes one-hour cache entries and this run
priced them at the five-minute rate. Depending on how each side's writes split,
the true increase is between +32.1% and +110.6%. An earlier run that sent the pack
to every call cost 234.3% more per resolved task (95% interval +123.1% to
+364.1%), but its reviewer could not run commands, so it is not a valid measure of
the whole system.

The sample is small and covers one benchmark and one model family. The tables, the
per-attempt records and the script that recomputes them are with the
[paper](paper.md).

## The pack effect on small tasks is not significant

In the three cold-cache runs on Claude Sonnet 5.5, packs lowered the point
estimate of cost per success by 4.0%, 15.9% and 7.3%, with 95% intervals of -10.9%
to +3.9%, -31.2% to +1.0% and -15.7% to +2.4%. Every interval crosses zero. The
Codex `gpt-6.1-sol` run gave -5.9% (-19.6% to +11.6%). In the two routed runs,
the four pack comparisons were -6.8% (-30.2% to +14.4%) and -2.0% (-10.3% to
+10.4%) for the Codex team and single model, and -5.3% (-21.9% to +10.9%) and
-11.9% (-33.4% to +10.0%) for the Claude team and single model. All four cross
zero as well. The small saving they suggest did not appear on SWE-bench.

Two earlier runs make the same point from the other side:

- The first pilot, with fixed 4,000-token packs, cost 52.6% more per success and
  sent 98.6% more input tokens ([`pilot.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/pilot.json)).
- The adaptive run's -11.1% (the number the [FAQ](faq.md#does-agenthead-save-11-on-every-task)
  warns about) was mostly prompt caching across repeats. First cold attempts were
  1.3% cheaper (95% CI -6.0% to +3.7%), against 17.6% cheaper on repeats 2 and 3.
  Its input tokens rose 5.5%, and the baseline's own cost per success moved from
  $0.0247 to $0.0202 between runs, a swing larger than the claimed effect
  ([`adaptive.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-05/adaptive.json)).

## The samples are small

Two sets of tasks have been measured. SWE-bench Verified gives 20 issues in real
Python repositories, two attempts per side. The other set is ten small
repositories of roughly 6,900 to 18,500 tokens, five TypeScript and five Python,
with 30 to 50 attempts per side in the cold runs and one repeat per task in the
routed runs. The team against single model comparison exists only on the ten small
tasks. The repeated large-repository run in
[issue #71](https://github.com/singhharsh1708/agenthead/issues/71) has not been
done.

Small tasks are a limit in the product too. Without an explicit budget, `agenthead pack`
prints no pack when the matched files total under 6,000 tokens, or when all it
would keep in full are files the task names. There is nothing to compress, so
the agent reads the files directly and AgentHead adds only its own overhead
([packing](packing.md#adaptive-budgets-and-noops)).

## The team was slower in the Codex run

A routed team cost less per success than one model in both runs, but not faster
in the Codex run. The Codex team took 58.9% more wall time with baseline context
and 36.0% more with AgentHead packs, and needed more fix rounds than the single
model: 6 and 5 against 4 and 4 (baseline then AgentHead context). The Claude team
was faster, by 13.6% and 29.0%. In an earlier one-repeat Codex pilot, AgentHead's
packs alone made attempts 32.1% slower; the three-repeat run measured -3.4% and
that slowdown did not hold up ([bench-results README](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/README.md#codex-runs), [issue #89](https://github.com/singhharsh1708/agenthead/issues/89)).

The team also plans and implements with cheaper models than the single side, and that
is where most of the saving comes from: with every call repriced at the single model's rates, the Codex team costs more ($26.71 against $19.75) and the Claude team about the same ($16.90 against $17.20). Reports:
[`team.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed/team.json),
[`single.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed/single.json).

## A planner can edit files it should only read

In the Claude routed run, two of the ten baseline-context attempts of the single
model (`inventory-reservations` and `rate-limit-refill`) ended with "plan agent
modified files; an independent review is required". The planning step is meant to
be read-only. The conductor's guard did its job and stopped the attempt, but the
attempt was wasted: the hidden check never ran, and the single model passed 18 of
20 attempts instead of 20. Those failures count in its cost per success; over the
eight tasks both sides passed in that context, the team's saving is -44.5% rather
than -48.4%. This was measured in the 6 December run; planners have been read-only since [#198](https://github.com/singhharsh1708/agenthead/pull/198) (fixes [issue #161](https://github.com/singhharsh1708/agenthead/issues/161)), which has not yet been re-benchmarked,
and a Codex planner has also exited with an empty plan once ([issue #129](https://github.com/singhharsh1708/agenthead/issues/129)).
The conductor now captures Codex's last-message file, logs recent event types
for empty plans and retries once with a plan-only nudge when budget permits.
Fake-binary tests cover recovery and fallback; the paid failure has not been
re-benchmarked.
Source: [`single.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/2026-12-06-routed-claude/single.json).

## A verifier can miss a real defect

In the SWE-bench run above, all 78 attempts ended in the reviewer's `SHIP`,
including the six whose patches failed the hidden tests: 4 of 40 without packs and
2 of 38 with them, all from two issues. In each of those six reviews the reviewer
ran checks and either reported them as passing or blamed failures on the
environment. Checks the conductor runs itself, protected tests and the strict
ledger are meant to make a `SHIP` easier to trust; none of them was on in that
run, and their effect has not been measured ([paper](paper.md)).

The first real-repository run, on Julia NonlinearSolve.jl #1037 (about 50 changed
lines), produced a correct fix and never reached `SHIP`. A real defect, a scalar
ArcLength problem with an analytic Jacobian that needed `lambda_extended = true`,
was missed by both verifiers and found by a human probe. The verifiers were not
given a fair chance to run the tests:

- The Claude Code verifier returned `BLOCK` in both rounds only because every
  `julia` command was refused as requiring approval.
- The Codex verifier hit the 300 s adapter timeout twice, so no verdict was
  recorded.
- The planning call alone used 927,587 tokens, exhausting the default 100,000
  token budget before implementation. The whole run used 6.63 million tokens and
  about 19 minutes.

Everything above is from [issue #142](https://github.com/singhharsh1708/agenthead/issues/142).
The run's own conclusion is that running the tests would have caught the defect,
and that verifier sandboxes and timeouts need to fit the project.

Verifier blocks can also be about the environment, not the change, and review
rounds can fail to converge. In the Codex routed run, three team attempts ended in
`block` at the fix limit although the hidden check passed. The
[verifier catches](verifier-catches.md) page lists real catches next to these
cases.

## Windows processes are less tested (Node 22 compiler issue fixed)

Windows on Node 22 used to need a C++ toolchain for the native SQLite
dependency (`better-sqlite3`). Since
[#167](https://github.com/singhharsh1708/agenthead/pull/167) it uses the bundled
prebuild, so installing from npm needs no C++ toolchain on any Node version, and
Windows CI is required on Node 22, 24 and 26
([platform coverage](install.md#platform-coverage),
[issue #166](https://github.com/singhharsh1708/agenthead/issues/166)). What
remains: the benchmark sandbox and routed Python launchers use POSIX process
behavior that is unverified on Windows. A flaky Windows test is tracked in
[issue #163](https://github.com/singhharsh1708/agenthead/issues/163).

## Languages outside the graph

The code graph parses TypeScript, TSX, JavaScript, JSX and Python
([graph](graph.md)). For any other language, packs still select and compress
evidence by text, but they get no graph ranking and no Tree-sitter outline of a
file that does not fit, and `definitions` and `references` have no graph to answer
from. Go, Rust and Java are planned and not built
([issue #184](https://github.com/singhharsh1708/agenthead/issues/184)).

## Extra prompt size

AgentHead adds text to the agent's context before any pack is built. The Claude
Code skill is 5,441 bytes, about 1,300 tokens by AgentHead's own estimate, and the
MCP server registers 23 tools on `main` (22 in v0.3.0) whose descriptions the
client loads ([MCP tools](mcp.md)). The pack itself adds to the first prompt: adaptive-run input
tokens rose 5.5% and the pilot's 98.6%. The cold runs sent fewer input tokens
(-6.2%, -35.6% and -25.3%), but that is a measured outcome of three runs, not a
guarantee.

## Does a plain "be brief" prompt do as well?

The question was put to Caveman, another token-saving tool: the author of a
24-prompt benchmark posted on Hacker News that prepending "be brief." matched it
on tokens (419 against 401 to 449) and on judged quality, and acknowledged that
each arm and prompt was a single run
([discussion](https://news.ycombinator.com/item?id=47954746)). It applies to
AgentHead as well, and AgentHead has not answered it. The benchmarks compare
baseline context against baseline context plus a pack and a `recover` tool: both
arms share one system prompt, and no arm adds a short instruction such as "be
brief". Output tokens did fall in the cold runs (-11.9%, -21.7% and -19.1%), but
the benchmarks cannot say how much of that a one-line prompt would reproduce.
The routed runs also have a single repeat per task. A plain-prompt arm and at
least three repeats are tracked in [issue #187](https://github.com/singhharsh1708/agenthead/issues/187).

The verification ledger and the independent verifier are what a brevity prompt
cannot replace, but that is an argument about different features, not a
benchmark result.
