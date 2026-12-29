# AgentHead benchmark harness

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

## Offline dry run

From the repository root:

```sh
npm run bench -- run --tasks packages/bench/tasks/dry-run --agent fake --fake-recover --repeats 3 --out report.json
```

This builds the harness and runs the local fake agent with no network access or API keys. It writes JSON to `report.json` and prints a side-by-side Markdown table. After `npm run build`, the same CLI is available as `npx agenthead-bench`; redirect its stdout to `report.md` to save the table. The seven bundled tasks produce 21 attempts per configuration, 42 total, with 9 successes per configuration. These synthetic results exercise the harness and do not measure a real coding agent's effectiveness.

The `incident-summary` fixture includes ten minutes of gateway and worker logs,
service configuration, operations notes and a short handoff, about 41,000
tokens in all. Two tasks share it. `incident-summary` copies the handoff in
`input.txt`; the task names that file, the only one AgentHead would keep in full,
so AgentHead sends no pack (a noop) and the fake gets baseline's input.
`incident-trace` asks for a line that exists only in the worker log and names
no file, so AgentHead packs the fixture within its adaptive budget and omits both
logs. With `--fake-recover`, each AgentHead `incident-trace` attempt recovers that
log, three recoveries across three repeats, and still sends about half of
baseline's input tokens, since baseline carries both logs. Without the option,
AgentHead fails all three `incident-trace` attempts: 6 successes against
baseline's 9, and 2 of 7 tasks solved against 3. Its cost per success stays
lower because the fake's failed attempts are cheap, so read the success columns
too. The five small tasks hold a few tokens each, under the noop threshold, so
18 of the 21 AgentHead attempts are noops; the report counts them.

## Running Claude

`--agent claude` drives a Claude model through the Messages API, with `@anthropic-ai/sdk`, on the bundled coding tasks. It spends real money.

```sh
export ANTHROPIC_API_KEY=...
npm run bench -- run --agent claude --budget-usd 5 --repeats 3 --cold-cache --stop-on-pass --edit-tool --prefix-cache --out claude.json > claude.md
```

- `--budget-usd` is required. It is a hard cap on the whole run, priced from the usage each response reports: no attempt starts once it is spent, and the agent stops before any model call that could take the run past it. A run that stops early says so on stderr, in the Markdown and in the JSON (`stopped`).
- `--budget` (default 1 USD) caps each attempt. An attempt that cannot afford another call ends there, and its check decides it.
- `--model` picks one of the models in the price table below (default `claude-sonnet-5-5`).
- `--tasks` defaults to `packages/bench/tasks/coding`; any task set works.
- `--cold-cache` is the default for comparisons, including library runs. Each attempt prepends a fresh UUID nonce to the very start of its task content, before the prompt and pack. The nonce stays fixed across that attempt's turns and retries, so automatic caching still saves work within an attempt, but later attempts cannot read its task-content cache. Use `--no-cold-cache` only to measure warm repeats explicitly.
- `--stop-on-pass` ends an attempt as soon as `run_check` passes, without a summary request. Later tools in the same response are skipped, so they cannot undo a passing change. Failed or timed-out checks let the loop continue. The runner still performs its final scoring check.
- `--edit-tool` offers `edit_file` alongside `write_file`. It takes `path`, `old_string` and `new_string`, replacing exactly one literal occurrence. Empty, absent or ambiguous `old_string` values are errors; an empty `new_string` deletes the match. It edits the full UTF-8 file, including text beyond the tool-output limit, with the same workspace and permission checks as `write_file`.
- `--run-command` offers Claude an argv-only `run_command` tool for local builds, tests and language runtimes. It is disabled by default; see "Repository checkout tasks" for its limits.
- `--prefix-cache` adds explicit 5-minute cache breakpoints to the final tool and the system prompt, alongside automatic conversation caching. The static prefix may be shared across attempts even with cold task content. Reservations include the prefix at the cache-write price on every request, including retries.

All five options apply equally to baseline and AgentHead, including AgentHead noops. Only cold cache is enabled by default; the other four flags are opt-in. The corresponding optional `RunConfig` fields are `coldCache`, `stopOnPass`, `editTool`, `prefixCache` and `runCommand`; reports include their resolved values. These are Claude loop options; the offline fake has no API requests or real prompt cache.

Before each call the agent reserves the most the call could cost: its prompt bounded at one token per byte (the previous prompt's exact count plus everything added since), all billed as cache writes, plus the full output allowance and 10% for US-only inference. On the bundled tasks with `claude-sonnet-5-5`, a first call reserves about $0.18 in baseline and $0.20 in agenthead, which also sends the pack ($0.23 with `--context-budget 4000`), mostly for the output allowance; later calls reserve more as the conversation grows. Leave room for that in both budgets. Dearer models need more: on `claude-fable-5-2` a first call reserves $0.74 to $0.80 ($0.93 with `--context-budget 4000`), so raise `--budget` above its default of 1 USD.

### What the agent gets

Both configurations get the same system prompt, the tools `list_files`, `read_file`, `write_file` and `run_check`, at most 30 model turns per attempt (retries share a turn), 16,000 output tokens per call, effort `medium`, the model's default adaptive thinking, and automatic prompt caching with the default 5-minute lifetime. They differ only in the first message and one tool:

- `baseline` sends the task prompt alone, and the agent explores the repository with the file tools.
- `agenthead` sends the prompt followed by the attempt's pack, from core `buildPack` with the attempt's store: each file in full or as a view, and one line listing the omitted paths. It shows no recovery handles, as each would add dozens of tokens to every turn. Instead it adds a `recover` tool that takes a path the pack shows as a view or lists as omitted, and reads the original behind its handle through core, counted as a recovery; a path the pack does not hold, or shows in full, is an error and not a recovery. When the pack is a noop (see "Context configurations"), an AgentHead attempt sends the same task content and tools as baseline: the prompt alone, and no `recover` tool. In cold-cache mode, each still has its own attempt nonce.

`run_check` runs the task's hidden check on a throwaway copy of the workspace and reports only whether it passed, failed or timed out; nothing the check writes reaches the agent. The file tools are confined to the attempt's workspace with core's `WorkspaceBoundary`: absolute paths, `..` and symbolic links cannot lead outside it, writes refuse symbolic links, `--permissions read-only` refuses writes, and tool output is cut at 100 KB.

An attempt ends when the model replies without tool calls, reaches its output or turn limit, cannot afford another call, or passes `run_check` with `--stop-on-pass`. A refusal (`stop_reason: "refusal"`) fails the attempt as an adapter error. Server-side refusal fallbacks are left off: they would finish the turn on another model at that model's prices, so the run would no longer measure the selected model.

### Cost

Cost comes only from the `usage` of each response: uncached `input_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens` and `output_tokens`. They are priced from the list prices built into `claudePricing`, in USD per million tokens, read from <https://platform.claude.com/docs/en/about-claude/pricing> on 2026-12-04:

| Model               | Input | 5-minute cache write | Cache read | Output |
| ------------------- | ----: | -------------------: | ---------: | -----: |
| `claude-sonnet-5-5` |     2 |                 2.50 |       0.10 |     10 |
| `claude-opus-5-5`   |     4 |                    5 |       0.20 |     20 |
| `claude-fable-5-2`  |     8 |                   10 |       0.20 |     40 |
| `claude-sonnet-5`   |     2 |                 2.50 |       0.20 |     10 |
| `claude-opus-5`     |     5 |                 6.25 |       0.50 |     25 |

These are Anthropic API prices for standard, global inference, and every request asks for global inference (`inference_geo: "global"`), so a workspace whose default is US-only inference is still billed at these prices; a workspace that does not allow global inference rejects the requests. A response billed any other way (another inference geography, priority tier, fast mode or 1-hour cache writes) stops the run, as the table cannot price it. Update the table when prices change.

The SDK client makes no retries of its own, so every request is one that the budget saw. The agent retries a call itself, at most twice, after a dropped connection, a timeout, or a 408, 409, 429 or 5xx response, waiting as long as the response asks (up to a minute) or 0.5 s, then 1 s; every retry is reserved like a first try. A call that timed out or lost its connection may still have been billed without reporting usage, so it is charged its whole reservation, recorded as `unreportedCost` and counted against both budgets.

### The API key

The key is read only from `ANTHROPIC_API_KEY`, never from `ANTHROPIC_AUTH_TOKEN` or `ant` login profiles. It is not logged: the SDK client logs at `warn` whatever `ANTHROPIC_LOG` says, errors are rethrown with the key redacted and without the SDK error attached, and checks run without it in their environment. Rejected credentials (401), denied access (403) and an unknown model (404) stop the run at the first attempt. The checks run code the model wrote, so read "Task sets are trusted code" before a run.

## Running Codex

`--agent codex` runs an installed Codex CLI using its existing login. It never
calls a model SDK in the harness. Install Codex separately, run `codex login`,
and complete the login before starting a benchmark. A real run contacts the
model service and consumes your plan's usage allowance. The tests use only a
mocked executable and require no login or network:

```sh
npm test -- packages/bench/src/codex.test.ts
```

Build and make `agenthead-mcp` available, then choose the exact model and reasoning
effort supported by your Codex account:

```sh
npm run build
npm link --workspace packages/mcp
# First create codex-prices.json as described below.
npm run bench -- run --agent codex --model YOUR_MODEL --effort medium --pricing codex-prices.json --repeats 3 --max-attempts 100 --attempt-timeout 300 --cold-cache --stop-on-pass --out codex.json > codex.md
```

The coding task set is the default. `--tasks` selects another trusted task set.
`AGENTHEAD_BENCH_CODEX_BIN` overrides the `codex` executable, and
`AGENTHEAD_BENCH_MCP_BIN` overrides `agenthead-mcp`; either accepts an absolute path,
including paths with spaces. Relative paths containing a separator are resolved
before entering the attempt workspace. Bare names are resolved through `PATH`.

### Configuration and fairness

Each attempt starts this command in its fresh workspace, writes the complete
prompt to stdin, then closes stdin. This avoids argument-size limits and keeps
leading dashes in task text from being parsed as options (Codex 0.166):

```text
codex exec --json --ephemeral --skip-git-repo-check -s workspace-write -m YOUR_MODEL -c model_reasoning_effort=medium -
```

Both configurations use exactly the same model, effort, sandbox mode, task
prompt, cold-cache setting, timeout and stop-on-pass policy. `--permissions
read-only` selects Codex's read-only sandbox on both sides instead. The
fairness test compares the actual captured argument arrays, stdin and initial
workspace contents. Baseline has no MCP registrations. AgentHead adds only these
configuration overrides before the
final `-` argument:

```text
-c mcp_servers.agenthead.command="/path/to/agenthead-mcp"
-c mcp_servers.agenthead.args=["/path/to/attempt"]
```

AgentHead appends the same pack rendering as Claude: full files, compressed views
and an omitted-path list, without long recovery handles. A noop adds no pack.
AgentHead still registers MCP for a noop. The attempt's `.agenthead` store lives
outside the agent workspace on both sides and contains the evidence and
archives used to build that pack. MCP serves the attempt directory, with file
sources prefixed by `workspace/`, so it can search that original evidence and
recover its handles; the runner counts those recoveries.
MCP's `recover` accepts the file path as its evidence `id`, or a handle from
`pack`. Codex can also read the workspace using its native tools; native shell
reads are not counted as AgentHead recoveries.

The adapter creates a separate `CODEX_HOME` for every attempt and copies only
`auth.json` from your configured `CODEX_HOME` (default `~/.codex`). This requires
a file-backed login; missing or invalid `auth.json` stops the run before Codex
starts and asks you to run `codex login` with file-backed credentials. Auth
errors in stderr or JSONL events also stop the run and request `codex login`.
Personal configuration, skills, sessions and MCP registrations are not copied.
API-key environment variables are removed so
an existing login is used. Fixtures containing `.codex` are rejected, keeping
project configuration from introducing MCP servers into baseline. The
isolated login copy is deleted with the attempt. Before cleanup, any changed,
valid JSON credentials are written back atomically to the original file,
preserving its permissions, including after failure, timeout or CLI SIGINT /
SIGTERM. This preserves rotated refresh tokens for subsequent attempts and
your next Codex session. Host-managed Codex policies still apply: use a machine
whose policies allow the selected sandbox and the AgentHead MCP server.

`--cold-cache` prepends a fresh attempt nonce with the same shared helper as
Claude; `--no-cold-cache` explicitly allows task cache reuse. Codex may cache
its own static prefix. `--stop-on-pass` checks at each `turn.completed` boundary
and kills the process group after a passing check. Unlike Claude's tool loop,
Codex does not get a hidden `run_check` tool or check output; native `exec`
usually completes one turn and exits. Checks use the runner's existing
throwaway workspace and private task copies, including final scoring.
`--edit-tool` and `--prefix-cache` are Claude-only and are rejected for Codex.

### Limits and token accounting

`--max-attempts` defaults to **100 total attempts**, including both sides and
all repeats, and cannot exceed 100. A run planning more attempts than its cap
is rejected before any executable starts, preserving complete comparison
pairs. Reduce tasks/repeats to fit. `--attempt-timeout` defaults to **300
seconds**, must be positive, and cannot exceed 600 seconds. At the deadline
the harness sends SIGTERM to Codex's process group, waits two seconds for
shutdown, then sends SIGKILL to that group. This reaches subprocesses and MCP
servers that remain in the group; processes that create a separate session or
process group can escape it. On Windows, signals target the direct child.
The attempt records `reason: "timeout"` and retains usage already reported.
SIGINT and SIGTERM also kill active agent groups and remove temporary directories. Checks
have their own existing `--check-timeout` limit. These limits apply equally to
both configurations; Codex's internal model calls are not individually driven
by the harness.

Each `turn.completed` JSONL event contributes one `requests` entry and its
`usage` to cumulative input, cached input, cache-write input, output and
`reasoningTokens`. Input already includes its cache subsets, and reasoning is
a subset of output, so neither is added twice. Optional cache-write and
reasoning counters default to zero when the CLI omits them. The report records
turn counts and puts all token categories beside each other. `turn.started`
and failed turns preserve incomplete-request telemetry. Unknown events,
non-object JSON and malformed JSONL lines are ignored; missing or inconsistent
completed-turn usage fails the attempt rather than counting a free success.
Usage already measured survives malformed usage, failed exits and timeouts.
An incomplete turn has `usageReported: false`; its actual usage is unknown.
Raw Codex stdout and provider event error text are not included in reports.
Failed attempts retain up to 4 KiB of stderr diagnostics, with known login
credentials, API keys and token patterns redacted. A truncated first line is
discarded to avoid exposing partial credentials.

### Estimated API-equivalent cost

Codex requires `--pricing` and an explicit `--model` and `--effort`. The price
table is model-keyed JSON, in USD per million tokens, using the shared pricing
parser and calculator. Populate it from the API prices applicable to your
model and account, recording the source and date alongside the file. No
built-in Codex prices are assumed. For example, this table is **synthetic for
testing**, not a claim about any model's current price:

```json
{
  "YOUR_MODEL": { "input": 2, "cached": 0.5, "cacheWrite": 3, "output": 8 }
}
```

The formula is the same as in "Pricing and run settings" below. `cacheWrite`
is optional and defaults to the input rate. Reasoning tokens are already
priced as output. JSON has `costBasis: "estimated"`; Markdown labels both
cost columns "Estimated" and explicitly says that **subscription runs have
no per-call bill**. These figures compare API-equivalent token costs and are
not subscription invoices. Unreported usage is excluded and may make an
interrupted attempt's estimate incomplete.

Codex cannot reserve or limit the cost of its internal model calls.
`--budget-usd` stops new attempts once reported API-equivalent estimates reach
the cap; an individual attempt can overshoot it. The attempt and wall-time
limits also bound a run. `--budget` defaults to unlimited for Codex so the price
table does not decide success. An explicit `--budget` sets a post-run acceptance
threshold on the estimate. The library represents an unlimited threshold as
`RunConfig.budget: Infinity`, serialized as `config.budget: null` in JSON.
The other library settings are `RunConfig.effort`, `maxAttempts`,
`attemptTimeoutMs` and `runBudget`. Effort is validated against Codex 0.166's
values: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` and
`persistent`; model support can be narrower. `CodexAgentAdapter` implements
the existing `AgentAdapter` interface.

## Routed team against a single model

`--agent team` and `--agent single` run every task through conductor's
`runTask`: plan, implement, then a fresh verification call, with up to two fix
rounds. The CLI ships conductor's Codex and Claude Code adapters, using native
authentication; it uses no model SDK. **Real commands below consume your agent usage.**
Tests use injected adapters and fake native binaries; they never call real agents or model APIs:

```sh
npm test -- packages/bench/src/routed.test.ts packages/bench/src/routed-native.test.ts packages/bench/src/routed-docs.test.ts
```

Pass `--routing <file>` with exactly three role targets. This benchmark format
fixes the assignments for every task; it is distinct from core's project
`.agenthead/routing.json` profiles/classes format. Targets use core's existing
validation (`agent`, `model`, `effort`); verifier effort must be medium or high.
Use `agent: "claude-code"` for Claude Code, including `claude-haiku-5-5`,
`claude-sonnet-5-5` and `claude-opus-5-5`. For example, a Claude team routing file is:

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

Mixed routing also works: replace `verify` with
`{"agent":"codex","model":"gpt-6.2-astra","effort":"high"}` to verify Claude work
with Codex. For a Claude single-model control, give all three roles the same
Claude agent/model, with medium or high verifier effort. Authenticate each CLI
used by your routing before running the benchmark. `--agent claude` remains the
separate Messages API benchmark; Claude Code is selected through routing JSON.

The shipped files are:

| File                                                     | Plan                        | Implement                   | Verify                      |
| -------------------------------------------------------- | --------------------------- | --------------------------- | --------------------------- |
| [`team.json`](../../bench-results/routing/team.json)     | Codex `gpt-6.1-sol`, low    | Codex `gpt-6.1-sol`, high   | Codex `gpt-6.2-astra`, high |
| [`single.json`](../../bench-results/routing/single.json) | Codex `gpt-6.2-astra`, high | Codex `gpt-6.2-astra`, high | Codex `gpt-6.2-astra`, high |

Team passes these fixed preferences through core's `routeTask`, requires a
verifier with a different agent/model identity, and disables model fallbacks
so the experiment measures exactly the configured models. Single requires the
same agent and model for all three roles. **Single uses self-verification by
the same model**, in a separate fresh call and disposable workspace; it does
not reuse the implementation conversation. This is an explicit benchmark
control in conductor; normal conductor runs and core routing still enforce
independent verification. Both modes use the same plan/review prompts, limits
and fix loop.

Each Codex role starts a new ephemeral process and login-only `CODEX_HOME`.
Personal config, sessions and skills are not copied. Rotated credentials are
preserved before deleting the copy, including on failure and interruption.
Each Claude role starts a new process with a fresh UUID session and
`--no-session-persistence`, retaining native login/API-key authentication.
`--setting-sources ""` excludes user, project and local settings, and
`--strict-mcp-config` restricts MCP to the explicit benchmark configuration.
Claude verification uses conductor's sandbox settings and policy probe; if
the sandbox cannot be confirmed, it falls back to read-only with Bash denied.
No unrestricted Bash permission is added.
The binary overrides `AGENTHEAD_BENCH_CODEX_BIN`, `AGENTHEAD_BENCH_CLAUDE_BIN`
and `AGENTHEAD_BENCH_MCP_BIN` apply. Baseline has no MCP registration; AgentHead gets the
same initial pack and MCP recovery store as the existing Codex benchmark,
including noops. Fixture `.codex` configuration is rejected. Temporary Git
metadata replaces any fixture metadata so conductor can snapshot changes and
create disposable reviews. All evidence remains outside the agent workspace.

First build and expose `agenthead-mcp` as in "Running Codex". Create a single
`codex-prices.json` containing **every routed** model ID, in the model-keyed format
under "Estimated API-equivalent cost"; record the applicable pricing source
and date alongside it. Claude Code usage includes uncached input, cache reads,
cache writes and output; costs use your `--pricing` rates, including `cacheWrite`
for cache creation. The native CLI's reported dollar total and the API adapter's
built-in Claude prices are not used. There are no assumed current prices. Then run the
coding tasks, using identical flags and the same task set on both sides:

```sh
npm run bench -- run --agent team --routing bench-results/routing/team.json --pricing codex-prices.json --tasks packages/bench/tasks/coding --repeats 3 --cold-cache --budget-tokens 100000 --max-rounds 2 --attempt-timeout 1800 --max-attempts 100 --out team.json > team.md
npm run bench -- run --agent single --routing bench-results/routing/single.json --pricing codex-prices.json --tasks packages/bench/tasks/coding --repeats 3 --cold-cache --budget-tokens 100000 --max-rounds 2 --attempt-timeout 1800 --max-attempts 100 --out single.json > single.md
npm run bench -- compare --team team.json --single single.json --out comparison.json > comparison.md
```

Every run retains the existing `baseline` and `agenthead` context configurations.
`compare` places **team vs single side by side within each context**, overall
and per task, with estimated cost per success, successes/attempts, success
rate, total and mean wall time, rounds and fix rounds. Cost per success counts
spend on failures and is `n/a` when there are no successes. It checks matching
settings, per-model pricing, task identities and content fingerprints of the
prompts, fixtures and hidden checks. Early stops remain labelled and may have
unequal attempt counts; do not interpret them as a complete paired comparison.

The existing hidden scoring check decides success from an isolated copy of
the final implementation workspace. Its code, expected answers and output
never enter any role's prompt; no hidden check runs between conductor roles.
Verifier checks are the agent's own visible project checks. SHIP and BLOCK
are recorded review decisions, separate from scoring: a SHIP can fail the
hidden check, and a BLOCK can pass it. Adapter errors, timeouts and token
budget stops fail as in other agents and retain usage. An explicit USD
`--budget` remains the runner's post-attempt acceptance threshold; the default
is unlimited (`null` in JSON).

Per attempt, `conductor` records `status`, `reason`, `verification`,
`tokensByRole`, `estimatedUsage`, `rounds`, `fixRounds`, and `calls`. Each call
records its role, agent, model, round, input/output/cache/reasoning usage, total
tokens, estimated-usage flag, estimated USD cost, elapsed milliseconds, exit
code and effective SHIP/BLOCK verdict when available. Costs use each call's
model rates through the shared calculator; cached input and reasoning subsets
are not charged twice. Missing/invalid usage is estimated by conductor from
visible prompt/output text and labelled; it can undercount tool traffic.
These are **estimated API-equivalent costs, not subscription invoices**.
Request-level API telemetry remains empty for these native calls.

`--budget-tokens` defaults to 100,000, across all roles and fixes (2,000,000 for
`swebench run`, where one plan call can count 85,000), and
`--max-rounds` defaults to 2 (range 0–2, excluding the initial round).
`--repro-command "<cmd {file}>"` (team only) makes the conductor require a repro
test from the verifier model that fails on base and passes after the change.
Routed reports show verified successes and cost per verified success: attempts
that passed the hidden check, ended with a conductor SHIP and, when a repro was
required, verified it.
`--plan-timeout`, `--implement-timeout` and `--verify-timeout` (seconds) set each
role call's limit (defaults 300, 300 and 900; `swebench run` uses 600, 1500 and
900), within what is left of the attempt's time.
`--attempt-timeout` for team/single defaults to 1800 seconds (3600 for
`swebench run`), must be positive,
and cannot exceed 3600 seconds. The deadline covers the whole conductor run
(plan, implement, verify and up to two fix rounds), shared by all role calls
in an attempt; Git snapshots/copies and the final scoring check can add
overhead. Checks retain their separate timeout. `--max-attempts` defaults to
100, maximum 100, counting both context configurations. `--budget-usd` is an
estimated run cap checked between attempts and can overshoot within one.
Cold cache defaults on: a fresh task nonce is reused across that attempt's
roles/fixes and differs across attempts; static CLI prefixes can still cache.
`--model` and `--effort` are replaced by routing targets. `--stop-on-pass`,
`--edit-tool`, `--prefix-cache` and `--fake-recover` are rejected, so hidden
scoring cannot bypass fresh verification.

### Repeating on a large repository and publishing

After the coding-task comparison, create a trusted local task set using the
same `task.json` format described below. Point `fixture` at a pinned local
snapshot of the large repository, prepared with its offline dependencies;
keep the hidden check and expected answers outside that fixture. This fixture
workflow downloads no repository; alternatively, use the pinned repo-task
workflow below. Record the repository commit, snapshot preparation,
task prompts, check prerequisites and run settings alongside the reports.
Use the same snapshot/task set for both modes, change `--tasks` in the three
commands above, and keep the large-repository reports separate from the small
coding suite. Fit tasks × repeats × 2 within 100 attempts, and use the same
limits for both sides. Fixtures, reviews and scoring all copy the repository;
account for local disk space and copy time.

Commit the unedited `team.json`, `single.json`, `comparison.json` and their
Markdown companions under a dated `bench-results/YYYY-MM-DD-team/` directory,
with commands, source revision, pricing provenance and limitations. The docs
site discovers the comparison JSON at its build revision and renders team and
single columns without mixing them with the earlier baseline/AgentHead studies.
See [the site method](../../docs/benchmarks.md#routed-team-vs-single-model-method).
This section specifies the method only; it claims no measured routed-team
or large-repository results.

Library callers use `new RoutedAgentAdapter("team" | "single", adapters?, signal?, localModels?)`
with `RunConfig.routing`, `pricing`, `budgetTokens` and `maxRounds`. The optional
adapters implement conductor's `AgentAdapter` interface (for custom agents or
offline tests). Benchmarks read no `routing.json`, so `localModels` (a
`LocalModelManager`) is how to set RAM for local models in a VM or container. The CLI supports Codex and Claude Code, including mixed routes.
`buildRoutedComparison(team, single)`,
`renderRoutedComparison` and the shared `serializeReport` produce comparison
artifacts without executing agents.

## Coding tasks

`tasks/coding` holds ten small repositories, five in TypeScript (`group: typescript`) and five in Python (`group: python`), each with a bug or missing feature described like an issue.

| Task                     | Repository            | What needs to change                           |
| ------------------------ | --------------------- | ---------------------------------------------- |
| `invoice-tax`            | invoicing library     | tax discounted lines on their net amount       |
| `retry-backoff`          | HTTP client           | retry delays that follow the retry policy      |
| `csv-quoted-fields`      | CSV importer          | RFC 4180 quoting                               |
| `flag-rollout`           | feature flag SDK      | even rollout buckets that match the other SDKs |
| `order-pagination`       | orders API            | cursor pagination                              |
| `inventory-reservations` | warehouse stock       | repeatable release and fulfilment              |
| `slug-accents`           | static blog           | slugs that keep accented letters               |
| `settings-merge`         | settings loader       | layers that merge instead of replace           |
| `rate-limit-refill`      | API gateway           | continuous token refill, capped                |
| `markdown-toc`           | documentation builder | no code-block headings, unique anchors         |

Each repository also holds docs, other modules, sample data and a changelog that the task does not need, from about 6,900 to 18,500 tokens in all. That is above the noop threshold and no prompt names a file, so AgentHead packs every task, and the pack has to choose, both at the adaptive budget (1,000 tokens for all ten) and at `--context-budget 4000`. A hidden `check.mjs` or `check.py` beside each fixture decides success. It is not in the workspace, and the agent learns only its outcome through `run_check`. TypeScript checks transpile the workspace into a temporary directory (`ts-harness.mjs`) with the `typescript` package, which their manifests list in `checkModules`, and Python checks run `python3 -I -B`, so checks are offline and deterministic, and leave no files behind; they need Node and Python 3. Each check runs from a private copy, away from the task set (see "Task sets are trusted code"). Each task's `solution/` holds a reference fix, which the tests apply to confirm the task fails as shipped and passes once fixed.

## Context configurations

Every task/repeat runs twice with fresh fixture copies and independent core `EvidenceStore` instances:

- `baseline` sends the prompt and raw fixture text, without packing. The Claude and Codex agents send the prompt alone and explore instead (see their running sections).
- `agenthead` sends the prompt and the result of core `buildPack`, always passing the attempt's store. Compressed and omitted items carry durable recovery handles. When the pack is a noop, it sends baseline's input instead.

Both configurations snapshot UTF-8 fixture files without NUL bytes in stable path order, using core's secret filtering and path exclusions. `.git`, `.agenthead`, `node_modules`, and binary files are skipped. Expected answers and check scripts outside the fixture are not input context. For all agents, the store lives outside the agent's workspace. Codex AgentHead serves that external store through MCP. All stores are removed with the attempt.

`--context-budget` sets the AgentHead evidence-text budget. The default, `adaptive`, gives `buildPack` no budget, so core sizes it from the candidates (one token in twenty, from 1,000 to 4,000) and decides when a pack would not pay: candidates that are all files under 6,000 tokens, or a task that names every file the pack would keep in full, get no pack (see the [core README](../core/README.md)). A number, zero included, packs to that budget every time, with no noop, as before this option existed. The budget is separate from the USD `--budget`. Core can exceed the context budget for pinned evidence; the prompt, file labels, the omitted list and other metadata are outside core's evidence budget. Tiny fixtures are noops under `adaptive` and may fit entirely under a number, so both configurations can have identical usage. The bundled `incident-trace` task exercises packing. The fake estimates tokens from the complete prepared input, including metadata, with a fixed cached prefix and output. It copies `input.txt` to `answer.txt`, unless the prompt quotes text in backticks: then it writes the first line containing that text from the files the prompt names ("the worker log" names `logs/worker.log`), reading only its prepared input. `--fake-recover` (or `RunConfig.fakeRecover: true`) lets it first recover each such file that AgentHead shows as a view or omits, adding the recovered text's estimated tokens to usage. It recovers nothing else, so copy tasks and named files that fit whole cost no recoveries. Baseline attempts have no packed handles to recover.

`--pack-layout ranked|edges|descending` sets the order of the AgentHead pack (`RunConfig.packLayout`; default `ranked`, unchanged) and `--recite` (`RunConfig.recite`) adds a request to list the evidence items used (the `<file path=...>` paths) after the task. `descending` is an experimental control for the A/B (strict rank order, omissions last, task last), not a recommended mode. With `edges` or `descending`, the Claude, Codex and routed prompts put the task after the pack. Only the order changes, so a paired A/B runs the same tasks and pack contents under two layouts; compare the reports with the same `--context-budget`. The fake agent still reads its prepared input from the end, so for it only the item order changes. Both options are recorded in the report config, and routed comparisons require them to match.

`--pack-size adaptive|fixed|minimal` (`RunConfig.packSize`) sizes the AgentHead pack: `fixed` fills `--context-budget` as before, `adaptive` treats it as a ceiling and stops when relevance drops, `minimal` sends only the localized files up to 1,500 tokens. For routed runs (`--agent team` or `single`) `--reuse-session on|off` (`RunConfig.reuseSession`) resumes the implementer's Claude Code session for fix rounds, and `--prompt-order stable|legacy` (`RunConfig.promptOrder`) puts what repeats first in each prompt so a provider cache can reuse it. The routed defaults are `adaptive`, on and `stable`; the others default to `fixed`. See [pack size, session reuse and cache-stable prompts](../../docs/benchmarks.md#pack-size-session-reuse-and-cache-stable-prompts). The report config records them and routed comparisons require them to match.

## Offline target-selection check

After building, run `npx vitest run packages/bench/src/pack-evaluation.test.ts --reporter=verbose`
to evaluate selection without an agent or model API. It uses only each coding
task's prompt and fixture, then compares included file paths with the paths under
`solution/`; solution contents never enter the pack. It reports each target as
`full`, `view` or `omitted`, and requires at least 8 of 10 tasks to include their
targets. The test runs both without a graph and with an existing Tree-sitter
index. Context preparation reads an existing workspace `.agenthead/graph.db` without
creating or refreshing it.

The calibrated adaptive pack includes 8/10 targets in both modes: seven full
files and an excerpt of `stockroom/inventory.py`. `flag-rollout` and
`settings-merge` remain misses. This measures target presence, not task success.
Core estimates one token per three UTF-8 bytes (about a third more for ASCII
code than the old four-character estimate); exact model counts still require
an injected tokenizer. Source reservations and excerpts stay within the text
budget, with pinned evidence the only allowed overflow.

## Reading the report

The JSON report records the run settings as `config`, every attempt as `attempts`, and summaries for the run (`summary`), each group (`groups`) and each task (`tasks`). Each summary has adjacent `baseline` and `agenthead` objects containing `attempts`, `successes`, `successRate`, `totalCost`, `costPerSuccess`, `inputTokens`, `outputTokens`, `cachedTokens`, `cacheWriteTokens`, `unreportedCost`, `recoveries`, `noopAttempts` (attempts in which AgentHead sent no pack, always 0 for baseline) and `wallTimeMs`. `unreportedCost` is the part of the cost charged for calls that reported no usage (see "Cost"). Token, recovery and wall time totals include failed attempts. The Markdown table places baseline and AgentHead metrics side by side at each level, with wall time in seconds, and a line under it says in how many attempts AgentHead sent no pack.

Each Claude or Codex attempt also records `turns` and a `requests` array in API request order. Each request records `turn` (starting at 1), `inputTokens` (total input, including both cache subsets), `cachedTokens` (cache reads), `cacheWriteTokens`, `outputTokens`, `unreportedCost` and `usageReported`. Retries share the same logical turn and have separate entries, so `requests.length` can exceed `turns`. A request that fails without usage has `usageReported: false` and zero token fields, which mean unknown usage rather than a measured zero; connection failures retain their full reservation in `unreportedCost`. Logs and turn counts survive adapter errors and budget stops. An attempt stopped before its first request has zero turns and an empty log; attempts for adapters that record no API requests, including the fake, also have zero turns and an empty log.

Each attempt records `configuration` (`baseline` or `agenthead`), task ID, group, repeat number (starting at 1), input/output/cache-read/cache-write tokens, `recoveries`, `noop` (AgentHead sent no pack, so the attempt got baseline's input), cost in USD, elapsed milliseconds and the check outcome. An adapter failure or budget stop also retains its message in `error`, alongside `reason: "agent_error"` or `reason: "budget"`, in the JSON report, and the Markdown lists each such attempt with its message under "Adapter errors" after the summary lines. Elapsed time covers the agent and its check. Recoveries include core `recoveryStats()` for that attempt's store; adapters call `context.recover(handle)`, which delegates to core `recover`. The Claude loop also counts each `read_file` call for a path the sent pack omitted, including normalized spellings such as `./src/file.ts` and failed reads. These reads return current workspace content, while `recover` returns the archived original. Reads of full files, views, newly created files, baseline files and noop context do not add recoveries. Successful reads and failed recovery calls both count, including when the agent later fails. Packing or creating a handle does not count as a recovery.

Each passing task repeat counts as one success. Within each configuration, success rate is successes divided by attempts. **Cost per success = total cost of all attempts, including failures, divided by successful task attempts.** The JSON field is `costPerSuccess` and the Markdown columns are "baseline Cost per success (USD)" and "agenthead Cost per success (USD)". Both formats show `n/a` when there are zero successes. Empty configurations have zero counts, a success rate of zero and `n/a` cost per success.

In the JSON, `cost`, `totalCost` and `costPerSuccess` are rounded to 12 significant digits so that float noise (such as `0.30000000000000004`) does not show up in diffs. The Markdown table uses 8 significant digits. Token counts are exact.

Each task row also has `passedAny` (at least one attempt passed) and `passedAll` (every attempt passed). The overall summary adds `tasks` (tasks run) and `tasksSolved` (tasks with `passedAny`). The Markdown shows the same as "Passed any" and "Passed all" columns plus a "Tasks solved at least once" line.

With `--budget-usd`, the Markdown adds the amount spent against the cap. When the run stops before all its attempts ran, the JSON has `stopped: { plannedAttempts, reason }` and the Markdown a "Stopped early" line. The comparison then covers fewer attempts in one configuration than the other, so read it with care.

## Pricing and run settings

The CLI defaults to the fake agent with model `fake`, a budget of 1 USD per attempt, and `workspace-write` permissions. Use `--model`, `--budget` and `--permissions` to select fixed values for a run. With `--budget-usd`, no attempt starts once the run has spent that much; the Claude agent also stops mid-attempt before a call that could pass it, and its prices are built in (see "Running Claude"). The fake writes no answer under `read-only` permissions. If the simulated cost would exceed the budget, it skips the work, records zero usage and checks the starting fixture.

For the fake, supply a model-keyed JSON file with `--pricing prices.json --model local`. These example rates are synthetic, in USD per million tokens.

```json
{ "local": { "input": 1, "output": 2, "cached": 0.25 } }
```

`inputTokens` includes `cachedTokens` (cache reads) and `cacheWriteTokens` (cache writes). An optional `cacheWrite` rate prices cache writes; without one they cost the `input` rate. Cost is `((inputTokens - cachedTokens - cacheWriteTokens) × input + cachedTokens × cached + cacheWriteTokens × cacheWrite + outputTokens × output) / 1,000,000`.

## Task sets are trusted code

A task's `check` is an arbitrary command. It runs with your user's permissions, and it is not sandboxed. The timeout only stops a hung check, and the temporary workspace is only a working directory, not a boundary. Only run task sets you have read and trust, as you would a build script.

With a real agent, checks usually import or run the code the agent wrote, so that code runs with the same access. The harness keeps the task set out of its way:

- Every check run, including the final one that scores the attempt, works on a throwaway copy of the workspace, so only its outcome comes back: nothing it writes, such as a copy of the check itself, reaches the agent's workspace. Files are cloned copy-on-write where the filesystem supports it (APFS, Btrfs, XFS), and copied elsewhere, so a large workspace, such as one with `node_modules`, costs a full copy per check run there. Links are never shared with the real workspace, as writes through them would reach it.
- The check itself runs from a fresh temporary copy of the top-level files of its task's directory and of the task set, plus the packages the task lists in `checkModules`, and the copies are removed afterwards. Other tasks, fixtures and reference solutions are not copied, and code that changes a copy changes nothing else.
- The check's environment is yours without `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `CODEX_API_KEY`, `CODEX_HOME`, npm's script variables, `PWD`, `OLDPWD`, `INIT_CWD` and `_`, and without any variable or `PATH` entry that names the task set, the repository holding it or the task's fixture. Its arguments name only the copy.
- For fixture tasks, the runner hashes the task set and every fixture before the first attempt and after each one. If anything changed, the run aborts with `TaskFilesChangedError` and writes no report, as neither the results nor the task files can be trusted; restore the files (for example with `git checkout`) before the next run.

These measures hide paths, they do not contain code: code a check runs can still read its own copy while it runs, look at other processes, and read or write anything your user can. Run real-agent benchmarks in a container or virtual machine that holds no other credentials.

## Adding a task or agent

Give each immediate subdirectory of the task set a `task.json` manifest. For example, the bundled copy task uses this shape.

```json
{
  "id": "copy-note",
  "group": "text",
  "prompt": "Copy input.txt to answer.txt, preserving every line and the final newline.",
  "fixture": "fixture",
  "check": ["node", "{taskDir}/../check-answer.mjs", "{taskDir}/expected.txt"]
}
```

Each attempt starts with a fresh copy of the fixture. The check runs its argument array directly, in a throwaway copy of that workspace. `{taskDir}` expands to a private copy of the manifest's directory, so checks and expected files can live alongside the fixture: the copy holds the top-level files of the task's directory, with the task set's top-level files one level up (`{taskDir}/../check-answer.mjs`), but no subdirectories. A check that imports packages by name lists them in `"checkModules"`, such as `["typescript"]` for the bundled TypeScript checks; they are resolved from the task set's directory and copied for every run. A zero exit code passes the check.

A check that runs too long is killed, along with every process it started, and the attempt fails with reason `timeout`. The limit is 60 seconds by default. Set `--check-timeout <seconds>` for a whole run, or `"checkTimeout": <seconds>` in a task's `task.json` to override it for that task. Temporary workspaces are removed on every path, including when the CLI receives SIGINT or SIGTERM, which also stops any running check.

## Repository checkout tasks

A manifest must specify exactly one of `fixture` or `repo`. Repo tasks pin a
repository without vendoring it. This illustrative manifest uses placeholder
hashes; replace them with actual commits, a base tree and a test-patch digest:

```json
{
  "id": "repo-regression",
  "group": "repo",
  "prompt": "Describe the observable bug and its reproducer here.",
  "repo": {
    "url": "https://example.com/owner/project.git",
    "baseCommit": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
    "treeSha": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
    "fixCommit": "cccccccccccccccccccccccccccccccccccccccc",
    "testPaths": ["test/**", "lib/**/test/**"],
    "patchSha256": "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd"
  },
  "check": ["runtime", "{taskDir}/check-script", "test/regression"],
  "checkTimeout": 600
}
```

`baseCommit` and `fixCommit` must be full 40-hex commit SHAs. Branches, tag
names and tag-object SHAs are rejected. Optional `treeSha` is the full 40-hex
base tree SHA, checked before any attempt. `testPaths` is a nonempty list of
relative Git paths, directories or globs; traversal, absolute paths, `.git`
and Git pathspec magic are rejected. `patchSha256` is required.

Before attempts, `materializeRepo` creates a private `mkdtemp` cache under
`--cache-dir` (default: `~/.cache/agenthead-bench`, outside the workspace's
temporary parent). Each URL/base pair gets a separate bare repository, initialized
empty and fetched by the base SHA without tags or other branches. It contains
only objects reachable from `baseCommit`, with a pristine detached base worktree
and verified commit/tree identity. Materialisation never fetches `fixCommit`.
Local paths and `file://` URLs work too; automated repo tests use a local remote.

Each attempt copies the pristine base with copy-on-write where available,
removing `.git` before packing or starting an agent. Fixes, later history and
new regression tests are absent from this workspace. Existing base tests remain
available. Repo symlinks are preserved rather than followed into host files.
Cache and workspaces have separate randomly named parents; environment variables
naming either private parent are stripped from commands and checks, as are inherited
temporary-directory variables. Mirrors and worktrees are removed after the run.
Integrity checks hash the task set and compare cached commit/tree
identities instead of hashing full repo checkouts after every attempt.

At each `run_check` and final scoring check, the harness creates a fresh `0700`
scoring directory under the private cache, separate from the base mirror and
outside the workspace's temporary parent. It fetches the fix into a new scoring
repository, generates and verifies the test diff's SHA-256, makes a check copy,
restores tracked `testPaths` to base (including
unchanged tests an agent edited), and applies only their base-to-fix diff.
Added, removed and binary tests are supported. Tests and everything the check
writes stay in that copy; only pass/fail/timeout returns. The entire scoring
directory, including the fix objects, is deleted before the next agent step.
Commands and scoring are serialized even if an adapter calls them concurrently;
native agent processes must exit before repo scoring starts. The check still runs
the manifest's existing argv, with `{taskDir}` support and `checkModules`.
`checkTimeout` overrides the run default and may be up to **1800 seconds** for
repo tasks. Prepare language runtimes and dependencies before a run; there is
no automatic dependency setup or Julia depot management.

The patch is generated by the exported `repoTestPatch` helper. To record the
same SHA-256 manually in a local clone, use these exact flags (replace the
commit and path arguments), hashing stdout without trimming it:

```sh
git diff --binary --full-index --no-ext-diff --no-textconv --no-renames \
  --src-prefix=a/ --dst-prefix=b/ --no-color --no-relative --unified=3 \
  --inter-hunk-context=0 --diff-algorithm=myers --no-indent-heuristic \
  BASE_COMMIT FIX_COMMIT -- 'test/**' 'lib/**/test/**' | shasum -a 256
```

Validate a task set before benchmarking:

```sh
npm run bench -- validate --tasks /path/to/tasks --cache-dir /tmp/bench-cache
```

`validate` runs every repo task on base plus hidden tests and on the fix tree
plus the same tests. It prints a table and exits nonzero unless base **fails**
and fix **passes** for every repo task. A timeout or hash mismatch is invalid.
Fixture tasks are skipped. Validation makes no model calls. Run it again after
changing any pin, test paths, hash, check command or runtime environment.

For Claude, add `--run-command` to `run` to offer `run_command` in both
configurations. Its input is `{ "argv": ["runtime", "arg"], "timeout": 60 }`;
timeout is seconds, defaults to 60, and is capped at 1800. It spawns directly
with no shell, from the attempt workspace root, with sanitized environment
variables as for checks. Combined stdout/stderr is capped at 100,000 bytes.
A deadline or excess output kills the process group and returns an error result;
nonzero exits also return errors. Read-only runs refuse commands. This is
confined with macOS `sandbox-exec` or Linux `bwrap` when a working platform sandbox
is available. The workspace is writable; only the system/runtime paths needed to
execute binaries are readable outside it. Home, task sources, caches and other
temporary workspaces are inaccessible. The macOS profile denies network access;
Linux uses `--unshare-net` and exposes only the workspace and read-only system
mounts. Prepare dependencies inside the workspace or supported system paths.

Repo tasks refuse `--run-command` if the sandbox is unavailable (including a
binary installed on a host that prohibits sandbox creation). To explicitly accept
unrestricted host filesystem and network access, pass
`--allow-unsandboxed-run-command`. An installed, working sandbox is always used;
the flag only permits a fallback when none works. Each attempt records the actual
`commandSandbox` (`sandbox-exec`, `bwrap`, or `none`), also shown in Markdown.
Fixture tasks retain the existing fallback when sandboxing is unavailable.
Codex uses its native command tools and sandbox settings rather than this flag.

The threat model includes an agent trying to enumerate workspace parents, open a
cache mirror with `git --git-dir ... show FIX_COMMIT`, or read hidden files by
absolute path. A private random cache path and `0700` permissions alone cannot
isolate processes running as the same user; the command sandbox provides that
boundary. Fix objects exist only during scoring, when agent command processes
are stopped. Hidden checks remain trusted code running with the user's access
(see "Task sets are trusted code"); this is not a sandbox for hostile task sets.
As in SWE-bench, an agent with network access could still fetch the public upstream
fix itself. The command sandbox therefore blocks the network by default. Native
agents and explicitly unsandboxed commands need equivalent external isolation if
that threat is relevant to the run.

Reports include `packTokens` and `commandCalls` per attempt and in each task's
metrics, with matching Markdown columns. Pack tokens are core's evidence text
`usedTokens`, excluding prompt, labels and metadata; baseline and noop attempts
record zero. Task/group/overall metrics sum across attempts, including repeats.
Command calls count invocations handed to the enabled executor (including bad
arguments, spawn failures, timeouts and output-limit failures); a read-only
refusal does not start the executor. Native Codex commands are not counted.
Older reports without these counters render `n/a`.

## SWE-bench Verified

`agenthead-bench swebench` runs the routed arms (`--agent team` or `single`) on
SWE-bench Verified instances and grades the patches with the official SWE-bench
harness, locally in Docker. The harness decides what is resolved; the bench only
prepares a checkout, runs the arm, collects `git diff` and reads the verdict. See
[SWE-bench Verified](../../docs/benchmarks.md#swe-bench-verified) for setup,
estimates and results.

```sh
# Free: no model, no cost. Needs Docker and uv. Builds images the first time.
sh packages/bench/swebench/scripts/validate-grading.sh
npm run bench -- swebench run --agent gold --instances django__django-11099,sympy__sympy-20590 --out-dir /tmp/gold

# A real run spends money: --routing and --pricing are as for `run --agent team`.
npm run bench -- swebench run --agent team --routing routing/team.json --pricing prices.json \
  --sample 10 --seed 1 --pack-layout edges --out-dir swebench-team
```

- `swebench run` selects instances (`--instances a,b` or a seeded `--sample N`,
  stratified by repo), prepares one checkout per instance, runs the arms
  (`--arms baseline,agenthead`; baseline sends no pack) once per `--repeats`,
  collects each workspace's diff, builds the instance images in the background
  while agents run, then grades every arm and repeat.
- It adds `--localize graph` (the graph is indexed in a copy of the checkout for
  the pack arm only), `--require-repro` and `--image-exec` (they run the
  verifier's repro, or tell the agent how to run code, in the instance's image;
  `--require-repro` is experimental and not model-tested),
  `--pack-layout`, `--context-budget`, `--budget-tokens` and `--max-rounds`, as
  for `run`.
- `--agent gold`, `empty` and `touch` call no model. They apply the reference
  patch, change nothing, or add an unrelated file, to check the whole path for
  free.
- A run directory (`--out-dir`) holds `run.json`, `attempts.jsonl` (one line per
  attempt, written as it finishes), `predictions/`, one `grade-*.json` per arm
  and repeat, `records.json`, `report.json` and `report.md`. Run again with the
  same directory to resume; `--no-grade` collects patches only, and
  `swebench grade --out-dir <dir>` grades them later. `swebench report --run-dir
  <dir> [--run-dir <dir> ...]` merges runs into one report.
- The report has per-task results, resolve rate and cost per resolved with
  task-clustered bootstrap intervals (20,000 resamples, seed 1, the same method
  as `bench-results/compare.mjs`), pack against no pack paired by task, and a
  Pareto table of cost against resolve rate.

No answer is on disk while agents run: the run phase reads only a stripped
instance list and the Dockerfiles, and only one instance's base-commit files
exist at a time, in an owner-only temporary directory (a later base contains
earlier fixes); the full dataset is fetched to a temporary directory only to
grade. Claude calls get deny rules for the cache, and a canary scan marks leaking
attempts `contaminated`; those, and harness errors, count as unresolved, and a
series with a contaminated attempt is flagged suspect. Only harness infrastructure
failures are left out of the rate. See "Leakage controls" in
[the docs](../../docs/benchmarks.md#leakage-controls).

The Python side lives in `packages/bench/swebench/` and runs through `uv` in its
own Python 3.12 environment (`uv run --project packages/bench/swebench python
packages/bench/swebench/swebench_cli.py --help`). Its standard-library parts are
unit tested by `swebench-python.test.ts`; anything that needs Docker is a script
in `packages/bench/swebench/scripts/` and is not part of `npm test`.

## Implementing a real coding agent

Implement the exported `AgentAdapter` interface and pass it to `runTasks(tasks, adapter, config)`. The previous name `Agent` remains an alias. The contract is:

```ts
interface AgentAdapter {
  readonly name: string;
  run(
    task: Readonly<{ id: string; group: string; prompt: string }>,
    context: AttemptContext,
  ): Promise<Usage>;
}
```

`context` provides the fresh `workspace`, `repeat`, `configuration`, fixed `config`, complete initial `input`, optional AgentHead `pack`, `remainingRunBudget`, `recover(handle)`, `recordFileRead(path)`, `recordRequest(usage)`, `runCheck()` and `finish(usage)`. `recordFileRead` counts a read of a normalized workspace path omitted by the sent pack; `recordRequest` appends one `RequestUsage` entry for each provider request, retries and failures included. `runCheck()` runs the task's check on a throwaway copy of the workspace as it stands and resolves to `"passed"`, `"failed"` or `"timeout"`; it can run any number of times, does not end the attempt, and leaves the workspace as it was. Send `context.input` to the agent so the selected context configuration is measured. The prompt is already included. When `context.pack.noop` is true, AgentHead decided to send nothing: `input` is then baseline's, and an adapter that sends the pack its own way, as the Claude adapter does, sends what it sends for baseline. Expose `context.recover` as an agent tool to fetch the original bytes behind view/omitted handles from `context.pack` or the serialized input. Report actual provider usage for all agent turns, including recovered text sent back to the model and tool responses; do not add `pack.usedTokens` to provider totals. Recovery counts come from the runner, not adapter-supplied telemetry.

Return cumulative `{ inputTokens, outputTokens, cachedTokens, cacheWriteTokens }`, where `inputTokens` includes the cache-read and cache-write subsets; `cacheWriteTokens` may be left out when there are none. The runner independently prices usage, runs the check, enforces the reported cost budget and records recoveries. The adapter implements the selected permissions and spend limits in its own tools. It must start a fresh agent session for each invocation and avoid carrying context across configurations or repeats.

The exported stub is a starting point for an integration:

```ts
import {
  StubAgentAdapter,
  runTasks,
  type AgentAdapter,
  type RunConfig,
  type Task,
} from "@agenthead/bench";

async function measure(tasks: Task[], config: RunConfig) {
  const adapter: AgentAdapter = new StubAgentAdapter();
  // Replace the stub's run implementation with your agent SDK/tool loop.
  return runTasks(tasks, adapter, { ...config, agent: adapter.name });
}
```

Calling the stub's `run(task, context)` rejects with `Coding agent adapter not configured: implement AgentAdapter.run() and pass it to runTasks().` When invoked through `runTasks`, that message is preserved as the failed attempt's `error`. It selects no provider and requires no credentials. The CLI selects `--agent fake`, `--agent claude`, `--agent codex`, `--agent team` or `--agent single`; other adapters are injected through the library API, and `ClaudeAgentAdapter` (in `src/claude.ts`) is a complete example.

After all agent work, an adapter can instead `return context.finish(usage)` to get a priced, checked result. If `run` throws, the runner records a failed attempt with reason `agent_error`, charges the usage last passed to `context.finish(usage)` (zero if none), and continues. An adapter that has spent tokens before an error should call `finish(usage)` with that cumulative spend before rethrowing. `finish` starts the check only once, so use it after workspace edits are complete. Reported over-budget usage is charged in full; success requires a passing check within the USD budget.

`RunConfig.runBudget` is a hard USD cap for the whole run. The runner starts no attempt once the attempts so far cost that much, and passes each attempt the amount left as `context.remainingRunBudget` (`Infinity` without a cap). Only the adapter can stop mid-attempt. Before each model call it should check that the call cannot exceed what is left of `config.budget` or of `remainingRunBudget`. When the attempt's own budget is the limit, end the attempt as usual with `finish(usage)`, so the check decides it. When the run's cap is the limit, throw `BudgetExhaustedError`: the run stops, and the attempt fails with reason `budget`, or is left out of the results if it never called `finish(usage)`, as nothing ran. Throw `StopRunError` for a failure every later attempt would repeat, such as rejected credentials: the attempt fails with reason `agent_error` and the run stops.

## Local MCP call rates

Attempts retain `toolCalls` from `.agenthead/telemetry.jsonl` in the attempt’s
evidence directory and agent workspace. JSON and Markdown reports show pack and
recover call rates, calls/run, estimated tokens/call and successful calling runs.
These count actual MCP calls, including failed calls and continuation pages;
prepended packs and the benchmark-specific recover tool are separate. Older
reports without telemetry are unavailable, rather than zero.

MCP tool responses describe child-internal context. Conductor parent-handoff
truncation is separate, and child Bash/Read savings remain unmeasured. The paid
50-task × 3-repeat prepended-only versus MCP-only protocol, reread/first-failure
recall study and success non-inferiority analysis have not been run. Existing
harness defaults retain their current prompts and tool setup.

For Codex, `--mcp-mode prepended` sends the pack and disables the MCP server;
`--mcp-mode tools` sends no initial evidence and asks the agent to fetch context
with pack/recover. `hybrid` is the default. Compare AgentHead results from the
two mode reports, with the baseline as an unchanged control. For 50 tasks × 3
repeats, use batches of at most 16 tasks (96 attempts for both configurations)
to stay within the existing 100-attempt cap. For example, on a prepared task batch:

```sh
npm run bench -- run --agent codex --tasks task-batch --repeats 3 --mcp-mode prepended --out prepended.json
npm run bench -- run --agent codex --tasks task-batch --repeats 3 --mcp-mode tools --out tools.json
```

These commands use real agents and have not been run for this change.
