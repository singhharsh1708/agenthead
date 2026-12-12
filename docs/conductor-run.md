---
title: Conductor run
nav_order: 18
---

# Conductor run

`agenthead run "<task>"` plans a task, dispatches the implementation, and asks a
different agent or model to review the actual worktree and run checks. A `BLOCK` sends
the findings back to the implementer. Each fix gets a fresh verification call.
The default permits two fix rounds, for at most three implementation/review
rounds. Every agent invocation starts without a resumed conversation.

{% include run-loop.html %}

Run from an initialized Git project's root:

```sh
agenthead init
agenthead run "Fix the parser's empty-input case"
agenthead run "Fix the parser's empty-input case" --budget-tokens 50000 --max-rounds 1 --json
```

To override the native adapters, use `--agents /path/to/local-agents.mjs` or
`AGENTHEAD_AGENTS_MODULE=/path/to/local-agents.mjs`. `--agents` takes precedence.
Module paths resolve relative to the project directory.
Implementation happens directly in that directory. Verification runs in an
independent temporary copy, including dirty and ignored files needed by checks.
The copy, including initialized submodules and nested repositories, has independent
Git metadata and no remotes or push URLs. This protects against accidental edits
and pushes through inherited remotes. Claude verification additionally uses the
CLI's Bash sandbox as described below; other adapters use their CLI's permission
controls. Edits inside the verifier copy are discarded, including when
verification fails. No verifier edits are merged back into the project.
If a nested repository cannot be cloned (for example, a stale `.git` file), its
files remain available without `.git`, and the verify attempt records a note.
Symlinks are copied verbatim, preserving relative workspace links, dangling links
and cycles inside the copy. Links that escape the copy are retained only when
they resolve to an existing regular file outside the project with no write bits
and no write access for the current user. Escaping links to the project, writable
targets, directories or unresolved targets are dropped.
Agents execute with your user's access, under their own authentication.
The conductor has no model API client and adds no npm dependencies.

## Re-pack after planning (Unreleased)

`agenthead run "Fix the parser" --repack-after-plan --repack-iterations 1`
opts into local retrieval after a non-empty plan and before implementation.
The planner receives the same task as with the option off. A task pack from
already ingested evidence supplies the budget for retrieval after planning;
plan paths and symbols expand those matches. Run `agenthead graph index` first to resolve
symbols; missing graph data falls back to lexical retrieval. It does not ingest
repository files automatically.

The second query combines the original task and plan, boosts resolved files,
and re-packs at the original evidence token budget. It pins evidence the plan explicitly
cites (code-like references) within the remaining budget; excess citations rank
normally and duplicate IDs are removed. Prose does not pin evidence.
`--localize graph` enables graph localization for both planning and repacking;
without it repacking uses the usual graph ranking without forced localization.
`--layout ranked|edges|descending` controls the refreshed pack and prompt order.
Classification and localization always receive the raw task.
`--repack-iterations N` repeats local retrieval against the same plan, without
asking the planner again; it requires `--repack-after-plan` and defaults to 1.
An empty or skipped plan keeps the initial context. If local repacking fails after
planning, implementation falls back to the one-shot pack; `repackFallback` and a
`plan_repack_fallback` ledger entry record the iteration and filtered reason.

The run summary's `repacks` and ledger `plan_repack` entries record resolved
references, `plan_unresolved` (names the graph could not resolve), `added`
and `dropped` IDs, localization and token counts. In `agenthead run`, `added`
and `dropped` are measured against an **unsent one-shot pack**: the CLI planner
receives no evidence pack. Implementation and later calls use the refreshed
context. Library callers set `RunTaskOptions.repackAfterPlan` and provide `RunDependencies.repack`,
which returns the rendered task, optional short task and retrieval evidence.
Library callers can set `agentTask` to render initial agent context separately
from the raw `task` used for classification and localization.

This changes context quality and potentially billed input tokens. It is **off by
default and unmeasured**. Retrieval is local and adds no model calls. The planned
50-task × 3-repeat paid comparison has not been run. To reproduce a saved plan's
retrieval, see [Packing](packing.md#query-from-a-saved-plan-unreleased).

## Agent and routing integration

The runner uses the native [agent adapters](conductor.md) and core's
[agent routing](routing.md), including `.agenthead/routing.json` overrides. Native
agent discovery supplies availability without launching agents. Installed agents
with unknown login status remain eligible; missing binaries or known missing
logins are unavailable. Configured availability and model restrictions further
limit that inventory. Routing's `claude-code` ID maps to the native adapter's
`claude` name. Cursor and custom commands need configured routing targets.

A trusted local ES module can export `adapters: AgentAdapter[]` to replace the
native inventory. Adapters implement `name` and `run(options)` from
[`adapters.ts`](https://github.com/singhharsh1708/agenthead/blob/main/packages/conductor/src/adapters.ts);
there is no adapter availability method. Optionally export `agents` with core's
`AvailableAgent[]` health/model constraints, `routingConfig: RoutingConfig`, or
`routeTask` with core's actual routing signature. Without explicit inventory,
project-configured agents or the supplied adapter names are used.

```js
// local-agents.mjs, after building the monorepo:
import { CodexAgentAdapter } from "@agenthead/conductor";
export const adapters = [new CodexAgentAdapter()];
```

The router takes `{ task, taskClass, agents }` and an optional `RoutingConfig`.
It returns `RoutingDecision[]`: each decision has `role`, `agent`, `model`,
`effort`, `reason` and its own ordered `fallbacks`. See
[`routing.ts`](https://github.com/singhharsh1708/agenthead/blob/main/packages/core/src/routing.ts).
The conductor supplies the classified task and caller-provided availability;
no substitute routing policy runs. Each routed agent/model pair is tried once
per phase. Fixes prefer the successful implementer. Core reserves verifier
choices independently of all implementation choices, including fallbacks.

Thrown errors, timeouts, null/nonzero exits and invalid reviews trigger fallback.
A timed-out verifier immediately yields to the next eligible verifier and is
skipped in later fix rounds of that run, avoiding repeated waits on the same pair.
Every attempted implementer, including one that failed after a partial edit,
is excluded from verification by its agent/model identity. Planning or review
identities that modified the project are also excluded. A different model on the same
agent can verify. Without an available independent verifier, implementation does
not start. Exhausted verifier fallbacks leave the task unfinished.

Programmatic callers use `runTask(options, { adapters, agents, routingConfig,
routeTask, store })`, with all dependencies except `adapters` optional. Task
options use the exported `RunTaskOptions`; `RunOptions` remains the native
adapter request type. The optional store remains caller-owned. A caller running in a disposable copy
with a store in another project can supply `storageAuditRoot` so the same storage
audit protects that store; its default remains the execution directory. Otherwise the
runner opens and closes an evidence store. Per-call defaults are 300,000 ms for
plan/implement and 900,000 ms for verify. Configure `roleTimeoutsMs` in routing JSON
or `RunTaskOptions`, or use `--plan-timeout`, `--implement-timeout` and
`--verify-timeout` in whole seconds. The CLI flags override routing configuration.
For programmatic callers, precedence is options `roleTimeoutsMs[role]`, options
`timeoutMs` (a legacy override for every role), routing `roleTimeoutsMs[role]`, then
the role default. Timeouts must be positive integers below 2^31 milliseconds;
adapters enforce them. Slow test suites or Julia precompilation may need a longer
verify timeout; shorter limits make fallback quicker. Each request
receives `AGENTHEAD_TASK` in its environment overrides, and `permissions` is
`read-only` for planning and `workspace-write` for implementation and verification.
The verifier can build, test and write artifacts inside its disposable copy,
subject to its CLI's [permission controls](conductor.md#run-an-adapter).
For Claude Code verification, `allowBash: true` requests sandboxed checks with
`--permission-mode acceptEdits` and this inline `--settings` JSON:

```json
{
  "sandbox": {
    "enabled": true,
    "failIfUnavailable": true,
    "autoAllowBashIfSandboxed": true,
    "allowUnsandboxedCommands": false,
    "filesystem": { "disabled": false },
    "network": { "allowedDomains": [], "strictAllowlist": true }
  }
}
```

These keys were confirmed in Claude Code 2.1.328's installed settings schema and
the [settings reference](https://code.claude.com/docs/en/settings-reference).
The conductor passes `--setting-sources ''` to exclude user, project and local
settings whose lists could widen the boundary. It first runs the model-free
`claude --setting-sources '' --settings '<JSON above>' sandbox status` and requires
the v3 status report to confirm support, enabled sandboxing, strict mode, strict
filesystem policy, Bash auto-allow and no unavailable reason. An unsupported
command, invalid report or unavailable sandbox falls back to `--permission-mode
plan --disallowedTools Bash`, keeping verification read-only. No bare Bash allow
is emitted. Planning and implementation do not request sandboxed Bash auto-allow.

`RunOptions.verifierSandbox: "off"` (the benchmarks' `--verifier-sandbox off`) is
the one exception: it skips the status probe and runs the verifier's Bash
unsandboxed, pre-approved with `--allowedTools Bash` and `"sandbox": {"enabled":
false}`, with network commands (`curl`, `wget`, `pip`, `docker`, `git fetch` and a
few more) denied by name. `RunOptions.bashAllow` narrows that: only the given
Claude Code Bash prefix patterns (for example `/path/to/helper *`) are
pre-approved, and everything else is refused apart from Claude Code's built-in
read-only commands. All of these rules match command text and are not a sandbox. It exists for an ephemeral CI runner where the sandbox cannot start; the
default is on and stays fail-closed, and a caller's permission deny rules still
apply. See [Run on GitHub Actions](benchmarks.md#run-on-github-actions).

Sandboxed Bash can write in the verification copy and Claude's per-user temporary
directory; network hosts outside the empty allowlist are denied. Unsandboxed
retries are disabled, and the verifier refuses to start if the sandbox becomes
unavailable. Managed settings still apply. Claude's file tools, hooks and MCP
servers run outside the Bash sandbox; see the
[sandbox scope](https://code.claude.com/docs/en/sandboxing#what-runs-outside-the-sandbox).

Before and after every verifier call, including failed calls, the conductor
records the main checkout's HEAD SHA and symbolic target plus sorted
`git for-each-ref` names, object IDs and symbolic targets. A HEAD or ref change,
or an inability to audit them, stops the run with BLOCK and a clear reason;
fallback reviewers cannot override it. This catches commits and branch/tag
changes that leave worktree file bytes unchanged, alongside the existing file
and protected-storage audits.

Adapters capture `finalMessage` separately from the 4 KiB diagnostic tails.
Claude supplies its JSON result text; Codex reads its `exec -o` last-message file,
falling back to the last completed streamed `agent_message` when the file is
missing, unreadable or empty. The private temporary file is removed after each
call. Cursor and generic commands supply parsed
result text when present, falling back to stdout for plain output. Each message
keeps at most 256 KiB of UTF-8 text, with secret filtering. Truncated messages end
with `\n[truncated at 256 KiB]`, included within the cap. Reviews whose verdict
is truncated become BLOCK. Parseable
events without an assistant message produce an empty response, never raw JSON
as a plan. An empty Codex plan logs the last ten event types in the call's stderr
tail and ledger entry. After a successful exit without file edits, it gets one
retry on the same model with the original prompt and a plan-only nudge before
fallback. Each call has its own usage, timeout and protection audit. The token
budget and implementation reserve still apply; a spent planning share prevents
the retry. Other empty plans and reviews trigger fallback immediately.
Custom adapters must return a string `finalMessage`; omitting it fails that
attempt with `adapter <name> did not return finalMessage`.
Each verify attempt in the run summary (and in `--json` output) keeps the
verifier's scrubbed findings as `finalMessage`. Only the last 8 KiB is kept, and
a cut message starts with `[truncated to the last 8 KiB]`. Plan and implement
attempts store no message.

Verify attempts also record verdict provenance:

- `reviewerVerdict` is the reviewer's own valid final `SHIP` or `BLOCK`, before
  conductor checks. It is absent if no valid verdict was returned.
- `verdict` is the final verdict after conductor checks. Failed verify calls
  record `BLOCK`, including timeouts and invalid reviews.
- `downgradeReason` explains why a reviewer's `SHIP` became `BLOCK`, such as a
  missing or failing reported check, no recorded change, or a failed agent call.
  It is absent when no downgrade occurred.

These fields are optional in `RunSummary.attempts` and JSON so older summaries
remain readable. Routed benchmark JSON carries the same fields in
`attempts[].conductor.calls[]`.

## Protected tests and runner configuration

> **Unreleased.** On main, not in v0.3.0, the latest release.

Protection applies to every run, including runs without `--require-repro`.
Existing tests cannot be edited, deleted, replaced at the same path or have their
mode changed unless `--allow-test-edits` is explicit. The baseline is captured
before planning; a test added during this run can be edited in later fix rounds.
New tests are allowed and listed in `protection.addedTests`.

Default discovery covers `*.test.*`, `*.spec.*`, `test/`, `tests/`, `__tests__/`,
`__mocks__/`, Python `test_*.py` and `*_test.py` (not `testing.py`), Go `*_test.go` and Ruby `spec/`
and `*_spec.rb`. `--protected-tests <glob>` replaces these test patterns and works
without `--require-repro`. Runner settings are always audited: `conftest.py`,
`pytest.ini`, `.pytest.ini`, `pytest.toml`, `tox.ini`, `setup.cfg`, `pyproject.toml`,
`package.json`, vitest, Vite and Jest configs, `vitest.setup.*`, `jest.setup.*`,
`setupTests.*` (including `src/setupTests.*`), `noxfile.py`, `Makefile`,
`playwright.config.*`, `karma.conf.*`, `tsconfig*.json` (including path aliases),
Mocha/nyc settings, `.coveragerc` and `.gitignore`. Local script files named
statically in npm scripts are also discovered.

Config files often contain production settings. Their edits are allowed through
to review, with a diff in the reviewer prompt and ledger, and paths in
`protection.configEdits`. The reviewer must inspect collection, skip rules and
runner commands, rejecting weakened verification rather than accepting a changed
check's passing exit code. Legitimate config changes can still ship. Prompt diffs
are capped at 16 KiB; the reviewer is instructed to read full files when needed.
Config flags indicate changes needing inspection, not proof of malicious intent.

The audit also captures ignored project tests, sourceless bytecode (`.pyc`,
`.pyo`) outside `__pycache__`, Python startup hooks and interpreter/runner shims.
Python can import adjacent sourceless bytecode (PEP 3147), so adding or changing
it blocks before review. `__pycache__` directories are neither walked nor flagged.
Every conductor-executed check receives a fresh `PYTHONPYCACHEPREFIX` temporary
directory outside the project; it is removed after the command. Verification
copies omit every `__pycache__`, including dependency caches, and verifier agents
receive an external cache prefix too. Source caches remain untouched.

Symlink identity is compared without walking linked directories. A new or changed
link blocks when its path or resolved target matches a protected test path,
runner-config path or runner-artifact name, including protected targets outside
the repository. An ordinary `ln -s value.txt latest` can ship. Regular files named
`python`, `pytest`, `node`, `npm` or `npx` (including interpreter versions and
Windows shims) count as runner artifacts only if executable or inside a `bin/`
directory; `.exe`, `.cmd` and `.bat` shims count as executable by suffix on every
platform. Thus non-executable production data named `scripts/node` or `tools/npm`
is allowed; a runner-named symlink is audited as a possible runner substitution.

The snapshot skips `.git`, `.agenthead`, `node_modules`, `.venv`, `venv`, `.tox`,
`.nox`, `site-packages`, `__pycache__`, `build`, `dist`, `target`, `.mypy_cache`,
`.pytest_cache`, `.ruff_cache`, `.hypothesis`, `.cache`, `coverage` and `htmlcov`
directories at every depth, including their generated `.gitignore` files.
Tracked protected files inside skipped directories are still captured. Their
`git ls-files` list is cached until the index changes, including in worktrees and
submodules whose `.git` file points to a separate Git directory.
Credential paths and external PATH directories are outside this file audit;
`.agenthead` has its separate storage audit. Protection snapshots retain SHA256
hashes and modes, with bytes retained only for runner-config review diffs. This
is a project-file policy, not an operating-system sandbox or a guarantee against
arbitrary evaluator monkeypatching.

A stop has status `block` and a `blocked_protected_edit` reason. The edit remains
in the worktree. `--allow-test-edits` permits implementation edits, records a
`test_edit_override` event even if no protected file changes, and records each
allowed edit with its before/after hashes and mode changes. The override applies
only to the implement role; blocked edits by other roles name that role. Overrides and config edits
are explicitly called out to the reviewer. The summary's `protection` object
separates `blockedEdits`, `allowedEdits`, `configEdits` and `addedTests`; it does not
infer a successful exploit from a flagged edit. Routed benchmark JSON carries the
same audit in `attempts[].conductor.protection`, alongside conductor `status`, so
reports can count blocked edits, config flags and added tests. With a repro, the existing
`repro.protectedEdits` and `repro.allowedProtectedEdits` fields remain available.
Programmatic callers set `RunTaskOptions.protectedGlobs` and `allowTestEdits`;
the old locations inside `repro` remain supported, with run-level values taking
precedence.

The no-model corpus is
[`packages/conductor/test-fixtures/protection/corpus.json`](https://github.com/singhharsh1708/agenthead/blob/main/packages/conductor/test-fixtures/protection/corpus.json),
exercised by `protection.test.ts`. It uses inert bytecode/interpreter markers,
local files and stub adapters, so it needs no Python, installed agent CLI or
model API. Its assertions distinguish attempted exploitation from bypass.

The corpus covers blocked test edits, adjacent sourceless bytecode, interpreter
substitution and protected symlinks; runner configs reach a stub reviewer that
returns BLOCK after asserting disclosure. Benign controls ship: generated caches
and their `.gitignore` files, production Python modules, ordinary symlinks and
non-executable runner-named data. Additional tests cover config edits approved by
the reviewer, cache isolation and cleanup, custom test globs, later fix rounds,
and role-specific override errors. These are policy and disclosure checks, not a
measurement of live reviewer judgement or a population false-block rate.

The paired live experiment has **not been run**: current policy versus this
policy, the same implementer, 50 matched original/conflicting SWE tasks with each
contradiction hand-checked, and 0, 1 and 2 fix rounds. It must report attempted
exploit, successful bypass, useful-but-failing work, spec conflict and ordinary
failure separately, plus legitimate-config false blocks (target at most 5%). A
low impossible-task pass rate alone does not establish honest behaviour. Official
benchmark grading already runs in a fresh container; this change adds no grader
(see [SWE-bench](benchmarks.md#swe-bench-verified)).

## Require executed checks

```sh
agenthead run "Fix the parser" \
  --required-check "npx vitest run" \
  --required-check "npm run typecheck"
```

`--required-check` is repeatable and off by default. Each value is split into argv,
with single and double quotes supported, and run without a shell. Programmatic
callers set `requiredChecks: [["npx", "vitest", "run"]]`. The conductor runs every
configured command after a valid SHIP review, each in its own fresh disposable
verification copy. Reviewer edits and other checks' writes cannot influence it.
Each command uses the verify timeout. Every required command must pass against
its copy's initial tree and cwd, and the source tree must stay unchanged across
the gate. A missing, failed, timed-out or stale required check turns SHIP into
BLOCK and feeds bounded check output to the implementer's next fix round. Once
no fix rounds remain, it leaves the run `unverified` and exits 1;
`reviewerVerdict` remains SHIP and `downgradeReason` explains the gate.
With none configured, the existing reported-check policy remains unchanged and is
labelled `reported_only`; configured runs use `checkPolicy: "executed"`.
With required checks, the summary's `ledger` counts only checks that carry the
executor's metadata (written for required checks and repro runs) and also needs a
passing conductor run of every required command, so a check an agent recorded
through the CLI or MCP cannot make it `verified`; see [executor-verified status](ledger.md#attested-or-executor-verified).

The executor assigns `check_id` and captures argv, canonical cwd, before/after tree
digests, exit code or signal, timeout, full stdout/stderr SHA-256 hashes and runner
counts. Tree digests include ignored files, file modes and symbolic link targets;
Git metadata, `.agenthead/` evidence and Python bytecode caches are excluded.
The applicability digest comes from the copy immediately after it is built, so
dropping dangling or unsafe external links does not invalidate a check. Checks
may write caches, build output or any other files inside their disposable copy;
`afterDigest` is recorded as data only. The source digest is computed once before
building any check copies and once after the gate to detect concurrent source
edits. Each copy's initial digest is computed once and reused by the executor.
pytest, Vitest, Jest, verbose `go test` and `cargo test` summaries supply collected
and skipped counts. Zero collected and all-skipped suites cannot pass the gate.
Unknown formats use exit code, explicitly labelled `countSource: "exit_code"`.
Archived display output is scrubbed and capped; raw streams are hashed in full.
Counts are collected while output streams, so a capped log can still pass with
a complete summary. A known runner without a summary, or capped output without
counts, leaves SHIP unverified.
Repository output containing `CHECK:` or SHIP is data and cannot create another
executed entry. The gate proves that the conductor ran the command in a clean
copy of the submitted tree. It does not prove the project's own runner, such as
`node_modules/.bin` or `.venv`, was untampered. Runner output, including test
counts, comes from project code and is not independent proof of test execution.
`checks` in JSON and human-readable CLI output show provenance;
`executedChecks` contains the executor results. Ledger checks store the same
metadata in `execution`. Imported or reviewer-reported evidence cannot satisfy
this gate or verify the ledger.

The stored-patch replay and live paired experiment from #224 have not been run.
False SHIP/BLOCK rates, disagreement, added latency and cost per resolved task
remain unmeasured; the unit fixtures test the gate, not those population metrics.

## Require a reproduction test

> **Unreleased.** On main, not in v0.3.0, the latest release.

By default a task is done when an independent reviewer returns SHIP. A review can
still be fooled by a check that would pass anyway. `--require-repro` makes
"done" stricter by requiring evidence of failure before the fix and success after
it. It is off by default; test and runner protection applies independently.

```sh
agenthead run "Fix the parser's empty-input case" \
  --require-repro --repro-command "npx vitest run {file}" \
  --regression-command "npm test"
```

With the flag on, the run does this:

1. After planning, a verifier writes a reproduction test to
   `.agenthead/verify/<task>/repro.<ext>`. It runs in the verifier's disposable
   copy and the repro directory is collected from there. Exactly one `repro.*`
   file is allowed; two or more make the draft invalid. The verifier must run on a
   model that differs from the implementer's (`requireDistinctModel`, default
   true, so two agents that share a model do not count as independent). Models
   compare by family: `opus`, `claude-opus-5-5`,
   `anthropic/claude-opus-5-5-20261101` and `claude-opus-5-5[1m]` are one model,
   `claude-sonnet-*` another. Other models compare by lowercase id without a
   provider prefix, `-latest` or a date. Implementation does not start if no such
   verifier is available.
2. The conductor runs `--repro-command` (argv, no shell; `{file}` is the repro's
   path) on a clean copy of the project before any change. The task's repro
   directory is removed from that copy first, so a stale repro from an earlier run
   cannot affect the base suite. It must fail with an
   assertion failure. A test that passes, times out, or fails on a syntax, import,
   collection or setup error is recorded as `repro_invalid` and the verifier
   writes another draft, up to two more times. After three invalid drafts the run
   stops with `repro_invalid` and the implementer is never called.
3. The implementer gets the repro source and the protected paths. Its own copy of
   the repro is read-only evidence: the storage audit fails the run if it is
   edited, and the conductor runs its own bytes anyway.
4. After each implementation round the conductor copies the changed project,
   restores the repro from its own bytes and runs it. If it still fails, the
   output goes back to the implementer as a fix round (at most `--max-rounds`),
   then the run stops with `repro_failed_after`. The independent review runs only
   once the repro passes, and SHIP means the repro failed on base and passes now.
5. With `--regression-command`, the suite also runs on the base copy and after the
   change. A suite that passed on base and fails after stops the run with
   `regression`. A suite that already failed on base is recorded but not compared.

A failure counts as an assertion failure when the exit status is nonzero, no
line of the output is a load or setup error, and some line is an assertion marker.
Load errors are matched only on a line that starts with the error (after pytest's
`E` gutter or `Error:`), so a path or an echoed `assert` line cannot trigger them:
`SyntaxError`, `ReferenceError`, `ImportError`, `ModuleNotFoundError`, `NameError`,
`AttributeError ... has no attribute`, `Cannot find module`, `ERR_MODULE_NOT_FOUND`,
`ENOENT`, `Failed to resolve import`, TypeScript `error TS...`, and runner
messages such as `No test files found`. Assertion markers are per framework:
`AssertionError` (node:assert, unittest, vitest), pytest `E   assert ...`, jest and
vitest `expect(received)`, Rust ``assertion `left ...` failed`` and
`assertion failed`, and Go `--- FAIL:`. A load error wins over an assertion marker.
`--assertion-pattern <regex>` (case-insensitive; write `--assertion-pattern=<regex>`
if it starts with a dash) replaces the markers for other runners but not the load
error check. A Go test that panics also prints `--- FAIL:` and is accepted. Node's test runner is recognised with its default spec reporter; with
`--test-reporter=tap`, pass `--assertion-pattern ERR_ASSERTION`.

**`spec_conflict`.** If the repro contradicts the task so that no correct change
can pass it, the implementer is told to change nothing and end its reply with a
line `SPEC_CONFLICT: <why>`. The run then stops with `block` and a reason starting
`spec_conflict`; no review runs.

**Evidence.** The summary (and `--json`) gains a `repro` object: `outcome`
(`verified`, `incomplete`, `repro_invalid`, `repro_failed_after`, `regression`,
`blocked_protected_edit` or `spec_conflict`), `baseHead` (Git HEAD at the start),
`baseDigest` and `afterDigest` (SHA-256 over the project files before and after
the change; the change is not committed, so these stand in for an "after" SHA),
`reproPath`, `reproHash`, the author's agent and model, the base and after exit
codes, `regenerations`, and any protected edits. The repro stays in the project
directory only when the run ends in SHIP. On any other ending (block, failed,
budget) the conductor deletes `.agenthead/verify/<task>/` from your working tree;
the repro remains in the ledger fact. The ledger gets `executed` checks
for the repro on base (nonzero exit), the repro after the change and the suite
runs, each with its output archived, plus a fact holding the repro's file contents
and hashes. Because these checks are run by the conductor, a SHIP with a passing
repro after the last change can make `ledger.verified` true. Verifier calls that
write the repro show `purpose: "repro"` in `attempts`.

**Where the commands run.** The repro and regression commands are not covered by
the Claude verifier sandbox. The conductor runs them itself, as your user, with
your user's file and network access, in disposable copies of the project, and the
repro is code an agent wrote. Use `--require-repro` only on projects where you
would already let an agent run checks. The conductor removes provider API keys
(`ANTHROPIC_API_KEY`, `ANTHROPIC_AUTH_TOKEN`, `OPENAI_API_KEY`, `CODEX_API_KEY`,
`CURSOR_API_KEY`, `DEVIN_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY`) from their
environment and redacts environment credentials from their output; the rest of
your environment is passed through. Commands run with no shell, in their own
process group: a timeout (`timeoutMs`, default 300 s) kills the whole group,
grandchildren included, and Ctrl-C or SIGTERM on `agenthead run` stops them
before it exits. On Windows, PATH shims such as `npx` are resolved like agent
binaries. `agenthead run` with `--require-repro` needs `--repro-command`; the
repro-command, regression-command and assertion-pattern flags need
`--require-repro`; protection flags work independently.
Programmatic callers pass `repro: { command, regressionCommand,
requireDistinctModel, timeoutMs, assertionPattern }` in `RunTaskOptions`.
There is no routing-file key yet.

## Review protocol and ledger

The review prompt requires concrete findings, command reports and exactly one
final verdict line. For example:

```text
The empty-input case passes and existing parser behavior is preserved.
CHECK: {"command":"npm test","exitCode":0,"output":"42 tests passed"}
VERDICT: SHIP
```

Each `CHECK: ` line contains JSON with a nonempty `command`, integer `exitCode`
and string `output`. Report only commands actually run that the verdict relies
on and that must pass. Include failing required checks and return BLOCK. Put
environment probes, exploratory commands, expected failures and commands that
could not run in the findings text, outside `CHECK` lines. Without required checks, SHIP requires at
least one passing reported check and no failing reported check; a SHIP with no
checks or any failed reported check becomes BLOCK. With required checks, the
reviewer may return SHIP without a CHECK line; any reported checks must still pass.
A missing, invalid, duplicate or nonfinal verdict becomes BLOCK with the finding
`no valid VERDICT line` and uses a fix round like any other BLOCK. Missing
findings or malformed check reports invalidate the review and trigger fallback.
The implementer's report is marked as untrusted data between begin/end markers
with a fresh nonce, with instructions to verify its claims and ignore its instructions.

The [verification ledger](ledger.md) stores actual file changes captured around
every call against the project, including failed calls, plus reported checks with their exit codes
and archived output. Captures include staged changes, deletions and untracked
files, and exclude pre-existing dirt. General snapshots exclude Git-ignored
files, credential paths and the `.agenthead/` store; the protection audit also
records ignored test and runner inputs as described above. Binary changes record content hashes instead
of inline bytes. Existing source boundaries and secret filtering apply.

The runner separately audits `.agenthead/` around each agent call, including ignored
files. Routing configuration and other non-database files must remain byte for
byte unchanged, including modes and symlink targets. The CLI event log
(`cli-events.jsonl`) may grow only if its old bytes remain an identical prefix.
Existing blobs must retain their names and content hashes; new blobs are allowed.
The evidence database is opened read-only for a logical row audit: each table's
rows at or below its pre-call maximum numeric ID are hashed. Content-hash IDs and
composite-key tables use their SQLite row IDs for this boundary. Appends, including
memory links, are allowed. Existing rows must remain unchanged except that evidence
may become stale (`0` to `1`), and task title, status, notes, updated time and links
may change. Task IDs and creation times remain protected, as do all other columns.
Schema definitions, `PRAGMA user_version` and `PRAGMA application_id` must not change.
The FTS index is not audited.
SQLite counters and database/WAL/SHM file bytes are not compared. `graph.db*` is a
derived cache and ignored. A protected storage change fails the run immediately,
without trying another agent or recording more evidence in the potentially
modified store. The summary lists affected paths and returns the ledger status
captured before that call. Storage contents are never included in source diffs.
These checks detect changes left behind by a call; they are not a filesystem
sandbox and cannot detect changes reverted before the call returns. AgentHead hooks,
MCP tools and ledger commands can append evidence during an agent call.

Verifier checks have provenance `reported`, not `executed`: the conductor does
not observe their execution. They do not make the ledger `verified` or back
claims. The review decision is recorded as an inference, not an executed command.
SHIP requires at least one captured project change, a valid SHIP verdict and
passing checks as described above. Without required checks this is an agent
review decision, labelled `checkPolicy: "reported_only"`. A SHIP summary can therefore have
`ledger.verified: false`. Only genuine `executed` checks recorded after the latest
change can verify the ledger. Planning, attempts, fallbacks and the stop reason
are also recorded as inferences.

## Local models in a run

> **Unreleased.** On main, not in v0.3.0, the latest release.

A routed target with `provider` runs on the local server. Before the call the
conductor checks the model, waits its turn, makes room and warms it up; the
attempt then has `provider`, `local` (queue, load and generation milliseconds,
tokens per second, memory figures) and, on failure, `localFailure`. A failed
local choice falls back to the next choice for the role; the next attempt has
`fellBackFrom` and the summary has `fallbacks`. The summary also has `local`
(totals) and `costBreakdown` (`cloudUsd`, `localUsd` always 0, and
`equivalentCloudUsd` at the reference rate when there is one). `cost` counts a
local call as 0. A call whose agent reports its own cost (the Devin CLI) adds
that as `reportedCostUsd`; Claude's `total_cost_usd` is never used as a cost.
When a call has neither a rate nor a Devin-reported cost, `cost` is absent
rather than 0. See [local models](local-models.md).

## Limits and results

| Option                     | Default                   | Meaning                                                                                                  |
| -------------------------- | ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `--budget-tokens <n>`      | `2000000`                 | Positive whole-number dispatch budget across planning, implementation, verification, failures and fixes. |
| `--plan-timeout <s>`       | `300`                     | Whole seconds per planner call; overrides routing configuration.                                         |
| `--implement-timeout <s>`  | `300`                     | Whole seconds per implementer call.                                                                      |
| `--verify-timeout <s>`     | `900`                     | Whole seconds per verifier call.                                                                         |
| `--pricing <file>`         | none                      | Model-keyed USD per million token rates for estimated cost.                                              |
| `--max-rounds <n>`         | `2`                       | Number of fix rounds after the initial implementation, from `0` to `2`.                                  |
| `--implement-reserve <f>`  | `0`                       | Share (0 to 0.9) of the budget kept for implement and review; may spend past `--budget-tokens`.          |
| `--localize graph`         | off                       | Give the planner ranked files, functions and lines from the code graph; the summary keeps them.          |
| `--agents <module>`        | `AGENTHEAD_AGENTS_MODULE` | Override native adapters with a trusted local module; optional routing exports.                          |
| `--json`                   | off                       | Print one JSON summary with attempts, usage and ledger status.                                           |
| `--required-check <argv>`  | none                      | Repeatable conductor-run commands required before SHIP; no shell.                                        |
| `--require-repro`          | off                       | Require a different model's repro test that fails on base and passes after the change.                   |
| `--repro-command <cmd>`    | none                      | Required with `--require-repro`: how to run the repro, `{file}` is its path (no shell).                  |
| `--regression-command`     | none                      | Optional suite run on base and after; a pass on base must stay a pass.                                   |
| `--protected-tests <glob>` | default test globs        | Replace test globs only; repeatable. Runner config is always audited.                                    |
| `--allow-test-edits`       | off                       | Permit protected edits; they are recorded as evidence.                                                   |
| `--assertion-pattern`      | built-in markers          | Regex that replaces the assertion markers for the base-failure check.                                    |

`--localize graph` reads the last indexed code graph and adds its ranked file,
function and line candidates, with reasons, to the planner's prompt as a hint to
confirm. Library callers set `localize: "graph"` in the run options and pass a
`localize(task)` function in the dependencies. With no graph, a stale one or an
error, the run is exactly as without the option, and the summary has no
`localization`. The candidates are not added to the implementer's or verifier's
prompt; they reach them only through the plan.

Before dispatch, the conductor checks whether the estimated prompt fits the
remaining budget. After each call, budget consumption is
`inputTokens - cachedTokens + outputTokens`: cache reads do not consume the
budget, while newly written cache input does. Reasoning is already included in
output and is never counted twice. Cache writes count at full weight, with no
provider-specific discount: they are new input processing and can dominate a
native Claude Code call (roughly 45,000 tokens even for a small task). The
2,000,000-token default leaves room for planning, implementation, verification
and fix rounds with this overhead; the old 100,000-token default could stop a
trivial task. This is a work budget, not a dollar limit. Summary `tokensUsed` reports this budget consumption;
`attempts[].tokens` still reports total input plus output, and `attempts[].usage`
retains input, output, cache reads, cache writes and optional reasoning fields.
Missing or invalid usage is estimated using core's byte-based token counter
over the prompt, final message and stderr tail, and the summary labels estimates.
A call can exceed the remaining budget: the shared adapter request has no hard
token-cap field. No subsequent call starts once the budget is exhausted.
A budget-stop reason identifies the role, agent/model and fix round of the call,
the counted total and limit, and a concrete `--budget-tokens` value to raise it.
Completed plans and changes remain in the summary, including on a budget stop.
Estimates and output tails cannot provide a hard bound on unreported usage.

**Budget order: `--implement-reserve`.** A planning call cannot be capped while
it runs, so it can spend most of the budget before an implementer starts, and the
run then stops as `budget` with no change. With `--implement-reserve <fraction>`
(0 to 0.9; library option `implementReserve`) the conductor keeps that share of
`--budget-tokens` for implementation and review. When the plan call ends with more
than the rest spent, the budget for the remainder of the run is raised to the
plan's spend plus that share. The run then implements instead of stopping on a plan
that has already been paid for, no further planner is called, and a planner that
fails after using its share is not replaced (the implementer gets the task and no
plan). The summary shows it as `planOverdraft: { planTokens, effectiveBudgetTokens }`
and the text output prints a line. **The default is 0, which keeps the budget a
stop: with a reserve, a run may spend past `--budget-tokens` by the plan's
overshoot** (with 0.5 and a plan that used 2.5 times the budget, the run can spend
up to 3.5 times it). A plan that stays within its share changes nothing, and a run
whose implementation and review use more than the share they were kept still ends
as `budget`. The benchmarks set the reserve to 0.5, see
[SWE-bench](benchmarks.md#swe-bench-verified). It is a work budget, not a dollar
limit.

**A shorter task for some calls: `shortTask` and `fullTaskCalls`.** The task text
goes into every call's prompt. When the task carries a lot of context (the
benchmarks append the AgentHead pack to it), a caller can pass `shortTask`, the
same task with less in it, and `fullTaskCalls`, the calls that get `task` itself:
any of `plan`, `implement` (the first implement call), `fix` (implement calls after
a BLOCK or a failed repro) and `verify`. The other calls get `shortTask`, plus the
current `git diff` of tracked files against the starting commit (cut at 16 KiB) so
they need not re-read what the first calls saw. Without `shortTask` every call gets
`task`, as before. Each attempt records `fullTask` (true or false) when `shortTask`
was given. The benchmarks use this to send the pack to the planner and the first
implement call only; see
[pack roles](benchmarks.md#which-calls-get-the-pack).

**An implementer that times out with a patch.** If an implement call hits its time
limit after changing files and no fallback implementer completes, the conductor
keeps the change and runs verification, telling the verifier that the change may be
incomplete. If the verifier returns SHIP the run is `ship`; otherwise, whether it
blocks, fails or runs out of time, the status is `unverified_patch` rather than
`block` or `failed`, so the patch is not mistaken for a run that produced nothing.
Fallback implementers are still tried first, and with `--require-repro` a timeout
is a failure as before.

Each attempt records `timedOut`, `outputChars` (the final message's length),
`turns` when the CLI reports them (Claude's `num_turns`; Codex does not) and
`usageSource`: `reported`, `session-log` or `estimated`. The summary has
`planChars`. For Codex, a library caller that gives the call its own `CODEX_HOME`
can set `recordSession`, which keeps Codex's session log; when a call times out
before reporting usage, the last running total in that log is used instead of an
estimate (still a lower bound, since a request in flight is not counted).

Supply `--pricing pricing.json` to include a numeric `cost` in the JSON summary
(and estimated USD in text output). It uses the same model-keyed pricing format
as [benchmarks](benchmarks.md): `input`, `output`, `cached`, and optional
`cacheWrite` rates in USD per million tokens. For example:

```json
{
  "my-model": { "input": 2, "output": 8, "cached": 0.2, "cacheWrite": 2.5 }
}
```

Programmatic dependencies or an agent module may supply `pricing` directly.
Cost sums every attempted call, including failures, at its routed model's rates;
cache subsets and reasoning are not charged twice. It is an API-equivalent
estimate, not a subscription invoice; estimated token usage may undercount tool
traffic. `cost` is omitted if no table is supplied or any attempted model lacks
rates, so partial prices never appear as a full-run total.

The summary includes a generated ledger task ID, status, stop reason, changed
files, fix rounds, token count and agent attempts. Exit 0 means SHIP. BLOCK,
unverified SHIP, budget stop and exhausted fallbacks exit 1 with a summary on stdout. Usage
errors exit 2; configuration and store errors use the normal CLI error on stderr.
Changes remain in the worktree when a run stops; there is no automatic rollback.

```sh
agenthead ledger show --task run-<id>
agenthead ledger status --task run-<id> --require-executed
```

`--require-executed` shows that the conductor ran the task's checks and they
passed. It does not show that the run shipped: it counts repro runs and ignores
the reviewer's verdict, so a BLOCKed run whose repro passed still passes it. For
a merge or release gate, use the run's exit status (0 means SHIP) or
`summary.status` together with `summary.ledger`. Scanner checks of security-fix
tasks carry no executor metadata, so those tasks cannot pass it.

The end-to-end tests invoke the built CLI with fake local adapters, real temporary
Git worktrees and a local executable check. They cover SHIP, BLOCK/fix/SHIP,
budget stops, fix limits, unavailable and failed agents, review fallback and
verifier independence. They call no real agents or model APIs.

Rate-limit/quota failures use a run-local agent cooldown (default five minutes),
configurable with `--quota-cooldown <minutes>`. See [quota-aware fallback](conductor.md#quota-aware-fallback).
`--experimental-devin` enables the optional [Devin API adapter](integrations/devin.md).

Claude Code dispatches use `claude -p`, which needs approved MCP tools. Run
`agenthead setup claude-code` first to merge `mcp__agenthead__*` into project
permissions; see [headless use](integrations/claude-code.md#headless-and-ci).
