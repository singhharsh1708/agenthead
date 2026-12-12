# Changelog

## Unreleased

- Ledger: executor-verified status (issue #254). The `--require-executed` flag of
  `agenthead ledger status`, the `require_executed` option of the MCP
  `ledger_status` tool and `{ requireExecutor: true }` in core count only `executed` checks that
  carry executor metadata, so a check recorded through `ledger add`, MCP or
  `ledgerAdd` cannot verify a task or replace a failing conductor run. `--require`
  is unchanged and is still the attested rule for the manual recipe. Executor
  metadata can no longer be passed to `ledgerAdd` (it is ignored); the conductor
  records it through the new `recordExecutedCheck(input, execution)`. With
  `--required-check`, the run summary's `ledger` uses the executor-verified rule
  and also needs a passing conductor run of every required command, since repro
  runs carry executor metadata too; identical required argv lists are run once.
  `--require-executed` proves the conductor ran these checks and they passed, not
  that the run shipped: use the run's exit status with the summary for that. The store remains writable by code inside the
  project; docs/ledger.md says what that does and does not defend.
- Required checks: follow-ups from #253 (issue #255). Execution metadata is
  rebuilt from its declared fields and every string in it is redacted before it
  is serialized (and again on read), so an argv such as `PASSWORD=abc"def` no
  longer breaks the `json_valid` constraint, and extra fields such as captured
  output are no longer stored. Stored metadata that is malformed or from an older
  version decodes to a check that cannot verify instead of throwing. The executor
  rules (timeout, signal, exit code, truncation, missing runner summary, empty or
  all-skipped suite) now live in one core function, `executionFailure`, used by
  both `requiredCheckFailure` and `statusOf`; a record without `countSource`
  fails closed, and a failing check's reason now names the rule it broke even
  when no rejection was stored. The false comment about the CLI refusing executed checks is
  corrected, and docs/ledger.md shows `ledger status --require` again.

- Conductor: opt-in `--repack-after-plan` retrieves with task plus plan before
  implementation (#210). `--repack-iterations` defaults to one local pass.
  It pins evidence the plan explicitly cites (code-like references) within the
  remaining budget. Excess citations rank normally. `added` lists evidence the
  first pack missed; `plan_unresolved` lists names the graph could not resolve.
  Evidence also records resolved references, dropped IDs and token counts.
  `pack --query-file plan.md` reproduces retrieval. The bench supports the same
  switch and paired file/function recall, success, resolve rate and billed token
  reports. Off by default and unmeasured: no paid 50-task × 3-repeat comparison
  has been run. Retrieval adds no model calls; changed context can change usage.

- Releases: attach the tarballs and `SHA256SUMS` every time (issue #192). The
  v0.2.0 release was published with no files because nothing in the repository
  built or attached them; that was done by hand afterwards. A new
  `release.yml` workflow runs when a release is published, builds the six
  `agenthead-*-X.Y.Z.tgz` files and `SHA256SUMS` from the tag with
  `scripts/release-assets.mjs`, uploads them, and fails unless all seven are on
  the release. It refuses a tag whose packages are not at that exact version.
  `scripts/backfill-release-assets.mjs <tag>` rebuilds them for an existing tag
  in a clean worktree and prints the `gh release upload` command without
  uploading. For v0.2.0 it reproduces the attached `SHA256SUMS` byte for byte.

- Versions: `main` now reports `0.3.0+dev`, not `0.3.0` (issue #193), so
  `agenthead --version` tells `main` from the release, and the docs mark what
  is on `main` only as **Unreleased**. `agenthead-mcp` now reports the package
  version as its MCP server version instead of a hard-coded string, and
  `doctor` accepts a `+build` suffix in a version.

- Conductor: cache tracked-file lists in Git worktrees and submodules using the
  index named by their `.git` file (#249). Repeated protection snapshots reuse
  the list until the index changes.
- Conductor: capture Codex's final reply with `codex exec -o`, falling back to
  streamed assistant text when the file is unavailable (#129). Empty Codex plans
  log the last ten event types and get one plan-only retry before fallback,
  subject to the token budget and implementation reserve. Both calls retain
  their own usage and protection audits. Covered with fake binaries; the paid
  benchmark failure has not been re-measured.

- **Breaking MCP output changes (#212):** `pack.omitted` is replaced by
  page-local `omitted_ids` and pack-wide `omitted_count`; the pin warning line is
  replaced by `status` (`budget_overflow` returns full pins, `pin_overflow` returns
  recovery locations when pins exceed the page cap). `recover` now returns pages
  with `next_cursor`, sending UTF-8 `text` or base64 `bytes`, never both.
  `pack` pages cap at 4,000 estimated tokens; `recover` pages cap at 16,384
  serialized bytes including envelopes and metadata. Recovery uses plain
  `<handle>:<offset>` cursors. Only multipage packs archive immutable snapshots;
  there is no snapshot garbage collection yet. Best-effort local call telemetry
  rotates at 5 MiB and is summarized by `agenthead stats tools --run <id>`.
  Conductor checks retain a filtered 8 MiB head and 8 MiB tail for classification
  and evidence; agent-facing failure/traceback/summary views are bounded and omit
  handles that child project copies cannot resolve. Codex benchmark
  `--mcp-mode prepended|tools` isolates delivery arms. Paid 50-task experiments
  and success non-inferiority have not been measured.

- Require conductor-executed checks before SHIP with repeatable `agenthead run
--required-check "<argv>"` (#224). Required checks run in a fresh disposable
  copy per command; runner caches and build writes are allowed. Applicability uses
  the copy's initial digest (including when unsafe links are dropped), while a
  single source audit before/after the gate catches concurrent edits. Failures
  feed bounded output into remaining fix rounds, then leave SHIP `unverified`.
  Executor IDs, argv, cwd, tree and stream hashes, counts and rejection reasons
  persist in the ledger. JSON and CLI output distinguish reported, imported
  and executed evidence. An executed check with executor metadata must also hold
  up (no rejection, timeout, signal or empty suite); one without it passes on
  exit 0 as before. The SHIP gate reads only its own in-memory results, never
  the ledger. The default remains `reported_only`.
  SWE-bench CI makes visible checks opt-in (`required_checks: false` by default),
  labels opted-in series `-required-checks`, and reports exhausted gate failures
  separately. Hidden scoring passes with final BLOCK or `unverified` are counted
  once in `checksPassedWhileBlocked`. The gate proves command execution in a clean
  copy, not the integrity of project runners or their reported counts.

- Fix `ingest --kind doc` causing oversized packs when documentation contains
  requirement wording (#215). Ordinary packs now compress, excerpt or omit docs
  to fit the text budget, preserving recovery of the full document. Security
  reviews retain their existing full-evidence policy. With the default adaptive
  budget, a relevant doc no longer keeps a pack alive when everything else kept
  in full is a file the task names; AgentHead then says to read those files.

- Local models and Devin CLI: follow-ups from review (issue #243).
  - Devin step costs. A per-step `cost_usd` is now held to the same rule as
    `final_metrics`: finite and not negative. `1e309` (Infinity) or a negative step
    cost, with or without tokens, makes the summed cost unknown instead of being
    kept; so does a sum that overflows.
  - Ollama tag aliases. In the independence key a local model with no tag means
    `:latest`, so `qwen3` and `qwen3:latest` are one reviewer and cannot verify each
    other; `qwen3:8b` and `qwen3` stay different. A registry port
    (`localhost:5000/lib/qwen3`) is not read as a tag.
  - Devin planner config. `--config` replaces only the user config file; the repo's
    `.devin/config.json` still loads (read from the installed binary, not from a
    logged-in run), and Devin has no read-only permission mode. A planner or other
    read-only Devin call now runs in a throwaway copy of the workspace: no top-level
    `.devin`, `.claude`, `.windsurf`, `.mcp.json`, `opencode.json`,
    `.cursor/mcp.json` or `.codex/hooks.json` (any letter
    case, links included; planners lose `.devin/rules` guidance), copied with
    copy-on-write cloning where available (about 4 s on a 28,000-file, 1 GB
    repository on APFS), counted in the call's timeout, cancellable, and deleted
    afterwards. The copy is the isolation boundary, not a promise that no repo file
    (`CLAUDE.md`, `.codex`, `.cursor`) can influence Devin. A planner that changes
    a file in the copy now fails the call, with git or without; absolute paths of
    the copy in its plan point back at the real workspace.
  - Local-call failures. `model_not_pulled` also recognises Codex's "pull model
    manifest: file does not exist" and Claude Code's "There's an issue with the
    selected model"; `server_down` also recognises Claude Code's older "Connection
    error." Both stay linear-time.
  - Tests. The local Claude settings-redirect guard (`--setting-sources ""` plus the
    call's own environment) is now covered with a fake `claude` on every CI runner,
    with a control showing the fake does follow a settings file when the flag is
    missing; the real-`claude` test still runs where it is installed.
  - Docs. The benchmark's team mode compares agent and model names
    case-insensitively ([Benchmarks](docs/benchmarks.md)).

- Usage and cache pricing (#226): retain 5-minute, 1-hour and unknown cache writes,
  price-table revisions and per-call provider/model/CLI provenance. Resumed calls
  difference session totals; missing, reset and partial outputs carry lower-bound
  flags. Prompt diagnostics store segment hashes and lengths, never text. Reports
  separate writes by TTL, count reads as paid work and label affected costs and
  token metrics. Known TTL writes fall back to the scalar write price in legacy
  tables; missing 1-hour prices and unknown retention carry cost bounds, while
  single-price OpenAI tables do not. Bundled Claude prices include both TTLs and
  the 2026-12-04 revision. Both CLI TTL field formats are retained. Old records
  with unknown write TTL now show lower-bound costs. Calls with no session usage
  growth omit reported cost, and Claude's reported estimate stays separate from
  the pricing-table cost; no table means no total cost.
  Fresh Claude calls deliberately use `modelUsage` instead of `usage`, including
  side-model calls, for consistency with resumed calls; this shifts first-call
  token counts slightly. Removed unused upper-cost bounds and the unsupported
  retention-control stub. The live 10-task paired spend smoke has not been measured.

- Conductor: protect existing tests in every run, without `--require-repro`.
  `--allow-test-edits` now works independently and records the override. Runner
  configuration and statically referenced npm scripts are flagged with diffs for
  review; legitimate config edits and new tests can ship. The audit includes
  sourceless bytecode outside `__pycache__`, executable or `bin/` runner shims,
  and symlinks to protected locations; ordinary symlinks and production Python
  modules can ship. Tool, environment, build and cache directories are skipped.
  Checks use a fresh external `PYTHONPYCACHEPREFIX`, and verification copies omit
  Python caches. Expanded runner config discovery includes setup files, pytest
  TOML, nox, Make, browser-test configs and TypeScript path aliases; custom test
  globs do not disable config auditing. Summaries and routed bench telemetry
  separate blocked edits, allowed edits, config flags and added tests; protection
  snapshots retain hashes except for config review diffs. Added a no-model
  exploit corpus and legitimate controls; the paired live experiment remains
  unmeasured. Tracked tests inside folders the walk skips by name (`build`,
  `target`, `coverage`, ...) stay protected. Official fresh-container benchmark
  grading is unchanged (#229).

- Local models and the Devin CLI. A routing target may set `provider: "ollama"` or
  `"lmstudio"` (and an optional loopback `baseUrl`) with agent `codex` or
  `claude-code` and a local model name, so the conductor can plan, implement or
  verify on a model running on the user's machine. Existing cloud routing is
  unchanged. See [Local models](docs/local-models.md).
  - Adapters. Codex runs `codex exec --oss --local-provider <p> -c
model_provider=<p> -m <model>` (the override is needed on Codex 0.166, which
    otherwise fails with `modelProviderMismatch`), in an empty Codex home of its
    own, with `CODEX_OSS_BASE_URL` for a non-default server. Claude Code is
    pointed at the local Anthropic-compatible endpoint through environment
    variables for that call only, replicating `ollama launch claude`, with
    `--setting-sources ""` so no settings file (user, project or local) can redirect
    the call or leak an `apiKeyHelper` credential; the price is that project
    permissions and hooks do not apply to a local Claude call. The user's settings and
    login are never written, and their real API key and OAuth token are removed from
    that child's environment. Codex's temporary home is made unless the caller passes
    `CODEX_HOME` in the call's own env, and is removed on every error path. Config
    validation is strict: providers, agents, model names and loopback-only
    addresses.
  - Management (`local-models.ts`). Detects the server, lists installed models with
    sizes and loaded models, checks model size plus a KV-cache estimate against RAM
    minus a safety margin, warms a model with `keep_alive` and records load time
    apart from generation, runs local calls one at a time per server (calls for
    different models never overlap), and reports server down, model not pulled (with
    the exact `ollama pull` command, never run for you), out of memory and context
    too small. Models already in memory, the user's own included, are left alone
    unless the new one does not fit beside them; then the largest are unloaded until
    it does, and `agenthead run` prints `Unloaded <model> to make room`.
    `localhost`, `127.0.0.1` and `[::1]` on one port share one queue, and the base
    URL reaches the agents as a validated origin. A `local` section in `routing.json`
    sets concurrency, context, RAM (`memoryGb`; a container's cgroup limit is
    used when lower), margin, keep-alive and a reference model.
  - Independence. A local model is its model name alone: the same weights through
    another agent or another server cannot verify their own patch (core routing, the
    conductor's checks, the benchmark's team mode and `route learn`). Cloud targets
    are unchanged. A fully local run needs two different local models;
    `bench-results/routing/local-single.json` is the benchmark's explicit
    self-verification control, not an independent review.
  - Fallback. A local call that fails, times out, returns no usable patch or an
    empty plan falls back to the next routing choice; the attempt records
    `localFailure`, the next `fellBackFrom`, and the summary `fallbacks`.
  - Cost. Local calls are $0 but record tokens, wall, load and queue time and
    tokens per second. Run summaries and bench reports (routed and SWE-bench) show
    cloud and local spend apart and an "equivalent cloud cost" at a reference rate
    (`reference` on a pricing entry, or `local.referenceModel`). `route learn`
    treats local models as candidates; calls that never reached the model are not
    counted against them.
  - CLI. `agenthead local list|check|warm`; `doctor` checks the server, installed
    models and memory when routing names a local model; `route` marks and explains
    local choices. Examples: `bench-results/routing/local-team.json`,
    `local-single.json` and `bench-results/prices/local-qwen3.8.json`.
  - Fixed along the way: a Codex failure is now reported with the reason Codex
    prints on stdout, not only its stderr.
  - Devin CLI. A new `devin-cli` agent runs the official Devin CLI locally
    (`devin -p --prompt-file ... --respect-workspace-trust false --permission-mode
normal|smart --process-model in-process [--config <empty>] [--sandbox] [--model]
--export ...`) for plan, implement and verify, separate from the API adapter.
    Discovery, doctor and every call read `devin auth status` and fail closed: only
    text starting "Logged in" counts, and otherwise the CLI is refused before
    `devin -p` can start a login flow. A planner reads an empty `{}` config, and the
    agent runs in-process so a timeout kills it. Usage, turns and the reply come
    from the ATIF export; cost is the pricing entry's estimate or the export's
    positive reported cost, and absent otherwise: a reported 0 on a call that used
    tokens is treated as not reported, never $0. The export format was not verified
    against a logged-in CLI.

- Bench and conductor: make the pack pay for itself on SWE-bench (issues #222, #208).
  The 20-task Claude team run resolved the same with and without the pack but the
  pack arm cost 60% more per resolved task, with 6.0M cache-write tokens against
  1.7M. None of this has been run against a model; the comparison is the next run.
  - Prefix-stable prompts. New conductor `RunTaskOptions.promptOrder` and bench
    `--prompt-order stable|legacy` (default stable for routed runs; the conductor's
    own default stays legacy). Each call's prompt leads with the task and its pack,
    then the plan, then the call's instruction, then the diff, feedback and
    implementation report. No per-call id or timestamp is in the prefix; the
    attempt nonce is the same for every call of an attempt and the report delimiter
    nonce is at the end. Providers match a prefix per model and tool set, so
    roles on different models, and the planner (whose write tools are removed),
    still do not share a cache.
  - Implementer session reuse. New conductor `RunTaskOptions.sessionReuse`
    (`off|implement`), adapter `resumable`, `RunOptions.keepSession`,
    `RunOptions.resume` and `RunResult.session`, and bench `--reuse-session on|off`
    (workflow input `reuse_session`, default on for routed runs). A fix round
    resumes the implementer's Claude Code session by exact id and sends only the
    feedback, the changed files and what changed since its last turn. Planner,
    verifier, fallback implementers and calls after a failure are always fresh; a
    failed resume retries fresh on the same model and keeps both calls' usage. A
    resumed call is billed the session's `modelUsage` totals now minus the ones stored
    from the previous call (measured on Claude Code 2.1.328: `usage` is per call,
    `modelUsage` and `total_cost_usd` are session totals), never below its own `usage`,
    and `usage` as it is when `modelUsage` is missing. `usageLowerBound` only when
    neither is usable. The first resumed call's raw result event is kept per run
    directory (`resume-event.json`). Requested, confirmed and
    differenced reuse are recorded per call and reported separately. Codex is not
    resumed (its calls use a disposable `CODEX_HOME`) and says so.
  - Adaptive pack size. New core `buildPack({ size })`: `fill` (default,
    unchanged), `adaptive` (the budget is a ceiling; stop below `relCutoff` x the
    top score or `minScore`, or at the first score gap over `kneeGap` x the top
    score; a pack may be near empty or a noop, `noopReason: "no_relevant"`) and
    `minimal` (only localized files, at most 1,500 tokens). A sized pack records
    `stop` (reason `all|budget|cutoff|knee|minimal`, threshold, kept, dropped).
    Bench `--pack-size adaptive|fixed|minimal` (workflow input `pack_size`,
    default adaptive for routed runs, fixed otherwise). The defaults are first
    guesses, not calibrated. `agenthead pack` and MCP are unchanged.
  - Reports. Each call records input, cache-read, cache-write and output tokens.
    `swebench report` adds, per series, the cache-read and write share of input
    (also by plan, implement, fix and verify call), tokens per resolved with and
    without cache reads, session reuse counts and pack size counts. The workflow
    label now carries the settings so two runs on one seed merge into one report;
    routed team and single reports refuse to compare runs that differ in them.
  - Defaults. Routed runs now default to `--pack-size adaptive`, `--reuse-session on`
    and `--prompt-order stable`, and the workflow inputs to adaptive and on, before any
    paired result: issues #222 and #208 say to change defaults only after one. Use
    `fixed`, `off` and `legacy` to reproduce earlier runs. A routed run records all three in
    its report config; a report without them is read as fixed, off and legacy, so it
    does not pair with a run on the new defaults.
- Bench: fix the verifier preflight's wrapper call. It ran in a scratch directory,
  so the wrapper's diff against the instance's base export was huge and invalid
  ("corrupt patch"). `verifier-preflight --exec-wrapper` now runs in a copy of the
  kept instance's checkout, which `exec-check --keep` records beside the wrapper
  (`--exec-workspace` overrides). `swebench clean` without `--out-dir` is a usage
  error.
- Bench: fix the CI preflight order. `swebench exec-check` removed the instance it
  prepared, so the verifier preflight's call through the exec wrapper failed (the
  helper needs the instance's pristine export). `exec-check --keep` now leaves it,
  and the workflow cleans it (`swebench clean --out-dir`, always run) after the
  preflight and before the run.
- Bench: fix what the first SWE-bench Actions run exposed (every one of 76 attempts
  ended "Verifier returned BLOCK", and the AgentHead arm cost 3.3 times baseline).
  - Verifier sandbox. Cause: on Ubuntu images, Claude Code's sandbox helper needs a
    nested user namespace inside bubblewrap's, which AppArmor refuses through the
    `kernel.apparmor_restrict_unprivileged_userns` sysctl and through the packaged
    `bwrap-userns-restrict` profile; setting the sysctl alone left the profile in
    force and `claude sandbox status` still reported the sandbox available. The
    workflow now also unloads the profile. New `--verifier-sandbox on|off` (default
    on; `AGENTHEAD_BENCH_CI=1` makes off the default on a disposable runner) runs
    the Claude verifier without the sandbox, with Bash pre-approved and the leak
    guard's deny rules kept (plus a Bash rule per guarded path). The workflow input
    `verifier_sandbox` is `auto` by default: it uses the sandbox if a real call
    works and falls back to off. Conductor `RunOptions.verifierSandbox` is the
    library option; the sandbox stays on and fail-closed everywhere else. The fix has
    not been run on a hosted runner.
  - New `agenthead-bench verifier-preflight`, run in every shard job before the paid
    run: one small call that must run `cat` through the verifier's exact settings.
    The bench also stops a run, as an infrastructure failure (`reason: "infra"`,
    `conductor.infra`, exit 1), when the first three verify calls all report that
    they could not run commands, instead of recording BLOCKs.
  - Pack resend. The pack was part of the task text, so the planner, every implement
    call and every verify call received it. Routed AgentHead runs now send the full
    pack to the planner and the first implement call only; fix rounds and the
    verifier get the task, the plan, the change so far, the verifier's findings and
    a short pack summary (paths and how to recover them). New `--pack-roles
plan,implement|all` (workflow input `pack_roles`) sets it; `all` restores the old
    behaviour. Conductor `RunTaskOptions.shortTask` and `fullTaskCalls` are the
    library option. Baseline, noop packs and single-call agents are unchanged. The
    saving has not been measured.
  - The infra watch matches only sandbox failure signatures (`apply-seccomp`,
    `nested userns`, `bwrap: `, the adapter's Bash-denied note), not a verifier's own
    words, which also describe a missing dependency. A change too large to diff is
    reported to the fix and verify calls instead of an empty section.
  - So that a CI verifier can run the repository's tests, the workflow input
    `image_exec` (default on) passes `--image-exec`: agents get a wrapper script that
    runs a command in the instance's Docker image with their changes applied, in the
    plan, implement and verify prompts. It needs the Claude verifier sandbox off
    (`auto` picks that), and lets the implementer run Bash. New `swebench exec-check`
    builds one instance image and runs python in it before the preflight. The option
    stays marked experimental: no model has run tests through it yet. With it, agents'
    Bash on the runner is limited by Claude Code allow and deny rules, which match
    command text and are not a sandbox: the implementer and the verifier may run only
    the wrapper plus built-in read-only commands, and `curl`, `wget`, `pip`, `uv`,
    `docker` and other network commands are denied by name (new `RunOptions.bashAllow`,
    `RunConfig.bashAllow`). The wrapper's container has no network. The run and the
    report header state this policy (`toolPolicy`). A routing with a Codex role is
    refused with `--image-exec`. `verifier-preflight --exec-wrapper` checks the
    wrapper with Bash limited to it.
- Bench: fix what a 10-task SWE-bench pilot exposed. `swebench run` now defaults
  to the conductor's 2,000,000-token budget (the routed default of 100,000 let a
  single plan call use up the budget, so implement was refused and the patch was
  empty, and resolved attempts that stopped on the budget were counted as verified
  successes), to role timeouts of 600 s plan, 1500 s implement and 900 s verify, and
  to a 3600 s attempt timeout. New `--plan-timeout`, `--implement-timeout` and
  `--verify-timeout` (seconds, team and single) set each role's limit; other bench
  modes keep their defaults. The report counts attempts that stopped on the budget,
  and those that did so with a resolved patch, and warns when more than 20% of a
  series did. An attempt whose usage was estimated or that had a timed-out call is
  marked `costEstimated` / `costLowerBound`, and the report warns that its cost is a
  lower bound. Attempt records (`attempts.jsonl`, `records.json`) now hold the pack
  (items with path, mode, tokens, position and rank, omitted paths, the adaptive
  decision and reason, graph localization output), the conductor status, tokens by
  role, the plan's length and, per call, turns, output size, timeout and usage
  source; no file text, gold or test data. New `--shard i/n` splits a seeded sample
  over jobs. `--budget-usd` is confirmed to stop team runs between attempts.
- Conductor: new `implementReserve` option and `agenthead run --implement-reserve
<fraction>` (0 to 0.9, default 0, so the token budget stays a stop). With a
  reserve, a plan call that spends more than the rest no longer ends the run, or
  starves implementation, with no patch: the budget for the remainder is raised to
  the plan's spend plus the reserve, no second planner is called, and the summary
  shows `planOverdraft`. This may spend past `--budget-tokens`. The benchmarks use
  0.5. An implement call that times out after changing files
  and has no fallback that completes now goes to review with its patch, and the
  run ends `unverified_patch` instead of `failed` or `block` unless the verifier
  ships it. Attempts record `timedOut`, `outputChars`, `turns` (Claude) and
  `usageSource`; the Codex adapter can keep its session log (`recordSession`) and
  read the last running total from it when a call times out before reporting
  usage. Runs within their budget are unchanged.
- Add the `SWE-bench` GitHub Actions workflow: manual dispatch only, it runs the
  SWE-bench Verified bench for the Claude team in parallel shards on
  `ubuntu-latest` with a USD cap per shard, uploads each shard's run directory and
  merges them into one report in the job summary. See docs/benchmarks.md.
- Bench: add `agenthead-bench swebench run|grade|report`, which runs the routed
  team and single arms on SWE-bench Verified instances and grades their patches
  with the official harness (swebench 5.0.2) locally in Docker. A Python helper
  under `packages/bench/swebench/` (run with `uv`) selects instances by id or a
  seeded sample stratified by repo, exports each instance's base commit alone
  (no history), collects each arm's diff and parses the harness's per-instance
  verdicts. No answer is on disk while agents run: the run phase reads only a
  stripped instance list and the Dockerfiles, only one instance's base-commit
  files exist at a time (a later base contains earlier fixes), and the full
  dataset (gold patches, tests) is fetched to a temporary directory only to
  grade and deleted after. Routed Claude calls get permission deny rules for the
  helper's cache, a canary token and path scan marks an attempt `contaminated`,
  and such attempts and harness errors count as unresolved (a series with a
  contaminated attempt is flagged suspect); only harness infrastructure failures
  are left out of the resolve rate. The report gives per-task results, resolve
  rate and cost per resolved with task-clustered bootstrap intervals (20,000
  resamples, seed 1), pack against no pack with unequal attempt counts noted,
  and a Pareto table. `--agent gold`, `empty` and `touch` need no model and
  check the grading path for free. The bench runner also gains
  `RunConfig.localize`, `configurations` (run one arm), `onWorkspace` and
  `leakGuard`. Instance images are linux/amd64 and run under emulation on
  arm64; docs/benchmarks.md has the measured build time, disk use and download
  size, and a "Leakage controls" section.
- Add graph localization: ranked file, function and line candidates from the
  tree-sitter code graph, expanded two hops along import and dependent edges. It is
  off by default. `agenthead pack --localize graph` and the MCP `pack` option
  `localize: "graph"` use it as a ranking feature for evidence that shares no word
  with the task; `agenthead localize --task "<text>" --json` and an MCP `localize`
  tool return the candidates with reasons; `agenthead run --localize graph` gives
  them to the planner. With no graph, a stale one or an error, ranking is unchanged.
- Bench: add an offline recall utility for gold files and functions at a fixed pack
  size. On the ten coding fixtures at 500 tokens, gold file recall in the pack rose
  from 70% to 80%. That is an in-sample smoke test: the pack boost weight was
  chosen on the same ten fixtures, and one task is 10 points. It is not evidence of
  a gain on real repositories.
- CLI: `agenthead run` now stops its agents and check commands on Ctrl-C or
  SIGTERM and exits with 128 + the signal number, instead of leaving them running.
- Conductor: add an opt-in stricter "done" with `agenthead run --require-repro
--repro-command "<cmd {file}>"`. A verifier on a different model writes a
  reproduction test that must fail with an assertion on the base project and pass
  after the change (up to two regenerations of an invalid draft, a failing repro
  goes back as a fix round), optionally with `--regression-command`. Edits to
  protected test files (`--protected-tests`, `--allow-test-edits`) stop the run
  with `blocked_protected_edit`, and an implementer can stop with `spec_conflict`.
  The summary's `repro` object and the ledger record base-fail and after-pass.
  Repro and suite commands run in their own process group (a timeout or Ctrl-C
  kills the whole tree) without provider API keys; `agenthead run` now stops
  running agents on SIGINT and SIGTERM.
  Runs without the flag are unchanged.
- Bench: report verified successes and cost per verified success next to cost per
  success; `--repro-command` on team runs requires the repro to verify.
- Add `--layout ranked|edges` to `agenthead pack`, `layout` to the MCP `pack`
  tool and `buildPack`, and `--pack-layout` to the bench. `edges` alternates the
  strongest evidence between the start and end of every pack, including one that
  fits whole, and puts the task last. `ranked` stays the default and its output is
  unchanged. Packs now record each item's `position`, `role` and `rank`
  (`positions`); the CLI and MCP show them only with `edges` or `descending`. `ContextPack` gains
  required `layout` and `positions` fields, a type change for code that
  constructs `ContextPack` literals.
- Add `--layout descending`, an experimental control arm for the `edges` A/B (not
  a recommended mode): pinned items, strict rank order, omissions last, task
  last.
- Add an optional `--recite` arm (CLI, MCP `recite`, bench) that asks the agent to
  list the evidence items it will use, as labelled, after the task.

## 0.3.0 (2026-12-06)

- Add `agenthead start`, a one-command setup run through npx. It previews every
  client file, backup and store file, asks before writing, then sets up detected
  clients, indexes the project and runs doctor. Document uninstalling.
- Setup always allows `mcp__agenthead__*` in Claude Code project settings, adds
  `.agenthead/` to `.gitignore`, and asks before changing the global Codex config
  (`--global --yes` for scripts). `setup auto --remove` keeps the local store
  unless confirmed or `--purge` is given.
- Raise the default run budget to 2M counted tokens (cache reads excluded) and
  name the role, agent, model and round in budget stops.
- Index evidence paths for search (store migration 8), so a task such as
  "Explain the README" finds `README.md`; CLI and MCP share one search.
- Conductor: read-only planners (Claude plan mode without edit tools, Codex
  read-only sandbox), a learning router, a Devin adapter, quota-aware fallback,
  sandboxed Claude verifiers and blocked main-repository ref changes.
- Security phase 2: more scanner adapters and artifact verification.
- Graph: architecture diagrams from the code graph.
- Windows: the full test suite passes; better-sqlite3 installs from its bundled
  prebuild, so no C++ toolchain is needed, and Windows CI is required on Node 22,
  24 and 26.
- Publish the Claude team-vs-single run on the same ten tasks (team: Haiku 5.5
  plans, Sonnet 5.5 implements, Opus 5.5 verifies; single: Opus 5.5 throughout).
  Estimated team cost per success was 48.4% lower with baseline context and 44.6%
  lower with AgentHead packs, and the team passed 20 of 20 attempts against 18 of 20. The pack effects of -5.3% and -11.9% have intervals crossing zero.
- Site: launch pages (where AgentHead loses, comparison, verifier catches),
  generated `llms.txt` and `llms-full.txt`, and a smoother theme switch.

## 0.2.0 (2026-12-06)

- Prepare the first public npm release of `@agenthead/core`, `graph`, `conductor`,
  `security`, `cli` and `mcp`, with exact internal version pins. The root and bench
  packages remain private.
- Add `agenthead doctor` with ordered checks, JSON diagnostics and safe fixes,
  `agenthead setup auto` with dry-run and removal support, and `AGENT_SETUP.md`.
  Doctor reads existing stores without migration and detects Claude keychain login.
- Add `@agenthead/security`: scoped local scanner adapters, SARIF ingest, findings,
  SBOMs, append-only audit records, expiring single-use approvals and a verified
  remediation flow, exposed through CLI commands and MCP tools.
- Add repository-checkout benchmark tasks pinned to commits and patch hashes,
  `agenthead-bench validate`, and a sandboxed argv-only `run_command` tool. Keep
  hidden tests and fixes separate until scoring.
- Fix verifier CHECK reporting to include only commands relied on for the verdict;
  record reviewer verdicts, downgrade reasons and redacted findings. Preflight
  Python checks and report checks that passed while the verifier blocked.
- Raise routed benchmark attempt timeouts to a 30-minute default and a one-hour
  maximum, passing the remaining run budget to each agent call.
- Expand CI to Linux, macOS and Windows with Node 22, 24 and 26, plus docs builds,
  link checks, dependency review, CodeQL, security auditing and offline smoke tests.
  Windows checks remain advisory.
- Redesign and polish the documentation site with branding, search, navigation,
  data figures and reduced-motion support. Add company setup requests, contact
  email and sponsor links.
  Add dark mode, a redesigned landing page, docs layout and sitemap (#145).
- Publish team-vs-single results on ten small tasks: all 40 attempts passed.
  Estimated team cost per success was 36.4% lower with baseline context and 39.5%
  lower with AgentHead packs, with longer wall time. The pack effects of -6.8%
  for teams and -2.0% for single runs have intervals crossing zero.

## 0.1.0 (2026-12-05)

First tagged version. The project was called Cortex before this release.

- Local evidence store: SQLite records and a byte-exact archive of what the agent
  reads, with search and staleness checks. A secret filter and a workspace
  boundary keep it inside the project directory.
- Context packs: a task-aware pack built within a token budget. Files are ranked by
  graph distance, change impact and path matches, target files come first, and
  secondary files get outlines. Packing is skipped when it would not pay, and the
  budget adapts to the task.
- Recovery: anything shortened or left out can be recovered by path or handle,
  byte for byte apart from filtered secrets, with a recovery log.
- Memory and ledger: shared project decisions and tasks with links and a
  stale-link report. An append-only verification ledger records facts, changes and
  checks, and a task counts as verified only when a passing check follows a change.
- Graph and outlines: an incremental tree-sitter code graph of definitions,
  references and imports for TypeScript, JavaScript and Python, with an optional
  LSP bridge that falls back to the graph.
- MCP server and setup: a stdio server with pack, recover, search, ingest and stats
  tools, plus `agenthead setup` for Claude Code, Codex CLI, Cursor and generic MCP
  clients. A Claude Code skill, hooks and plugin are included.
- Conductor: `agenthead agents` finds installed Claude, Codex and Cursor CLIs
  offline. `agenthead route` picks an agent, model and effort for plan, implement
  and verify. `agenthead run` runs an independent verifier loop, and parallel
  workers run in isolated git worktrees.
- Bench: a harness measuring cost per success on ten small coding tasks, with
  Claude and Codex CLI adapters, cold-cache attempts and a routed team against
  single model mode. Every cold-cache run was cheaper (-4% to -16% cost per
  success) and faster, but every 95% interval crosses zero, so the saving is not
  shown to be significant. An earlier -11% result came mostly from prompt caching
  across repeats. A Codex run estimated -5.9%, also crossing zero. The tasks are
  small, only two models were measured, and no large-repository or routed-team
  results are published.
- Packages are `@agenthead/*`, all private and not published to npm. They can be
  installed from local tarballs.
