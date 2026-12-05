---
title: Project memory
nav_order: 14
---

# Project memory

Decisions (`D1`, `D2`, …) and tasks (`T1`, `T2`, …) share the evidence database.
Every client serving the same project reads the same records; IDs count per
project. Store explicit outcomes and brief rationale for other agents to use.

```sh
agenthead decision add "Use SQLite for local state" --body "A local database needs no server."
agenthead decision list
agenthead decision show D1
agenthead task add "Document recovery" --notes "Include a binary example."
agenthead task update T1 --status in_progress
agenthead task list --status in_progress
```

These example IDs assume a fresh store; use the IDs returned by your commands.
Decisions are immutable: add a replacement with `--supersedes D1`. Its predecessor
then reports `superseded`. Decision statuses you can set are `proposed`,
`accepted` (default) and `rejected`. Tasks can be `open` (default), `in_progress`,
`blocked`, `done` or `cancelled`. Task updates replace supplied title, notes and
status; new links are added.

## Evidence links

Use repeatable `--link <evidence-id>` on decision/task creation or task update,
with evidence already in this project. MCP uses the `links` array. Inspect links
with `agenthead links citing <evidence-id>` and `agenthead links stale`, or MCP
`links_citing` and `links_stale`.

The stale report rehashes linked files and identifies stale or missing evidence.
Revisit the decision or task before relying on it. File evidence does not become
fresh again if a file is reverted; ingest a new snapshot. A missing link generally
means the database was changed or restored outside AgentHead.

## Field policy

Titles must be one line, 1–200 characters after trimming, with no control
characters. Decision bodies and task notes allow up to 20,000 characters, with
tabs and line breaks. Each record allows up to 50 evidence links. Unknown fields
are refused.

Memory **refuses** credentials and text that looks like model reasoning, rather
than silently redacting it. Errors name the field and detectors without echoing
the value. A rationale such as `Rationale: SQLite needs no server` is welcome;
reasoning transcripts, reasoning tags and API reasoning blocks are not.

The reasoning detector is an accident guard with false positives: a note quoting
a reasoning tag or beginning `Thinking:` can be rejected. Reword the note as an
outcome or rationale. Plain prose and unfamiliar encodings can bypass this
heuristic; it is not an adversarial defence. The credential detector can also
miss secrets it does not recognize. See
[security](security.md).
