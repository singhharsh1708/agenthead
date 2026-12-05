---
title: Conductor agents
nav_order: 22
---

# Conductor agents

`@atelyohq/cortex-conductor` is a private workspace package that runs installed
coding agents through their own CLIs. It uses the user's existing account;
Cortex supplies no API key. Running an adapter submits work to that agent and
consumes its account's allowance. Discovery itself is offline.

## Discover agents

```sh
cortex agents
cortex agents --json
```

No `.cortex` store is required. Discovery looks for executable files on `PATH`
and reads small local auth/config files. It never launches an agent, runs a
prompt or calls a model. The output includes all three registered agents:

| ID       | Required executable | Login evidence                                                                  |
| -------- | ------------------- | ------------------------------------------------------------------------------- |
| `claude` | `claude`            | `.claude/.credentials.json` or an existing auth environment variable            |
| `codex`  | `codex`             | `.codex/auth.json` with credential fields                                       |
| `cursor` | `cursor-agent`      | `.cursor/cli-config.json`, `.config/cursor/cli-config.json` or `CURSOR_API_KEY` |

Paths are relative to the user's home. `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and
`XDG_CONFIG_HOME` override their respective directories. The `cursor` editor
launcher alone does not provide the Cursor adapter.

`available` means the binary and local credential evidence were found. It does
not validate expiration, account entitlement or service connectivity.
`not-installed` means the required binary was absent. `login-required` means
Codex has no readable file-backed login; run `codex login` before using the
adapter. `auth-unknown` means Claude or Cursor is installed but no supported
local evidence was found; an OS credential store may still hold a valid login.
Generic command templates are configured by callers and are not discovered.
JSON includes `id`, `name`, `binary`, `installed`, `loggedIn` and `status`;
`loggedIn` is null when unknown. Credential contents are never returned.

## Run an adapter

After building the monorepo, another workspace can use the package:

```ts
import { CodexAgentAdapter } from "@atelyohq/cortex-conductor";

const adapter = new CodexAgentAdapter();
const result = await adapter.run({
  prompt: "Implement the requested change and run the project checks.",
  cwd: "/absolute/path/to/project",
  model: "your-model",
  effort: "medium",
  timeoutMs: 300_000,
});
```

`agentRegistry` exposes the built-in IDs, labels, binary names and adapter
factories. The exported `AgentAdapter` interface has `name` and
`run({ prompt, cwd, model?, effort?, timeoutMs?, env? })`. Constructors accept
`binary` and `env` overrides, including executable paths with spaces. The
constructor snapshots `process.env` by default; the run's `env` overrides that
snapshot. No shell parses the command or prompt. Prompts are written to stdin,
then stdin is closed; leading dashes and large prompts remain task text.

| Adapter              | Command                                                                         |
| -------------------- | ------------------------------------------------------------------------------- |
| `ClaudeAgentAdapter` | `claude -p --model <model> --output-format json --effort <effort>`              |
| `CodexAgentAdapter`  | `codex exec --json --ephemeral -m <model> -c model_reasoning_effort=<effort> -` |
| `CursorAgentAdapter` | `cursor-agent -p --model <model> --output-format json`                          |

Omitted model and effort values leave the CLI's defaults in effect. Claude's
`--effort` flag was checked with `claude --help`; use a CLI version supporting
that flag when supplying effort. Cursor effort is omitted because no supported
flag is assumed. Permission and project settings follow each CLI's normal
headless behavior; conductor does not add permission bypass flags.

Codex gets a fresh temporary `CODEX_HOME` containing only a copy of the user's
`auth.json`. Personal config, skills, sessions and MCP registrations are not
copied. API-key environment variables are removed for Codex, keeping the
existing login. Changed valid auth JSON is preserved atomically with its
original permissions before cleanup, including on a failed exit or timeout.
Project config and host policies still apply. This is configuration isolation,
not a sandbox for agent code. Use trusted workspaces.

## Results and limits

Results include `exitCode`, `usage`, `changedFiles`, `stdoutTail`, `stderrTail`
and `timedOut`. A nonzero exit remains nonzero. A signal, launch failure or auth
preparation failure has a null exit code; diagnostics describe launch/auth
failures. Timeout defaults to five minutes. The whole process group receives
SIGTERM, followed by SIGKILL after a two-second grace period. On Windows only
the direct child is signalled. Detached descendants can escape the group.

Usage is absent if no valid counters were reported. Codex's `turn.completed`
JSONL records are summed, including usage before failure or timeout. Claude's
JSON result normalizes uncached input plus cache reads/writes into total
`inputTokens`. `cachedTokens` and `cacheWriteTokens` are input subsets;
`reasoningTokens`, when reported, is an output subset. Cursor usage is read
only when its JSON result includes Claude-style token fields. No prices or
estimated token counts are invented. JSON records over 4 MiB are skipped.

Changed paths come from `git diff --name-only -z --relative HEAD -- .` in `cwd`
after the process exits, covering tracked staged and unstaged changes. They
include pre-existing changes and exclude untracked files. An unborn repository
uses the staged and unstaged diffs; a non-Git directory returns an empty list.
Paths are relative to `cwd`, including when it is a repository subdirectory.

Each output tail is capped at 4 KiB, filtered with core's `SecretFilter` plus
known environment and copied Codex credentials. A cut first line is discarded
to avoid partial credentials. Filtering can miss unknown secrets; tails can
still contain task text and code. Raw agent output is not persisted.

## Generic commands

```ts
import { CommandAgentAdapter } from "@atelyohq/cortex-conductor";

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
