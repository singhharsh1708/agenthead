---
title: What is AgentHead?
nav_order: 1
layout: home
---

AgentHead is a local-first context layer for coding agents. It stores evidence from
files and tools, selects context for a task, and keeps originals available for
recovery. A verification ledger records changes and checks; project memory shares
explicit decisions and tasks between agents.

It ships as a TypeScript library, the `agenthead` CLI, and the `agenthead-mcp` stdio
server. It is in early development. Version 0.3.0 is the current npm release;
[install](install.md) with npm or Homebrew, or build from source.

These docs describe the `main` branch, which is ahead of that release. A source
build of `main` prints `0.3.0+dev` for `agenthead --version`; a release prints
`0.3.0`. Pages mark what is on `main` only with **Unreleased**; the
[changelog](https://github.com/singhharsh1708/agenthead/blob/main/CHANGELOG.md)
lists it too.

AgentHead needs no API key or subscription and makes no model calls. Your agent
(Claude Code on any plan or API account, Codex, Cursor or any MCP client) uses its
own account. Only the optional real-model benchmark needs `ANTHROPIC_API_KEY`.

### Start here

- [Install](install.md) with Node 22.
- [Quick start](quick-start.md) for Claude Code, Codex CLI,
  Cursor, or another MCP client.
- [Claude Code integration](integrations/claude-code.md)
  for the optional skill and hooks.
- [CLI reference](cli.md) and
  [MCP tool reference](mcp.md).

### How it works

Evidence stays in the project's `.agenthead/` directory: SQLite at
`.agenthead/agenthead.db`, filtered originals under `.agenthead/blobs/`, and an optional
code index at `.agenthead/graph.db`. There is no shared cross-project index.

- [Packing](packing.md) selects and compresses evidence.
- [Recovery](recovery.md) retrieves filtered originals.
- [The ledger](ledger.md) makes verification inspectable.
- [Memory](memory.md) stores decisions, tasks and links.
- [The graph](graph.md) helps ranking and code navigation.
- [Agent routing](routing.md) chooses agents, models and effort with independent
  verification and fallbacks.
- [Conductor agents](conductor.md) discovers and runs installed coding agents.

The evidence layer sends no model requests. Your agent decides which returned
content goes to its model. Read [security](security.md)
and the [threat model](threat-model.md) before enabling
hooks or language servers. The separate benchmark harness can call a real API.

See [benchmarks](benchmarks.md) for measured results and
their limits, [FAQ](faq.md) for common questions, and
[contributing](contributing.md) to help.
