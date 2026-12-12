---
title: Installation doctor
nav_order: 26
---

# Installation doctor

Run `agenthead setup auto` in the project to configure installed clients,
initialize the store, index code and run doctor. Preview with
`agenthead setup auto --dry-run`; it plans files and backups without writing or
starting MCP. It lists `agenthead init` only for a missing store or supported old
schema, and `agenthead graph index` only for a missing, unreadable, incompatible
or stale graph (including parse errors). `agenthead setup auto --remove` removes
owned client configuration (including for uninstalled clients), preserves backups, then diagnoses without
reinstalling it. Individual setup targets also accept `--dry-run`.

```sh
agenthead doctor
agenthead doctor --json
agenthead doctor --fix --json
```

Doctor checks in order: Node >=22; CLI/MCP PATH and matching versions (including
the running CLI); project resolution; store schema and SQLite `integrity_check`;
Git; workspace boundary and secret filtering; installation, local login evidence
and parsed MCP configuration for Claude Code, Codex and Cursor; MCP `initialize`
and `tools/list`; graph freshness; routing for plan, implement, verify and an
independent verifier. Each text check has `ok`, `warn`, `fail` or `skip`;
only warnings and failures display a `| fix:` command. JSON retains the `fix`
field for every check. Run fixes from the reported project root.

Exit codes are **0** for all checks ok or skipped, **1** for any failure and **2**
for warnings without failures. Missing optional clients have informational
`skip` results for installation, login and config, with `agenthead doctor` as
their recheck command; they do not affect the exit code. For installed clients,
missing/unknown login evidence produces warnings. No Git repo,
graph staleness and unavailable routing produce warnings. Missing store/binaries,
invalid config, safety failures and failed MCP probes produce failures. An
installed client with missing AgentHead config fails. For an ok check, the JSON
`fix` is a repeatable verification or maintenance command, omitted in text.

Store and graph inspection open the existing databases directly in SQLite's
read-only mode, without migrations. SQLite coordinates reads with concurrent
writers and may create `-shm` and `-wal` sidecar files in the project. MCP probing
requires a healthy, current store and passing safety/binary checks; otherwise it
reports a blocked failure. The probe starts the MCP process for that project,
drains stderr without disclosing it, disables language servers, limits stdout to
1 MiB, and kills the process group after completion or a 5-second timeout per
launch. Configured launches are checked too. Doctor accepts direct
`agenthead-mcp` commands with one project argument and an optional string `env`
map; custom wrappers or unsupported TOML need manual review. Codex uses setup's
conservative TOML parser. For Codex project config, it reads user trust entries
from `~/.codex/config.toml` (or `$CODEX_HOME/config.toml`) without changing them.
Absent trust or unsupported/unreadable TOML produces a `client.codex.config`
warning with the exact project trust instruction, even if an MCP probe succeeds.
A matching user-level server installed with confirmed `setup codex --global`
does not require project-config trust.
Client approval, GUI-only installations and model entitlements cannot be proved
by local inspection. When environment and
credential files do not establish a Claude Code login, discovery probes
`claude auth status --json` with a 2-second timeout to check OS keychain logins;
failure or timeout leaves login unknown. Routing uses the conductor's
availability rules and configured models; no model request or login is attempted.

`--fix` initializes a missing store or upgrades a supported old schema, writes
missing config for installed clients through setup, and indexes the graph. It
preserves setup's first backups and never forces over custom/invalid config,
installs software, logs in, or initializes Git. Repairs require passing workspace
and secret checks. It reruns all checks and exits according to the final result;
failed repair attempts remain in `fixes`. Repeating safe fixes is idempotent.

For PATH/version failures, the suggested global install uses the running CLI's
version and expects the matching six release tarballs at
`/absolute/path/to/artifacts`; substitute their download directory, following
[Install](install.md). Include npm's global binary directory in both terminal
and client PATH. Ask the user before installing software or logging in, piping
remote scripts, or initializing Git. Agents run individual fixes only for failed
checks and report warnings to the user.
For unreadable stores, `agenthead stats --json` obtains the underlying error;
preserve the store and seek recovery help. Editor commands for malformed config
require correcting the reported file, then rerunning setup/doctor.

## JSON schema (version 1)

`--json` emits one JSON object on stdout. Diagnostic failures are checks, not
exceptions on stderr. Invalid command syntax follows the usual CLI error format.
The stable fields are:

| Field           | Type                                              | Meaning                                                    |
| --------------- | ------------------------------------------------- | ---------------------------------------------------------- |
| `schemaVersion` | `1`                                               | Report format version.                                     |
| `projectRoot`   | string or null                                    | Canonical resolved project, or null on resolution failure. |
| `checks`        | check[]                                           | Ordered final results.                                     |
| `summary`       | `{ok:number,warn:number,fail:number,skip:number}` | Final counts; skipped checks are informational.            |
| `exitCode`      | `0`, `1`, `2`                                     | Final CLI exit code.                                       |
| `before`        | snapshot or null                                  | Original result with `--fix`; otherwise null.              |
| `fixes`         | fix[]                                             | Ordered attempted safe repairs; otherwise empty.           |

A **check** always has `id:string`, `status:"ok"|"warn"|"fail"|"skip"`,
`message:string`, `fix:string`, `fixable:boolean`, `details:object`.
`fixable` identifies an automatic repair candidate; safety prerequisites may
prevent applying it. Details are supplemental and may gain fields; never parse
human messages. The `skip` status and summary count are additive in schema v1;
they never affect `exitCode`. A **snapshot** has `projectRoot`, `checks`,
`summary`, `exitCode`.
A **fix** has `id:string`, `status:"applied"|"failed"`, `message:string`.
`applied` means the repair command completed; check the final results for success.

Stable check IDs, in order:

```text
node, binaries, project, store, git, workspace, secrets,
client.claude.installed, client.claude.login, client.claude.config,
client.codex.installed, client.codex.login, client.codex.config,
client.cursor.installed, client.cursor.login, client.cursor.config,
mcp, graph, routing.plan, routing.implement, routing.verify, routing.independent
```

See [agent instructions](https://github.com/singhharsh1708/agenthead/blob/main/AGENT_SETUP.md)
for handing setup to a coding agent, and [CLI reference](cli.md) for other commands.

> **Unreleased.** On main, not in v0.3.0, the latest release. The local-model and `devin-cli` checks below.

When `.agenthead/routing.json` names a local model (a target with `provider`),
doctor also checks `local.server` (the server answers; a down server warns that
those choices will fall back), `local.models` (each model is installed; a missing
one warns with the exact `ollama pull` command) and `local.memory` (model plus
context estimate fits in RAM minus the safety margin; a model that cannot fit
fails). When routing names `devin-cli`, `devin-cli.installed` reports the
`devin --version` and `devin-cli.login` reports `devin auth status`, with
`devin auth login` as the fix. Neither group is probed, or shown, when routing
does not use them. See [local models](local-models.md).

The optional `security.tools` check lists installed Semgrep, Gitleaks, OSV-Scanner
and Syft paths. It skips when none are found, never fails and runs no scanners.

`agenthead setup auto --remove` removes integrations without running doctor against
the removed configs; clean removal exits 0. It reports retained local evidence,
offers to delete it in a TTY, and accepts `--purge` to delete `.agenthead/`
explicitly in scripts. `--dry-run` never deletes evidence. Setup keeps the
`.gitignore` entry to protect retained or future stores.
