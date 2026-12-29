---
title: FAQ
description: Answers about API keys, empty packs, MCP startup, recovery, what verified means, rejected memory notes, the 11% figure and language servers.
nav_order: 23
---

# FAQ

## Do I need an API key or a subscription?

No. AgentHead makes no model calls and needs no key. Your agent (Claude Code on
any plan or API account, Codex, Cursor or any MCP client) uses its own account. Only the
optional real-model benchmark needs `ANTHROPIC_API_KEY`.

## Does AgentHead replace an agent or a model?

No. It provides local context, recovery and shared records through a library, CLI
or MCP server. The client controls model requests and use of returned evidence.

## Why is a pack empty?

First check that evidence was ingested into this project's store. An automatic
pack can also be a deliberate noop: the matched files are small, or the task
already names the files it would pin. Read them directly or set an explicit
budget. CLI packing skips stale evidence. See
[packing](packing.md).

## Why do my clients see different evidence?

Check the project root. CLI commands use their current directory; MCP uses its
argument or `AGENTHEAD_PROJECT`. Two different roots have separate `.agenthead/` stores.
Claude Code should be started at the root where setup ran. Absolute paths avoid
working-directory surprises in other clients.

## Why can the client not start the MCP server?

Check that `agenthead-mcp` is built and on the client's `PATH`, and the project
directory exists. Use the absolute binary path if necessary. The server uses
stdio, requires a project root and has no HTTP endpoint. A fresh server creates
the store automatically. See [install](install.md).

## Is recovery lossless?

It preserves the archived, secret-filtered bytes, not credentials removed by the
filter. Handles cover byte ranges and survive reopening the same project. MCP
returns only text; use CLI recovery for binary data. See
[recovery](recovery.md).

## Does verified mean every required test ran?

It means the recorded changes/checks satisfy the ledger rules. AgentHead cannot know
about an unrecorded command, an omitted required check or a dishonest report.
`ledger status` needs `--require` to fail a script when unverified, or
`--require-executed` to count only checks the conductor ran itself. See
[ledger](ledger.md).

## Why was a memory note rejected?

It may contain a detected credential or resemble model reasoning, including a
quoted reasoning tag or a line starting `Thinking:`. Record the decision outcome
and rationale in ordinary prose. See [memory](memory.md)
for field limits and known false positives.

## Does AgentHead save 11% on every task?

No. That is one warm-repeat aggregate from one model on ten small tasks. Most of
the measured saving comes from caching across repeats; first cold attempts were
only 1.3% cheaper with a confidence interval crossing zero. The pilot was more
expensive, and on 20 SWE-bench Verified issues packs raised cost per resolved task
by 60%. See [benchmarks](benchmarks.md) and
[where AgentHead loses](where-agenthead-loses.md).

## How does AgentHead compare with Caveman, Understand Anything or Conductor?

They overlap in places and do different jobs. The
[comparison](comparison.md) states what each one's own documentation says, with
links, including where they do better. Real reviewer blocks from the benchmark
runs are on [verifier catches](verifier-catches.md).

## Can I enable language servers on an untrusted repository?

Keep them off there. They run with your permissions and may execute code from the
project. Default graph navigation uses syntax alone. See
[graph](graph.md) and
[security](security.md).

## Can my company get a custom setup?

Yes. See [contact and custom setups](contact.md) for team deployments, custom
routing, benchmarks on your repositories and support.
