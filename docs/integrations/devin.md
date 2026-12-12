---
title: Devin integration
nav_order: 29
---

# Devin (experimental)

Devin uses a remote API, authenticated with the user's `DEVIN_API_KEY`. AgentHead
adds no credentials. Set the variable in your environment and keep it out of
project files. `agenthead agents` reports `auth-missing` without the key. Discovery
only checks whether the key exists; it does not validate entitlement or make a
network request.

```sh
agenthead agents
agenthead run "Implement the requested change in the configured repository" --experimental-devin
```

Add a Devin preference to `.agenthead/routing.json`, keeping a local independent
verifier available. For example, merge this section into an existing configuration:

```json
{
  "classes": {
    "feature": {
      "plan": [{ "agent": "devin", "model": "devin", "effort": "high" }],
      "implement": [{ "agent": "devin", "model": "devin", "effort": "high" }]
    }
  }
}
```

The conductor discovers Devin alongside installed agents. An explicit `agents`
inventory must also include Devin and the local verifier agents. Model and effort
are routing labels for this adapter; the public session endpoint does not offer
model/effort selection, so AgentHead does not send invented API parameters.
Devin supports explicit `plan` and `implement` roles only. The router and conductor
exclude it from every verification call.

## Devin CLI (local)

The official [Devin CLI](https://docs.devin.ai/cli) is a second, separate agent,
`devin-cli`, that AgentHead runs as a local process in the workspace. Keep the API
adapter above for the remote flow; `devin-cli` needs no `DEVIN_API_KEY` and no
experimental flag. It plans, implements and verifies. The model is Devin's, not a
local one: the CLI still uses your Devin account and bills credits.

Log in once with `devin auth login`. Discovery, doctor and every call read
`devin auth status`, and fail closed: only output that starts with "Logged in"
counts as logged in. "Not logged in" or any text AgentHead does not recognise
makes the CLI unavailable, and a call that reaches it says "Devin CLI is not
logged in. Run `devin auth login`" (or "Could not confirm ...") without starting
`devin -p`, which would try to open a login flow. (The logged-in wording has not
been seen from a logged-in CLI here; if yours prints something else, doctor will
say login is not confirmed.)

Flags used, confirmed against `devin --help` (devin 3000.17.16) and the
[command reference](https://docs.devin.ai/cli/reference/commands):

| Flag                              | Why                                                                                                                                                 |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-p`                              | Non-interactive print mode, run in the workspace directory.                                                                                         |
| `--prompt-file <file>`            | The prompt, in a private file outside the worktree, never on the command line.                                                                      |
| `--respect-workspace-trust false` | Print mode cannot show the trust prompt and fails in an untrusted directory.                                                                        |
| `--permission-mode normal`        | Planner: edits and commands prompt, and print mode cannot answer, so it cannot edit.                                                                |
| `--permission-mode smart`         | Implementer and verifier: workspace edits are auto-approved, safe commands run.                                                                     |
| `--process-model in-process`      | Runs the agent inside the command, so a timeout kills it. By default Devin uses a shared background daemon that would outlive the call.             |
| `--config <empty file>`           | Planner only: a temporary `{}` config instead of your user config, so an `allow` rule or default `permission_mode` there cannot let a planner edit. |
| `--sandbox`                       | On macOS (Seatbelt, no setup). Elsewhere off unless configured; Devin refuses to start if it cannot build the sandbox.                              |
| `--model <model>`                 | Omitted for the model name `default`, so Devin uses its own default.                                                                                |
| `--export <path>`                 | Writes the conversation in ATIF after each turn: usage, turns and the reply.                                                                        |

`DEVIN_MODEL`, `DEVIN_PERMISSION_MODE` and `DEVIN_SANDBOX` are removed from the
child's environment so the flags decide. What `--config` replaces was not verified
against a logged-in CLI: the docs list project files (`.devin/config.json`,
`.devin/config.local.json`) and a system policy file as separate layers, and those
may still apply to a planner. The backstop is the conductor's own check: a planner
that changed any file fails the call and the run falls back, as for every planner.

Route to it with a target whose model is a Devin model name or `default`:

```json
{
  "classes": {
    "feature": {
      "implement": [
        { "agent": "devin-cli", "model": "default", "effort": "high" }
      ]
    }
  }
}
```

Usage comes from the ATIF export (`final_metrics`, or summed step metrics;
`prompt_tokens` includes cached tokens). The export format was not verified
against a logged-in CLI when this was written, so the parser reads only fields
it finds and a missing figure stays missing. With no usable export, usage is
estimated from the visible text and marked estimated. **Cost is never $0:** the
run uses a `--pricing` entry for the model if you give one (an estimate), the
positive `total_cost_usd` an export reports (as `reportedCostUsd`), and otherwise
leaves `cost` absent, because Devin bills credits, not tokens. A reported cost of
0 (or less) on a call that used tokens is treated as not reported.

## Remote workspace and local changes

Configure the repository/environment in Devin beforehand and identify the
repository and intended base revision in the task prompt. AgentHead sends the
prompt, not a local repository archive, dirty files or credentials. Devin cannot
see the caller's `cwd`; local uncommitted changes must be supplied in task context
if needed. A planning prompt requests no remote edits, but this is a prompt-level
constraint, not a remote read-only permission guarantee.

Implementation asks Devin for a complete unified text Git diff in
`structured_output.patch`, including new files. It runs `git apply --numstat -z`,
rejects protected `.git`/`.agenthead` paths and traversal, checks with
`git apply --check`, and applies the patch to the local checkout. Moves must use deletion/addition rather than rename/copy metadata; binary patches
are unsupported. A missing, invalid or conflicting patch fails the attempt and allows normal fallback.
No automatic commit, push or PR is performed by AgentHead. The remote agent's
own account permissions still apply. The conductor independently captures local
changes and runs the existing independent verification flow.

## API contract

This implementation follows the documented **legacy v1** API, checked on
2026-12-06. Because it relies on a legacy remote interface and structured patch
output, it requires explicit experimental opt-in even when the key is present.
The implementation uses Node's built-in fetch with bearer authentication:

| Operation                  | Request                                                                              | Required response                                                          |
| -------------------------- | ------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| Create                     | `POST https://api.devin.ai/v1/sessions` with `prompt` and `structured_output_schema` | `session_id`                                                               |
| Poll                       | `GET /v1/sessions/{session_id}`                                                      | `status_enum`, then `structured_output.message` and implementation `patch` |
| Stop failed/cancelled work | `DELETE /v1/sessions/{session_id}`                                                   | Successful HTTP status                                                     |

`finished` completes a call; `blocked` and `expired` fail it. Working/resume states
continue polling every two seconds. Unknown string states are polled until the
configured timeout; missing states or output fail closed. Prompts longer than
30,000 characters are rejected before creating a session. HTTP errors produce
status diagnostics without echoing server response bodies. Keys are scrubbed
from returned text, and redirects are refused.

Official references: [create a session](https://docs.devin.ai/api-reference/v1/sessions/create-a-new-devin-session),
[retrieve session details](https://docs.devin.ai/api-reference/v1/sessions/retrieve-details-about-an-existing-session),
and [terminate a session](https://docs.devin.ai/api-reference/v1/sessions/terminate-a-session).

```ts
import { DevinAgentAdapter } from "@agenthead/conductor";

const adapter = new DevinAgentAdapter({ experimental: true, maxAcuLimit: 5 });
const result = await adapter.run({
  role: "implement",
  prompt:
    "In the configured repository at the expected base, fix the CSV parser.",
  cwd: process.cwd(),
  permissions: "workspace-write",
  timeoutMs: 300_000,
});
```

The constructor snapshots the environment. Per-call `env` overrides it.
`maxAcuLimit` is an optional positive whole-number remote ACU cap. `baseUrl` and
`pollIntervalMs` support integration testing; production URLs require HTTPS,
and HTTP is allowed only on loopback. Tests dispatch requests through a fake HTTP server in process, with
no sockets, external service calls or real credentials.

The timeout covers creation, polling and local patch application. Cancellation
and failed calls attempt remote termination with a separate five-second bound;
failed termination is reported and remote work may continue. If creation was
accepted but its response was lost, AgentHead has no session ID to terminate.
A timeout is a failed call, never a successful partial result. The v1 response
has no normalized token counters used by AgentHead, so usage remains absent and
the conductor labels its normal token estimates. ACUs are not converted into
invented token usage or USD prices.
