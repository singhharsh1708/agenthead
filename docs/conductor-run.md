---
title: Conductor run
nav_order: 24
---

# Conductor run

`cortex run "<task>"` plans a task, dispatches the implementation, and asks a
different agent or model to review the actual worktree and run checks. A `BLOCK` sends
the findings back to the implementer. Each fix gets a fresh verification call.
The default permits two fix rounds, for at most three implementation/review
rounds. Every agent invocation starts without a resumed conversation.

Run from an initialized Git project's root:

```sh
cortex init
cortex run "Fix the parser's empty-input case"
cortex run "Fix the parser's empty-input case" --budget-tokens 50000 --max-rounds 1 --json
```

To override the native adapters, use `--agents /path/to/local-agents.mjs` or
`CORTEX_AGENTS_MODULE=/path/to/local-agents.mjs`. `--agents` takes precedence.
Module paths resolve relative to the project directory.
Work happens directly in that directory; use a separate worktree if desired.
Agents execute with your user's access, under their own authentication.
The conductor has no model API client and adds no npm dependencies.

## Agent and routing integration

The runner uses the native [agent adapters](conductor.md) and core's
[agent routing](routing.md), including `.cortex/routing.json` overrides. Native
agent discovery supplies availability without launching agents. Installed agents
with unknown login status remain eligible; missing binaries or known missing
logins are unavailable. Configured availability and model restrictions further
limit that inventory. Routing's `claude-code` ID maps to the native adapter's
`claude` name. Cursor and custom commands need configured routing targets.

A trusted local ES module can export `adapters: AgentAdapter[]` to replace the
native inventory. Adapters implement `name` and `run(options)` from
[`adapters.ts`](https://github.com/singhharsh1708/cortex/blob/main/packages/conductor/src/adapters.ts);
there is no adapter availability method. Optionally export `agents` with core's
`AvailableAgent[]` health/model constraints, `routingConfig: RoutingConfig`, or
`routeTask` with core's actual routing signature. Without explicit inventory,
project-configured agents or the supplied adapter names are used.

```js
// local-agents.mjs, after building the monorepo:
import { CodexAgentAdapter } from "@atelyohq/cortex-conductor";
export const adapters = [new CodexAgentAdapter()];
```

The router takes `{ task, taskClass, agents }` and an optional `RoutingConfig`.
It returns `RoutingDecision[]`: each decision has `role`, `agent`, `model`,
`effort`, `reason` and its own ordered `fallbacks`. See
[`routing.ts`](https://github.com/singhharsh1708/cortex/blob/main/packages/core/src/routing.ts).
The conductor supplies the classified task and caller-provided availability;
no substitute routing policy runs. Each routed agent/model pair is tried once
per phase. Fixes prefer the successful implementer. Core reserves verifier
choices independently of all implementation choices, including fallbacks.

Thrown errors, timeouts, null/nonzero exits and invalid reviews trigger fallback.
Every attempted implementer, including one that failed after a partial edit,
is excluded from verification by its agent/model identity. Planning or review
identities that modified files are also excluded. A different model on the same
agent can verify. Without an available independent verifier, implementation does
not start. Exhausted verifier fallbacks leave the task unfinished.

Programmatic callers use `runTask(options, { adapters, agents, routingConfig,
routeTask, store })`, with all dependencies except `adapters` optional. Task
options use the exported `RunTaskOptions`; `RunOptions` remains the native
adapter request type. The optional store remains caller-owned. Otherwise the
runner opens and closes an evidence store. `timeoutMs` uses the adapters'
300,000 ms default and is passed to each call; adapters enforce it. Each request
receives `CORTEX_TASK` in its environment overrides, and `permissions` is
`read-only` for planning/review or `workspace-write` for implementation.

Native Claude/Cursor JSON result text and Codex JSONL assistant messages are
extracted from the adapters' scrubbed output tails before planning or review
parsing. Generic commands can return plain text. Tails remain capped at 4 KiB:
a truncated or missing review cannot authorize SHIP and triggers fallback.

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
| `--agents <module>`   | `CORTEX_AGENTS_MODULE` | Override native adapters with a trusted local module; optional routing exports.                          |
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
