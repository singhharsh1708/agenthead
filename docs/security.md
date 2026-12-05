---
title: Security
nav_order: 20
---

# Security

AgentHead's evidence store is local to a project. Secret filtering and workspace
boundaries reduce accidental exposure, but stored evidence is still untrusted.
The [threat model](threat-model.md) maps each control to
its implementation, tests and limits; planned controls are labelled there.

- **Secrets:** evidence, metadata and blobs are filtered before writing and again
  on reads. Filtering recognizes credentials in several escaped/encoded forms;
  it is a pattern match and can miss unknown secrets. Memory refuses detected
  credentials. Recovery cannot restore redacted bytes.
- **Paths:** file sources must stay inside the project and pass exclusions for
  credential files and directories. Symlinks are checked, including storage
  paths. These checks assume directory entries are not swapped during I/O; hard
  links can bypass the boundary. Do not index directories writable by untrusted
  users or tools.
- **Injection:** MCP wraps stored content and navigation paths as untrusted data
  with nonce-delimited envelopes. That cannot force a model to ignore malicious
  instructions. CLI output is unmarked; treat it as data yourself.
- **Verification:** the ledger stores caller reports. It cannot detect a caller
  lying about running a check, and task memory status is not verification.
- **Staleness:** nothing watches files continuously. CLI packing rechecks matching
  files; `links_stale` rechecks linked files. MCP searches may return stale
  records, and command/URL sources have no automatic freshness check.

Keep `.agenthead/` out of version control. It contains filtered evidence and project
history, not a guarantee that all sensitive information has been removed. A
stricter policy filters reads and new writes but does not erase historical SQLite
rows, index terms or blobs on disk.

## Optional execution and external services

The evidence layer makes no model API calls and has no telemetry. Your MCP client
may send retrieved content to its model. Optional language servers are separate
programs that can run project code; they are disabled unless `AGENTHEAD_LSP=on`.
Enable them only on trusted projects.

Claude Code's optional hooks ingest Bash output through the secret filter.
File-path exclusions do not protect command output, such as output from
`cat .env`. Hooks do not run the recorded commands themselves.

The separate benchmark harness can call a model API. Its checks execute trusted
task code with your user's access and are **not sandboxed**. Private check copies
hide expected answers; they are not process isolation. Run real-model benchmarks
in an isolated environment without other credentials. See
[benchmark limitations](benchmarks.md).

The optional [defensive security module](security-module.md) adds scoped offline
scanner adapters and approved remediation through the existing conductor. Online
scanner modes and remote rule configs are refused in phase 1. Remediation and
patch application each require a single-use, expiring approval authorised by
`agenthead security approve <id>` in the user's terminal, with stdin and stdout
both on TTYs. A printed request ID alone grants nothing. Network
targets are restricted to loopback; dynamic scanning is unavailable. Its
isolated copies are input isolation, not an OS sandbox.

## Report a vulnerability

Use the repository's
[private vulnerability reporting](https://github.com/singhharsh1708/agenthead/security/advisories/new).
Do not post security problems in public issues or pull requests.
