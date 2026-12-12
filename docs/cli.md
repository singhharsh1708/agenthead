---
title: CLI reference
nav_order: 9
---

# CLI reference

`agenthead --help` is the command inventory, defined in
[`packages/cli/src/cli.ts`](https://github.com/singhharsh1708/agenthead/blob/main/packages/cli/src/cli.ts).
Run commands in the project root. Every command accepts `--json`. Errors go to
stderr and exit 2 for usage errors or 1 otherwise. `--help` or `-h` prints the
shared help, including after a command name.

> **Unreleased.** On main, not in v0.3.0, the latest release: `agenthead localize`,
> `agenthead local list|check|warm`, `pack --localize|--layout|--recite`,
> `run --localize|--require-repro|--repro-command|--allow-test-edits|--protected-tests`,
> the `devin-cli` agent, and the new `--kind doc` packing. Everything else here is in v0.3.0.
> Check which you have with `agenthead --version`: `0.3.0` is the release and
> `0.3.0+dev` is a build of `main`.

`agenthead --version` and `agenthead-mcp --version` print package versions.
`agenthead doctor [--fix] [--json]` checks the install and reports a fix command
for every check. It exits 0 for all ok, 1 for failures, 2 for warnings only.
`--fix` applies safe repairs and reports before and after; see
[Doctor](doctor.md) for check ordering and the stable version 1 JSON schema.

```sh
agenthead doctor [--fix] [--json]
```

## Start

```sh
npx -p @agenthead/cli -p @agenthead/mcp agenthead start
agenthead start [--yes] [--dry-run] [--json]
```

Start reuses discovery and `setup auto` to configure installed Claude Code,
Codex and Cursor clients, initialize `.agenthead/`, index code and run doctor.
Before any writes it lists client files, original backups, both databases and
possible SQLite sidecars. Storage repairs are previewed conservatively without
opening SQLite; doctor skips repairs that are already satisfied. A TTY on stdin and stdout prompts
`Apply these changes? (y/N)`; only `y` or `yes` followed by Enter approves.
Declining or EOF cancels without writing. Without both TTYs, `--yes` is required.
`--dry-run` works in either environment without approval and never writes.
Malformed client plans stop before any changes. A plan that changes while you
review it requires a new start invocation.

The CLI package has a single `agenthead` bin, so `npx @agenthead/cli start`
resolves it, but the CLI does not depend on the MCP package. The two-package
npx command supplies both binaries. Start refuses to apply when MCP is missing
and pins its absolute executable path in owned client configs so they can launch
it after npx exits. Clearing npm's cache may require rerunning `start`; a global
npm or Homebrew installation provides permanent binaries on PATH.

`--json` emits newline-delimited objects: a `phase: "preview"` object before
approval/writes, followed by `phase: "complete"` (including doctor results and
next steps) or `phase: "cancelled"`. The prompt goes to stderr. Completion uses
doctor's exit codes: 0 for all ok, 1 for failures, 2 for warnings only; declining
exits 0. Non-TTY refusal is a usage error (2).

## Evidence

| Command                                              | Behavior                                                           |
| ---------------------------------------------------- | ------------------------------------------------------------------ |
| `agenthead init`                                     | Create `.agenthead/`; safe to repeat.                              |
| `agenthead ingest <file>`                            | Store a file as `source` evidence.                                 |
| `agenthead ingest -`                                 | Store piped bytes as `tool_output`.                                |
| `agenthead pack --task "<text>" [--budget <tokens>]` | Select evidence for the task.                                      |
| `agenthead localize --task "<text>"`                 | Rank files, functions and lines from the code graph.               |
| `agenthead recover <handle>`                         | Write the archived bytes to stdout.                                |
| `agenthead stats tools --run <id>`                   | Local MCP pack/recover calls, errors, returned tokens and latency. |
| `agenthead stats`                                    | Store size, counts by kind, recoveries and CLI pack savings.       |

`ingest --kind <kind>` overrides the default. Kinds are `source`, `tool_output`,
`test_result`, `doc`, `decision`, `error` and `inference`. Binary input needs
`--kind tool_output`; it is archived but cannot be searched or packed. Save the
returned recovery handle. In JSON recovery, binary data is base64 with an
`encoding` field.

`--kind doc` stores documentation without pinning it in ordinary packs, even
when it contains requirements. Oversized documents can be compressed, excerpted
or omitted to fit the text budget; the recovery handle retains the full text.
Security reviews keep all evidence kinds full.

`pack --layout ranked|edges|descending` orders the items (default `ranked`,
unchanged; `descending` is an experimental A/B control);
`edges` and `descending` end with the task and `--recite` adds a request to list the evidence items
used, as labelled. See [packing](packing.md#layout). `pack --budget` is a positive whole number. Without it, AgentHead chooses 1,000 to
4,000 tokens and may send no pack. The budget counts evidence text, excluding
headers, task text and omission notes; pinned evidence can overflow it. CLI packs
recheck matching file hashes and skip stale records. See
[packing](packing.md).

`pack --localize graph` also ranks evidence with graph localization, and
`localize --task "<text>"` prints the candidates themselves: files, functions and
lines, each with a score and the reasons for it. Both use the last indexed code
graph, take `--loc-files <n>` (default 8) and `--loc-symbols <n>` (default 15),
and accept `--json`. `pack` stays as it was unless `--localize graph` is given, and
says on stderr when the graph was missing or stale and ranking fell back.
`localize` exits 1 with a hint to run `agenthead graph index` in that case. See
[graph](graph.md#localization). `run --localize graph` gives the planner the same
candidates ([conductor run](conductor-run.md)).

## Local models

> **Unreleased.** On main, not in v0.3.0, the latest release.

```sh
agenthead local list [--provider ollama|lmstudio] [--url http://localhost:11434]
agenthead local check <model>
agenthead local warm <model>
```

`local list` shows whether the server is up, the installed models with their
sizes, which are loaded now and the memory budget. `local check` runs the checks
the conductor runs before a local call (server up, model installed, fits in
memory) and exits 1 with the exact `ollama pull <model>` command when the model
is missing. `local warm` loads the model and prints the load time; it unloads other
models only if this one does not fit beside them. AgentHead never pulls a model. `--url` must be a
loopback address. Limits come from the `local` section of
`.agenthead/routing.json`. See [local models](local-models.md).

## Agent routing

```sh
agenthead route "Implement CSV export" [--size tiny|small|medium|large] [--risk low|medium|high]
agenthead route "Review authentication security" --json
agenthead route learn --from <bench-report.json> [--from <another.json>] [--tolerance 0.05] [--min-samples 3] [--dry-run]
agenthead route explain "Implement CSV export"
```

Explains agent, model and effort choices for planning, implementation and
independent verification, with ordered fallbacks. Uses `.agenthead/routing.json`
project overrides and caller-configured availability. Requires no initialized
store and never runs an agent or calls a model. See [agent routing](routing.md)
for defaults, configuration, learning metrics and fallback safety. `route learn`
writes suggested class/role preferences and their evidence; `--dry-run` writes
nothing. `route explain` includes the benchmark data behind a learned preference.
A choice that runs on a local model is marked `[local: ollama, $0]` and followed
by what that means and how to check it ([local models](local-models.md)); `--json`
lists them as `localModels`.

## Conductor

```sh
agenthead run "<task>" --budget-tokens 100000 --max-rounds 2
agenthead run "<task>" --require-repro --repro-command "npx vitest run {file}"
agenthead run "<task>" --agents /path/to/local-agents.mjs
agenthead run "<task>" --quota-cooldown 5 [--experimental-devin]
```

Plans, implements and requests an independent SHIP/BLOCK review. BLOCK permits
up to two fix rounds with a fresh review after each change. Token budgets stop
further dispatch. Changes and reported checks go in the verification ledger. Existing tests are
protected in every run; runner config edits are flagged for review.
`--allow-test-edits` records an explicit override for implement, with or without
`--require-repro`. `--protected-tests` replaces test globs only; runner config is
always audited. Python caches are skipped, verification copies omit them, and
conductor checks use an external temporary cache prefix; adjacent sourceless
bytecode remains protected.
Uses installed native adapters and `.agenthead/routing.json` overrides. A trusted
local module can override adapters via `--agents` or `AGENTHEAD_AGENTS_MODULE`.
See [Conductor run](conductor-run.md) for the integration contract, budget
accounting and exit statuses.

## Verification ledger

```text
agenthead ledger add fact --task <id> --text <text>
agenthead ledger add inference --task <id> --text <text>
agenthead ledger add change --task <id> --diff-file <path|->
agenthead ledger add change --task <id> --diff-hash <hash> --handle <handle>
agenthead ledger add check --task <id> --command <command> --exit-code <n> --output-file <path|->
agenthead ledger add check --task <id> --command <command> --exit-code <n> --output-hash <hash>
agenthead ledger add claim --task <id> --text <text> [--check <id>]
agenthead ledger show --task <id>
agenthead ledger status --task <id> [--require | --require-executed]
```

`--check` is repeatable for claims. Hash-based checks may also take `--handle`.
`ledger add` accepts `--provenance observed|inferred|executed|reported|imported`;
defaults depend on kind, with `executed` for checks. Only an executed check can
verify a task.
`ledger status` exits 0 for an unverified task unless `--require` is given.
`--require-executed` exits 1 unless the task is verified by checks the conductor
itself ran (those with executor metadata); a check recorded with `ledger add` is
ignored. `--require` is the caller's-attestation rule and is unchanged.
The [ledger guide](ledger.md) explains verification.

## Decisions, tasks and evidence links

```text
agenthead decision add "<title>" [--body <text>] [--status <status>] [--supersedes <id>] [--link <evidence-id>]
agenthead decision list [--status <status>]
agenthead decision show <id>
agenthead task add "<title>" [--notes <text>] [--status <status>] [--link <evidence-id>]
agenthead task list [--status <status>]
agenthead task update <id> [--title <text>] [--status <status>] [--notes <text>] [--link <evidence-id>]
agenthead links citing <evidence-id>
agenthead links stale
```

`--link` is repeatable. Decision statuses are `proposed`, `accepted` (default)
and `rejected`; lists can also filter `superseded`. Task statuses are `open`
(default), `in_progress`, `blocked`, `done` and `cancelled`. Updates replace
supplied task fields and add links. Credentials and text that looks like model
reasoning are refused. See [memory](memory.md).

## Graph and navigation

```sh
agenthead graph index
agenthead definitions src/main.ts:12:7
agenthead references src/parser.ts:3:17 --json
```

Positions use one-based lines and UTF-16 columns. Navigation updates the graph
first and reports its source. The default is syntactic name matches; setting
`AGENTHEAD_LSP=on` enables installed language servers, which can run project code.
See [graph](graph.md).

## Agent discovery

```sh
agenthead agents
agenthead agents --json
```

List Claude Code, Codex CLI, Cursor CLI, the experimental Devin API adapter and
the Devin CLI (`devin-cli`) with their local installation/authentication status.
`devin-cli` reads its login from `devin auth status`. Devin reports `auth-missing`
without `DEVIN_API_KEY`. No model call or agent subprocess is made. See [conductor](conductor.md)
for status meanings, adapter commands and the library interface.

## Agent setup

```text
agenthead setup claude-code [--hooks] [--remove] [--dry-run]
agenthead setup codex [--remove] [--global] [--yes] [--force] [--dry-run]
agenthead setup cursor [--remove] [--dry-run]
agenthead setup generic [--dry-run]
agenthead setup auto [--dry-run] [--remove] [--purge]
```

Setup registers the MCP server and agent instructions for
[Claude Code](integrations/claude-code.md), [Codex](integrations/codex.md) or
[Cursor](integrations/cursor.md). The file-writing commands merge existing
configuration and back it up; `--remove` undoes setup. For Codex, `--force`
replaces a server pointing at a different checkout or removes a customized
server with `--remove`. [Generic setup](integrations/generic.md) prints MCP JSON
without writing files.

`agenthead setup auto` detects installed clients, runs their setup, initializes
and indexes the project, then runs doctor with safe repairs. `--dry-run` prints
the planned files and commands without writes or MCP processes. `--remove`
removes owned config for all supported clients and skips doctor. It offers to
delete `.agenthead/` in a terminal; scripts retain it unless `--purge` is supplied.
Clean removal exits 0. Setup adds `.agenthead/` to `.gitignore`. Claude Code setup
merges the MCP tool allow rule; Codex setup reports missing project trust.
`setup codex --global` writes user config only after confirmation; use
`--global --yes` for explicit noninteractive consent.
All individual setup targets also support `--dry-run`. Backups retain their
original contents across repeated setup, repair and removal.

To undo setup and delete this project's local data:

```sh
npx -p @agenthead/cli -p @agenthead/mcp agenthead setup auto --remove
rm -rf .agenthead
npm uninstall --global @agenthead/cli @agenthead/mcp # npm installation
# Or, for a Homebrew installation:
brew uninstall agenthead
```

With a permanent CLI, `agenthead setup auto --remove` is equivalent.
Removal also recognizes direct absolute MCP paths saved by start. It preserves
unrelated configuration and original backups; `.agenthead/` contains local
evidence, project memory and the graph index, so delete it only to discard those.

## Claude Code hooks

```text
agenthead hook post-tool [--task <id>]
agenthead hook stop [--task <id>]
```

Hooks read a Claude Code event from stdin. Task precedence is `--task`, then
`AGENTHEAD_TASK`; the stop hook blocks stopping once for an unverified task. Hook
errors are reported to stderr without failing Claude Code. See the
[integration guide](integrations/claude-code.md).

## Parallel workers

```sh
agenthead parallel /tmp/plan.json --json
```

Run independent parts with declared file ownership in isolated Git worktrees,
then merge their branches serially. Overlapping splits and out-of-scope changes
are refused. See [parallel workers](conductor-parallel.md) for the plan schema,
command adapter, failure reports and recovery.

## Defensive security

```sh
agenthead security scope init
agenthead security scope show --json
agenthead security scan --tools semgrep,gitleaks,osv-scanner --json
agenthead security scan --tools trivy,bandit,gosec --json
agenthead security verify-artifact <file> --bundle <sigstore-bundle> --identity <id> --issuer <iss> --json
agenthead security verify-artifact <file> --bundle <sigstore-bundle> --identity <id> --issuer <iss> --attestation <provenance.json> --json
agenthead security findings --open --severity high --json
agenthead security show <finding-id-or-fingerprint> --json
agenthead security ingest report.sarif --json
agenthead security suppress <finding-id> --reason "Reviewed false positive"
agenthead security audit --json
agenthead security approve <request-id>
agenthead security deny <request-id>
agenthead security sbom --json
agenthead security fix <finding-id> --approve <prior-operation-id>
```

Scans are offline-only and scoped to permitted local files. Default discovery
skips missing tools; explicitly requested missing tools exit 2. Scanner errors
exit 1; required, denied, expired or reused approvals exit 3. Online OSV modes,
Semgrep registry rulesets and remote configs are refused outright in phase 1.
Trivy requires the scoped local DB files in `security-trivy-cache/db/` and
refuses downloads. Bandit emits JSON; Gosec emits SARIF with companion JSON
analysis diagnostics. All share the existing limits, secret filtering and
finding fingerprints. `doctor` lists these tools and Cosign in `security.tools`.

`verify-artifact` runs installed Cosign `verify-blob --offline` with the provided
bundle and exact identity/issuer, using scoped `security-sigstore/trusted_root.json`
provisioned separately. Optional `--attestation` checks a SLSA v1/v0.2 subject
SHA-256 and exact builder id against scope `slsa.allowedBuilders` (empty by
default). This separate statement check does not authenticate its signature;
results report `provenance.authenticated: false`. Outcomes and input hashes are
append-only ledger facts. Missing Cosign exits 2; failed checks or unavailable
trust material exit 1; success exits 0. No artifact execution or network access
is enabled.

Remediation uses the existing conductor, scanner rechecks
and project tests, then requests separate approval to apply the stored patch.
Each request must first be authorised by the user running `agenthead security
approve <request-id>` in their own terminal, with both stdin and stdout on TTYs.
Then repeat the exact original operation with `--approve <request-id>` to consume
that authorisation once, within 15 minutes of the request. A printed request ID
alone is refused; execution and patch application require separate requests.
See [security module](security-module.md)
for the scope schema, tool installation, approvals and containment limits.

## Architecture diagrams

```sh
agenthead diagram modules --format mermaid
agenthead diagram impact GraphStore --depth 2 --max-nodes 40
agenthead diagram overview --format html --out architecture.html --evidence
```

Views are `modules`, `impact <path|symbol>` and `overview`. Formats are `mermaid`
(default), `svg` and `html`. `--depth` defaults to 2, `--max-nodes` to 80;
`--out` writes a file, `--evidence` adds stored evidence metadata, and `--json`
returns the view, statistics and rendered output. Diagrams read the last indexed
graph; run `agenthead graph index` first. See [diagrams](diagrams.md).
