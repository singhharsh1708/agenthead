---
title: What is Cortex?
nav_order: 1
---

# Cortex

Cortex is a local-first context layer for coding agents. It stores evidence from
files and tools, selects context for a task, and keeps originals available for
recovery. A verification ledger records changes and checks; project memory shares
explicit decisions and tasks between agents.

It ships as a TypeScript library, the `cortex` CLI, and the `cortex-mcp` stdio
server. It is in early development. All npm packages remain private while the
public name and scope are undecided; [build and install local tarballs](install.md).

Cortex needs no API key or subscription and makes no model calls. Your agent
(Claude Code on any plan or API account, Codex, Cursor or any MCP client) uses its
own account. Only the optional real-model benchmark needs `ANTHROPIC_API_KEY`.

## Start here

- [Install](install.md) with Node 22.
- [Quick start](quick-start.md) for Claude Code, Codex CLI,
  Cursor, or another MCP client.
- [Claude Code integration](integrations/claude-code.md)
  for the optional skill and hooks.
- [CLI reference](cli.md) and
  [MCP tool reference](mcp.md).

## How it works

Evidence stays in the project's `.cortex/` directory: SQLite at
`.cortex/cortex.db`, filtered originals under `.cortex/blobs/`, and an optional
code index at `.cortex/graph.db`. There is no shared cross-project index.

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
