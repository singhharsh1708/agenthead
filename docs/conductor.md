---
title: Conductor agents
nav_order: 16
---

# Conductor agents

Install `@agenthead/conductor` from npm, or use the [release tarball and source alternatives](install.md).
It runs installed coding agents through their own CLIs using the user's existing account;
AgentHead supplies no API key. The optional [Devin API adapter](integrations/devin.md) uses a user-supplied key. Running an adapter submits work to that agent and
consumes its account's allowance. Discovery itself is offline.

## Discover agents

```sh
agenthead agents
agenthead agents --json
```

No `.agenthead` store is required. Discovery looks for executable files on `PATH`
and reads small local auth/config files. It never launches an agent, runs a
prompt or calls a model. The output includes the native agents and the experimental Devin API adapter:

| ID       | Required executable | Login evidence                                                                  |
| -------- | ------------------- | ------------------------------------------------------------------------------- |
| `claude` | `claude`            | `.claude/.credentials.json` or an existing auth environment variable            |
| `codex`  | `codex`             | `.codex/auth.json` with credential fields or `CODEX_API_KEY`                    |
| `devin`  | none (remote API)   | `DEVIN_API_KEY`                                                                 |
| `cursor` | `cursor-agent`      | `.cursor/cli-config.json`, `.config/cursor/cli-config.json` or `CURSOR_API_KEY` |

Paths are relative to the user's home. `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and
`XDG_CONFIG_HOME` override their respective directories. The `cursor` editor
launcher alone does not provide the Cursor adapter.
`OPENAI_API_KEY` alone is not Codex login evidence and yields `auth-unknown`.

`available` means the binary and local credential evidence were found. It does
not validate expiration, account entitlement or service connectivity.
`not-installed` means the required binary was absent. `login-required` means
Codex has no readable file-backed login, environment key or configured OS credential store.
`auth-unknown` means an installed agent has no supported local login evidence;
an OS credential store may still hold a valid login. In particular, Codex with
`cli_auth_credentials_store = "keyring"` or `"auto"` in its user `config.toml` reports
`auth-unknown` when `auth.json` is absent. Discovery never queries the keyring.
Generic command templates are configured by callers and are not discovered.
JSON includes `id`, `name`, `binary`, `installed`, `loggedIn` and `status`;
`loggedIn` is null when unknown. Credential contents are never returned.

## Run an adapter

After installing the release tarballs, a project can use the package:

```ts
import { CodexAgentAdapter } from "@agenthead/conductor";

const adapter = new CodexAgentAdapter();
const result = await adapter.run({
  prompt: "Implement the requested change and run the project checks.",
  cwd: "/absolute/path/to/project",
  model: "your-model",
  effort: "medium",
  permissions: "workspace-write",
  timeoutMs: 300_000,
});
```

`agentRegistry` exposes the built-in IDs, labels, binary names and adapter
factories. The exported `AgentAdapter` interface has `name` and
`run({ prompt, cwd, model?, effort?, permissions?, allowBash?, timeoutMs?, env? })`.
Constructors accept `binary` and `env` overrides, including executable paths with spaces. The
constructor snapshots `process.env` by default; the run's `env` overrides that
snapshot. No shell parses the command or prompt. Prompts are written to stdin,
then stdin is closed; leading dashes and large prompts remain task text.

| Adapter              | Command                                                                                                                                    |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `ClaudeAgentAdapter` | `claude -p --permission-mode <mode> --no-session-persistence [--allowedTools Bash] --model <model> --output-format json --effort <effort>` |
| `CodexAgentAdapter`  | `codex exec -o <temporary-file> --json --ephemeral --skip-git-repo-check -s <permissions> -m <model> -c model_reasoning_effort=<effort> -` |
| `CursorAgentAdapter` | `cursor-agent -p [--force] --model <model> --output-format json`                                                                           |

Omitted model and effort values leave the CLI's defaults in effect. Claude's
`--effort`, `--no-session-persistence` and permission mode values were checked
with `claude --help`; use a CLI version supporting these flags. Cursor effort
is omitted because no supported flag is assumed.

`permissions` accepts `read-only` or `workspace-write` and defaults to
`workspace-write` for implementation tasks. Codex always receives the selected
sandbox with `-s` and skips the Git repository check, as documented in the
[official OpenAI CLI reference](https://developers.openai.com/codex/cli/reference/).
Claude maps `workspace-write` to `acceptEdits` and `read-only` to `plan`.
In headless mode, `acceptEdits` permits file edits but denies other Bash
commands, including test commands, unless the user's Claude tool permissions
already allow them. The conductor's verify role sets `allowBash: true` in its
disposable copy, adding `--allowedTools Bash` for noninteractive checks. This
flag is documented in the [Claude Code CLI reference](https://code.claude.com/docs/en/cli-reference).
It approves arbitrary Bash commands with the user's access, including outside
the copy and over the network; the copy provides no OS-level isolation.
`allowBash` is ignored with `read-only` and is off by default for direct adapter
calls. Codex's `workspace-write` sandbox permits edits and test
commands. The option selects each CLI's permission mode; it does not promise
the same command access across agents.
Cursor adds `--force` only for `workspace-write`; this flag enables headless
auto-run, workspace trust and MCP confirmations, as documented in the
[Cursor CLI changelog](https://cursor.com/changelog/cli-feb-18-2026).
For `read-only`, Cursor omits `--force`; its existing user permission settings
still apply. These mappings use each CLI's permission controls, and do not
provide an additional filesystem sandbox. Generic commands own their permission
flags; the adapter does not inject them.

Conductor runs use the user's real agent configuration, including personal
settings, skills and MCP registrations. Codex inherits `CODEX_HOME` (or its
normal default) and the supplied environment, and still receives `--ephemeral`.
It can use file-backed, keyring or environment-based authentication; conductor
does not require `auth.json` or replace it. Claude receives
`--no-session-persistence`. Bench explicitly opts into Codex isolation with the
shared `copyCodexAuth` helper; its configuration and credential behavior remain
unchanged.

## Results and limits

Results include `exitCode`, `usage`, `changedFiles`, `stdoutTail`, `stderrTail`
and `timedOut`. A nonzero exit remains nonzero. A signal or launch failure has a
null exit code; diagnostics describe launch failures. Timeout defaults to five minutes. The whole process group receives
SIGTERM, followed by SIGKILL after a two-second grace period on macOS and Linux.
Windows uses `taskkill /T /F` to stop the child and its descendants immediately;
Windows does not support graceful POSIX signal delivery or POSIX process-group
signalling. Detached descendants can escape a POSIX process group.

Usage is absent if no valid counters were reported. Codex's `turn.completed`
JSONL records are summed, including usage before failure or timeout. Claude's
JSON result normalizes uncached input plus cache reads/writes into total
`inputTokens`. `cachedTokens` and `cacheWriteTokens` are input subsets;
`reasoningTokens`, when reported, is an output subset. Cursor usage is read
only when its JSON result includes Claude-style token fields. No prices or
estimated token counts are invented. JSON records over 4 MiB are skipped.

Changed paths are determined by snapshots of
`git status --porcelain -z --untracked-files=all -- .` before and after the run.
Results include paths whose status changed, paths that became clean or were
removed, and newly untracked files. Pre-existing dirty or untracked paths with
unchanged status are excluded. This is a status comparison: further content
edits that leave the same status cannot be detected. Renames and filenames with
spaces or newlines are parsed from NUL-separated records. Unborn repositories
are supported. Paths are relative to `cwd`, including repository subdirectories.
A non-Git directory (or failed snapshot) returns an empty list with an
explanation in `stderrTail`.

`RunResult.finalMessage` captures assistant output independently of diagnostic
tails, capped at a 256 KiB UTF-8 prefix. Claude extracts the JSON `result` text;
Codex reads the final reply from a private temporary `-o` last-message file,
falling back to the last completed `agent_message` when the file is missing,
unreadable or empty. The file is removed after each call, including failed calls.
The flag is documented in the [official OpenAI CLI reference](https://developers.openai.com/codex/cli/reference/).
Cursor and generic commands keep
stdout. Native JSON events without assistant text return an empty message;
plain output remains supported. The final message is secret-filtered too.
An empty Codex planner reply adds the last ten event types (including item types)
to `stderrTail`, without tool output or event bodies.

Each output tail is capped at 4 KiB, filtered with core's `SecretFilter` plus
known environment and file-backed Codex credentials (observed before and after
the run). Environment-derived secret literals must be at least eight characters;
obvious booleans, digits-only values and paths are skipped. A cut first line is
discarded to avoid partial credentials. Filtering can miss unknown secrets;
tails can still contain task text and code. Raw agent output is not persisted.

## Generic commands

```ts
import { CommandAgentAdapter } from "@agenthead/conductor";

const adapter = new CommandAgentAdapter({
  name: "local-agent",
  command: ["my-agent", "--model", "{model}", "--effort", "{effort}"],
});
```

`command` is an executable followed by argument templates. `{prompt}`, `{cwd}`,
`{model}` and `{effort}` are replaced literally inside individual arguments;
missing optional values become empty strings. The prompt also goes to stdin.
Use stdin to keep prompts out of process arguments. Authentication belongs to
the command itself. A generic command can report usage with a JSON result
record such as `{"type":"result","usage":{"input_tokens":10,"output_tokens":2}}`;
otherwise usage remains unknown.

## Development

The package uses the root build, typecheck, lint, formatting and Vitest setup.
All adapter tests use fake local executables, temporary Git repositories and
fake credentials. No tests invoke a real agent or model service:

```sh
npm test -- packages/conductor packages/cli/src/agents-command.test.ts packages/bench/src/codex.test.ts
```

The benchmark imports conductor's process registry, detached process runner,
Codex auth isolation, usage normalization and context rendering. Its pricing,
checks, prompts, limits and stop-on-pass policy remain in bench.

## Devin API adapter (experimental)

The registry also includes `devin`, which requires `DEVIN_API_KEY` and no local
binary. Discovery returns `auth-missing` without the key and `available` with
local key evidence; it makes no Devin API request and never returns the key.
Execution requires explicit `--experimental-devin` or constructor
`experimental: true`. It supports plan and implement only. Devin is never
eligible for verification, including when a custom route is supplied.

This adapter sends prompts to Devin's remote session API using the user's key.
Implementation retrieves a structured patch, checks it and applies it locally;
remote edits alone cannot satisfy the conductor's captured-change requirement.
See [Devin integration](integrations/devin.md) for setup, the API contract and
remote repository limits.

## Local models and the Devin CLI

> **Unreleased.** On main, not in v0.3.0, the latest release.

`RunOptions` takes `provider` (`ollama` or `lmstudio`), `baseUrl` and
`localContext` for the Codex and Claude adapters: Codex gets `--oss
--local-provider` and Claude Code gets the local server's Anthropic-compatible
endpoint through environment variables for that one call (`localClaudeEnv`).
`LocalModelManager` in `local-models.ts` detects the server, lists installed and
loaded models, checks memory, warms a model, queues calls and unloads other
models only when the new one does not fit beside them. The registry also has `devin-cli`, the official Devin CLI run locally
(`DevinCliAdapter`). See [local models](local-models.md) and
[Devin](integrations/devin.md#devin-cli-local).

## Quota-aware fallback

When an adapter fails with a recognized rate-limit or quota diagnostic, the
conductor cools down the agent across all models in the failing role for five minutes,
then immediately tries the next routed preference. Claude limit/reset and credit
balance errors, Codex `usage_limit_reached`/429 errors, and Cursor usage-limit or
`RESOURCE_EXHAUSTED` errors are recognized from provider/CLI error lines in stderr
or the adapter's own error text. Agent-written stdout and final messages are not
quota evidence. Exit codes alone, including 429 and 402, do not establish a quota failure.
Timeouts are handled by the existing timeout policy.

Use `agenthead run "<task>" --quota-cooldown 10` or programmatic
`quotaCooldownMinutes: 10` to change the positive whole-minute duration. Cooldowns
live in the current run's state and expire by wall-clock time; they do not modify
routing configuration or persist health into another run. The runner does not
sleep waiting for recovery. Exhausted eligible fallbacks stop the run.

Run JSON includes `cooldowns` entries with agent, role, reason and ISO `until`.
The failed attempt and ledger inference record `quotaFailure` and `cooldownUntil`;
text summaries print the cooldown events. Failed or partially successful authors
remain excluded from verification even after their cooldown expires. A cooldown affects new calls in the same role only; it does not remove a
structurally independent verifier or prevent fallback to another verifier.
When fallbacks fail, the summary retains the original errors.

## Check evidence views

Conductor-owned reproduction and regression checks capture combined stdout/stderr,
retaining the first 8 MiB and a rolling last 8 MiB. Larger output is marked as
truncated with its total byte count. The filtered capture is retained on the
result for all assertion, load-error and custom-pattern classification and is
archived as evidence before selecting a view. A failure or load error that
appears only in the dropped middle of a larger output is not seen by
classification.
The parent handoff includes the command, exit code, first failure, traceback and
last summary line, within 100 lines and 4 KiB. Agent-facing views omit recovery
handles: checks write to the conductor's parent-project store, while children
may use a disposable project copy whose MCP server or `agenthead recover` reads
that copy's store. Newly archived parent evidence is unavailable there. The
conductor retains the handle internally; recovery is available from the parent
project's store.
This controls conductor-owned output and parent handoffs. It does not control
Bash or Read output produced inside a child CLI. Existing 4 KiB agent diagnostic
tails and the 256 KiB final-message limit are separate limits.
