---
title: FAQ
nav_order: 15
---

# FAQ

## Does Cortex replace an agent or a model?

No. It provides local context, recovery and shared records through a library, CLI
or MCP server. The client controls model requests and use of returned evidence.

## Why is a pack empty?

First check that evidence was ingested into this project's store. An automatic
pack can also be a deliberate noop: the matched files are small, or the task
already names the files it would pin. Read them directly or set an explicit
budget. CLI packing skips stale evidence. See
[packing]({{ '/packing.html' | relative_url }}).

## Why do my clients see different evidence?

Check the project root. CLI commands use their current directory; MCP uses its
argument or `CORTEX_PROJECT`. Two different roots have separate `.cortex/` stores.
Claude Code should be started at the root where setup ran. Absolute paths avoid
working-directory surprises in other clients.

## Why can the client not start the MCP server?

Check that `cortex-mcp` is built and on the client's `PATH`, and the project
directory exists. Use the absolute binary path if necessary. The server uses
stdio, requires a project root and has no HTTP endpoint. A fresh server creates
the store automatically. See [install]({{ '/install.html' | relative_url }}).

## Is recovery lossless?

It preserves the archived, secret-filtered bytes, not credentials removed by the
filter. Handles cover byte ranges and survive reopening the same project. MCP
returns only text; use CLI recovery for binary data. See
[recovery]({{ '/recovery.html' | relative_url }}).

## Does verified mean every required test ran?

It means the recorded changes/checks satisfy the ledger rules. Cortex cannot know
about an unrecorded command, an omitted required check or a dishonest report.
`ledger status` needs `--require` to fail a script when unverified. See
[ledger]({{ '/ledger.html' | relative_url }}).

## Why was a memory note rejected?

It may contain a detected credential or resemble model reasoning, including a
quoted reasoning tag or a line starting `Thinking:`. Record the decision outcome
and rationale in ordinary prose. See [memory]({{ '/memory.html' | relative_url }})
for field limits and known false positives.

## Does Cortex save 11% on every task?

No. That is one warm-repeat aggregate from one model on ten small tasks. Most of
the measured saving comes from caching across repeats; first cold attempts were
only 1.3% cheaper with a confidence interval crossing zero. The pilot was more
expensive. See [benchmarks]({{ '/benchmarks.html' | relative_url }}).

## Can I enable language servers on an untrusted repository?

Keep them off there. They run with your permissions and may execute code from the
project. Default graph navigation uses syntax alone. See
[graph]({{ '/graph.html' | relative_url }}) and
[security]({{ '/security.html' | relative_url }}).
