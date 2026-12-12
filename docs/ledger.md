---
title: Verification ledger
nav_order: 13
---

# Verification ledger

Each task has an append-only ledger in `.agenthead/agenthead.db`. Facts record source
observations, inferences record conclusions, changes record diffs, checks record
commands and outcomes, and claims can link the checks that back them.

From an initialized project's root, after making a change:

```sh
git diff > change.diff
agenthead ledger add change --task fix-42 --diff-file change.diff
npm test > test.log 2>&1; code=$?
agenthead ledger add check --task fix-42 --command "npm test" --exit-code "$code" --output-file test.log
agenthead ledger show --task fix-42
agenthead ledger status --task fix-42 --require
# To require conductor-executed verification instead:
agenthead run "Fix the parser" --required-check "npm test"
agenthead ledger status --task run-<id> --require-executed
```

The ledger records evidence and runs nothing itself. A check recorded with
`agenthead ledger add` is `executed` by default: that is the caller's attestation
that it ran the command. Use `reported` for another agent's reports or `imported`
for results brought in from elsewhere; both retain output and cannot verify,
un-verify or back claims. `agenthead run` records verifier reports as `reported`
and its required checks as `executed` with conductor-owned execution metadata,
which must also hold up (no rejection, timeout, signal or empty suite). An
executed check without that metadata passes on exit 0 under the default rule.
The conductor's SHIP gate reads only its own in-memory check results, never the
ledger, so a ledger entry cannot make a SHIP. When required checks are off, the
run summary's `ledger` reads the ledger as above; when they are on, it uses the
executor-verified rule below, so a check an agent recorded cannot make it
`verified`.
Output and diffs are secret-filtered before archiving/hashing.

## What verified means

A task is verified only when it has a change and **every command run since the
last change last passed as an executed check**. Executor metadata can also reject a run
(for example, zero tests, all skipped, timeout or a concurrent source edit); its actual exit
code stays recorded. `ledger show --json` includes this `execution` metadata.
Writes inside the disposable copy are allowed and `afterDigest` is data only.
The gate proves the conductor ran the command in a clean copy, not that a
project runner such as `node_modules/.bin` or `.venv` was untampered; runner
output, including counts, comes from project code. Human output shows the executor ID and rejection reason when present. A later change invalidates
earlier checks. A failed command stays failed until that same command passes
again. Entries are ordered by ID rather than timestamp.

`agenthead ledger status --task fix-42` exits 0 whether verified or not. Add
`--require` to exit 1 when unverified and use it as a script gate. MCP exposes
the same semantics through `ledger_record` and `ledger_status`.

## Attested or executor-verified

There are two ways to ask whether a task is verified, and they answer different
questions.

| Rule                                    | Counts                                                                                                                            | Use it when                                                                                                             |
| --------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| Attested: `--require`                   | Every `executed` check: the conductor's runs and the caller's own.                                                                | You run the commands yourself and record them, as in the recipe above, and you trust whoever recorded them.             |
| Executor-verified: `--require-executed` | Only `executed` checks that carry executor metadata, which only the conductor writes: its required-check runs and its repro runs. | An agent had ledger access (CLI or MCP) and you want to know the conductor itself ran the checks, and that they passed. |

`--require-executed` proves that the conductor ran these checks and they passed.
It does not prove that the run shipped: it ignores the reviewer's verdict, so a
run the verifier BLOCKed, whose repro passed, still satisfies it. For a merge or
release gate, use the run's exit status (0 means SHIP) or `summary.status`
together with `summary.ledger`. A security-fix task's scanner checks are recorded
by an in-process runner and carry no executor metadata, so such a task cannot
pass `--require-executed`; use `--require` for it.

`--require-executed` ignores a check recorded with `ledger add` or `ledger_record`,
whatever its provenance or exit code, as if it had not been recorded: an
agent-recorded pass cannot make the task verified, and cannot replace a failing
run by the conductor. It still needs a change, and the executor metadata must
still hold up. In MCP, pass `require_executed: true` to `ledger_status`.
Executor metadata is written by the conductor for its `--required-check` runs
and for its `--require-repro` runs, so a passing repro carries it too. It cannot
be written through the public ledger API: `ledger_record` has no such field and
drops one if sent, `ledger add` has no option for it, and in the library
`ledgerAdd` ignores an `execution` it is given. Only a separate method,
`recordExecutedCheck(input, execution)`, stores it, and the conductor is its
caller.

`agenthead run` with `--required-check` reports its own `ledger` with the
executor-verified rule and one more condition: every required command must itself
have a passing conductor run since the last change, so a passing repro run cannot
stand in for a required check that never ran.

The manual recipe above keeps working, under the attested rule. The
executor-verified rule detects an agent recording a check through the CLI, MCP or
`ledgerAdd`. It does not defend against code running inside the workspace, which
can call `recordExecutedCheck` or edit `.agenthead/agenthead.db` directly,
because the store sits inside the project. Signing the metadata or keeping the
store outside the workspace would be needed for that.

## Claims and memory tasks

Claims accept repeatable `--check <id>` links in the CLI or `check_ids` in MCP.
A claim is backed only by the latest passing run of its command since the last
change. Even a later passing rerun requires linking the claim to the new check;
status reports `unverified_claims` separately.

A ledger's task ID is caller-supplied, such as `fix-42`.
[Project memory tasks](memory.md) use IDs such as `T1`.
They are separate records: setting a memory task to `done` does not verify its
ledger, and verification does not update memory task status.
