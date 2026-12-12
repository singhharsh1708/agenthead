---
title: Paper
description: "AgentHead: Independent, Checkable Verification for Coding Agents. A systems and experience report with negative cost results."
nav_order: 36
---

# Paper

**AgentHead: Independent, Checkable Verification for Coding Agents. A Systems and
Experience Report with Negative Cost Results.** Harsh Singh, December 2026 (v3).

- [PDF](assets/paper/agenthead-paper-v3.pdf) (17 pages)
- [LaTeX source, analysis scripts and per-attempt records](assets/paper/agenthead-paper-v3-source-and-data.tar.gz)
- [SHA-256 checksums](assets/paper/SHA256SUMS)

## Abstract

Coding agents often end a task on their own statement that it is done. AgentHead is
an open-source local conductor and context layer that tries to make "done" a claim
someone else can check. It requires a reviewer that is never the author's agent and
model pair, protects existing tests and runner configuration, can re-run required
checks itself and record who ran them, has a strict ledger mode that counts only
those checks, and fails closed when it cannot decode a verdict or a record. It also
builds token-budgeted context packs from a local evidence store and code graph. On
20 SWE-bench Verified tasks with two attempts per arm (Claude Haiku plans, Sonnet
implements, Opus reviews), both arms resolved 36 of the 38 paired attempts; observed
paired outcomes were identical, which does not establish equivalence. Every attempt
ended in SHIP, so the reviewer approved all six patches the benchmark harness did
not resolve (4 of 40 SHIPs without packs, 2 of 38 with packs); a local regrade
confirmed that the four on one instance fail its hidden test. Packs raised cost per
resolved task by 60.1% (95% CI +35.2% to +89.6%) on the 19 completed pairs. These
costs are lower bounds, because Claude Code's one-hour cache writes were priced at
the five-minute rate; with unknown cache lifetimes the increase lies between +32.1%
and +110.6%. In an earlier run whose reviewer could not execute commands, all 76
attempts ended in BLOCK, 72 of them resolved. The newer mechanisms are tested in
code but not yet measured on a benchmark. We also list 29 items (27 defects and 2
open static-analysis alerts) found during one week of development by model
reviewers, static analysis, Windows-specific fixes and benchmark runs, each cited to
a public record; 9 were fixed before the change that introduced them merged. The
sample is small, uses one benchmark and one model family, and the system and harness
share an author.

## Reproducing the tables

Unpack the source archive and run `python3 anc/swebench-accuracy.py` from its top
directory. It regenerates every SWE-bench table from `anc/data` alone;
`shasum -a 256 -c anc/data/SHA256SUMS` checks the records first. Rerunning the
grading itself needs the SWE-bench harness and Docker, as the paper's availability
section describes.
