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
agenthead ledger status --task fix-42
# To require conductor-executed verification:
agenthead run "Fix the parser" --required-check "npm test"
```

The ledger records evidence and runs nothing itself. A check recorded with
`agenthead ledger add` is `executed` by default: that is the caller's attestation
that it ran the command. Use `reported` for another agent's reports or `imported`
for results brought in from elsewhere; both retain output and cannot verify,
un-verify or back claims. `agenthead run` records verifier reports as `reported`
and its required checks as `executed` with conductor-owned execution metadata,
which must also hold up (no rejection, timeout, signal or empty suite). An
executed check without that metadata passes on exit 0. The conductor's SHIP gate
reads only its own in-memory check results, never the ledger, so a ledger entry
cannot make a SHIP; it can leave the ledger unverified when required checks are
off.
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

## Claims and memory tasks

Claims accept repeatable `--check <id>` links in the CLI or `check_ids` in MCP.
A claim is backed only by the latest passing run of its command since the last
change. Even a later passing rerun requires linking the claim to the new check;
status reports `unverified_claims` separately.

A ledger's task ID is caller-supplied, such as `fix-42`.
[Project memory tasks](memory.md) use IDs such as `T1`.
They are separate records: setting a memory task to `done` does not verify its
ledger, and verification does not update memory task status.
