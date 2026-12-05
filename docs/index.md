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
server. It is in early development. The npm workspace packages are private;
[install from a checkout]({{ '/install.html' | relative_url }}).

## Start here

- [Install]({{ '/install.html' | relative_url }}) with Node 22.
- [Quick start]({{ '/quick-start.html' | relative_url }}) for Claude Code, Codex CLI,
  Cursor, or another MCP client.
- [Claude Code integration]({{ '/integrations/claude-code.html' | relative_url }})
  for the optional skill and hooks.
- [CLI reference]({{ '/cli.html' | relative_url }}) and
  [MCP tool reference]({{ '/mcp.html' | relative_url }}).

## How it works

Evidence stays in the project's `.cortex/` directory: SQLite at
`.cortex/cortex.db`, filtered originals under `.cortex/blobs/`, and an optional
code index at `.cortex/graph.db`. There is no shared cross-project index.

- [Packing]({{ '/packing.html' | relative_url }}) selects and compresses evidence.
- [Recovery]({{ '/recovery.html' | relative_url }}) retrieves filtered originals.
- [The ledger]({{ '/ledger.html' | relative_url }}) makes verification inspectable.
- [Memory]({{ '/memory.html' | relative_url }}) stores decisions, tasks and links.
- [The graph]({{ '/graph.html' | relative_url }}) helps ranking and code navigation.

The evidence layer sends no model requests. Your agent decides which returned
content goes to its model. Read [security]({{ '/security.html' | relative_url }})
and the [threat model]({{ '/threat-model.html' | relative_url }}) before enabling
hooks or language servers. The separate benchmark harness can call a real API.

See [benchmarks]({{ '/benchmarks.html' | relative_url }}) for measured results and
their limits, [FAQ]({{ '/faq.html' | relative_url }}) for common questions, and
[contributing]({{ '/contributing.html' | relative_url }}) to help.
