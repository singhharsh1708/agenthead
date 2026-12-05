---
title: Conductor run
nav_order: 22
---

# Conductor run

`cortex run "<task>"` plans a task, dispatches the implementation, and asks a
different agent to review the actual worktree and run checks. A `BLOCK` sends
the findings back to the implementer. Each fix gets a fresh verification call.
The default permits two fix rounds, for at most three implementation/review
rounds. Every agent invocation starts without a resumed conversation.

Run from an initialized Git project's root:

```sh
cortex init
cortex run "Fix the parser's empty-input case" --agents /path/to/local-agents.mjs
cortex run "Fix the parser's empty-input case" --budget-tokens 50000 --max-rounds 1 --json
```

The second command can use `CORTEX_AGENTS_MODULE=/path/to/local-agents.mjs`.
`--agents` takes precedence. Paths resolve relative to the project directory.
Work happens directly in that directory; use a separate worktree if desired.
Agents execute with your user's access, under their own authentication.
The conductor has no model API client and adds no npm dependencies.

## Agent and routing integration

The shared adapter and routing implementations are being developed in #91/#92.
Until they land, their files contain **type-only stubs**. There is no built-in
agent or substitute routing policy. Supply a trusted local ES module exporting
`adapters: AgentAdapter[]` and, while the routing stub remains, `routeTask`.
After #92 lands, omitting that module export uses core's `routeTask`.

```js
// local-agents.mjs: connect the adapters and router supplied by your integration.
export { adapters, routeTask } from "./my-agent-integration.mjs";
```

Adapter types are exported by `@atelyohq/cortex-conductor` and defined in
[`agents.ts`](https://github.com/singhharsh1708/cortex/blob/main/packages/conductor/src/agents.ts).
The router takes `{ task, available: string[] }`, and returns
`{ steps: RouteStep[], fallbacks: RouteStep[] }` as defined in
[`routing.ts`](https://github.com/singhharsh1708/cortex/blob/main/packages/core/src/routing.ts).
Supply routes for `plan`, `implement` and `verify`; fallback steps are scoped to
their role. The routed model, effort and reason are retained. The router sees
only agents whose availability probes succeeded. Failed probes count as unavailable.

The conductor tries each routed agent once per phase, then its role's fallbacks.
An unavailable agent, thrown error, nonzero exit, or invalid review triggers a
fallback. Fixes prefer the successful implementer. Every attempted implementer,
including one that failed after a partial edit, is excluded from verification.
Agents that modified files during planning or review are also excluded from
verification. Without an available independent verifier, implementation does
not start. A verifier that becomes unavailable later leaves the task unfinished.

Programmatic callers can use `runTask(options, { adapters, routeTask, store })`.
The optional store remains caller-owned. Otherwise the runner opens and closes
an evidence store. `timeoutMs` defaults to 600,000 per call and is passed to the
adapter, which must enforce it; the conductor cannot cancel an arbitrary adapter.
Each request also receives `CORTEX_TASK` in its environment overrides.

## Review protocol and ledger

The review prompt requires concrete findings, command reports and exactly one
final verdict line. For example:

```text
The empty-input case passes and existing parser behavior is preserved.
CHECK: {"command":"npm test","exitCode":0,"output":"42 tests passed"}
VERDICT: SHIP
```

Each `CHECK: ` line contains JSON with a nonempty `command`, integer `exitCode`
and string `output`. These are the verifier's reports of commands it actually
ran, including failures. A SHIP with no checks or any failed check becomes BLOCK.
Missing findings, malformed check reports, duplicate verdicts or text after the
verdict invalidate the review and trigger fallback. Reviewers must leave files
unchanged. Review edits are recorded, and another eligible verifier must review
the resulting state.

The [verification ledger](ledger.md) stores actual file changes captured around
every call, including failed calls, plus reported checks with their exit codes
and archived output. Captures include staged changes, deletions and untracked
files, and exclude pre-existing dirt. Git-ignored files, credential paths and
the `.cortex/` store are excluded. Binary changes record content hashes instead
of inline bytes. Existing source boundaries and secret filtering apply.

The conductor also records its own `cortex run review` protocol check, failing
on BLOCK, so passing command reports alone cannot make a blocked review green.
SHIP requires a verified ledger: at least one captured change and passing checks
after the latest change. Later changes invalidate earlier checks. The ledger
stores caller attestations; it cannot prove a verifier ran the reported command.
Planning, attempts, fallbacks and the stop reason are recorded as inferences.

## Limits and results

| Option                | Default                | Meaning                                                                                                  |
| --------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------- |
| `--budget-tokens <n>` | `100000`               | Positive whole-number dispatch budget across planning, implementation, verification, failures and fixes. |
| `--max-rounds <n>`    | `2`                    | Number of fix rounds after the initial implementation, from `0` to `2`.                                  |
| `--agents <module>`   | `CORTEX_AGENTS_MODULE` | Trusted local adapter module, with an optional router export.                                            |
| `--json`              | off                    | Print one JSON summary with attempts, usage and ledger status.                                           |

Before dispatch, the conductor checks whether the estimated prompt fits the
remaining budget. After each call it counts reported input and output tokens.
Missing or invalid usage is estimated using core's byte-based token counter
over the prompt and returned output tails, and the summary labels estimates.
A call can exceed the remaining budget: the shared adapter request has no hard
token-cap field. No subsequent call starts once the budget is exhausted.
Estimates and output tails cannot provide a hard bound on unreported usage.

The summary includes a generated ledger task ID, status, stop reason, changed
files, fix rounds, token count and agent attempts. Exit 0 means SHIP. BLOCK,
budget stop and exhausted fallbacks exit 1 with a summary on stdout. Usage
errors exit 2; configuration and store errors use the normal CLI error on stderr.
Changes remain in the worktree when a run stops; there is no automatic rollback.

```sh
cortex ledger show --task run-<id>
cortex ledger status --task run-<id> --require
```

The end-to-end tests invoke the built CLI with fake local adapters, real temporary
Git worktrees and a local executable check. They cover SHIP, BLOCK/fix/SHIP,
budget stops, fix limits, unavailable and failed agents, review fallback and
verifier independence. They call no real agents or model APIs.
