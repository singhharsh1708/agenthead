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
```

The ledger records what its caller reports and runs nothing itself. `executed`
is the caller's attestation, not independent proof. Record the real exit code,
including failures. Use `reported` provenance for another agent's command
reports. Reported checks can neither verify nor un-verify a task.
They are retained with their output but cannot back claims. `agenthead run` uses
this provenance for verifier reports; its SHIP
decision is separate from ledger verification and may leave the ledger unverified.
Output and diffs are secret-filtered before archiving/hashing.

## What verified means

A task is verified only when it has a change and **every command run since the
last change last passed as an executed check**. A later change invalidates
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
