---
title: Recovery
nav_order: 12
---

# Recovery

Compression and omission keep a handle to an archived snapshot. Recovery returns
the original **after secret filtering**, not credentials that the filter removed.
Keep the handle printed by `agenthead ingest` or carried by a pack item.

```text
agenthead recover <handle>
agenthead recover <handle> --json
```

MCP `recover` takes exactly one of `{"handle":"sha256:...:0:123"}` or an evidence
`id`. Substitute a real returned value; the shortened handle here illustrates the
shape. CLI recovery writes raw bytes, including binary data, while JSON uses
base64 for binary content. MCP returns capped pages with UTF-8 `text` only, or base64 `bytes` only for
invalid UTF-8 and binary chunks. Concatenating the encoded text or decoded bytes
reassembles the selected interval exactly.

## Durable originals

A handle has the form `sha256:<64-lowercase-hex-digest>:<start>:<end>`. Offsets
are a half-open byte range, not line or character positions. The filtered blob's
digest identifies its bytes; identical snapshots share storage. Handles persist
across closing and reopening the same project's store.

Recovery verifies blob integrity and the current secret policy before applying
offsets. It preserves archived line endings and bytes outside redactions. If the
current policy changes a snapshot, recovery raises `RecoveryStaleError`; create
a new filtered snapshot/handle instead. Missing originals raise
`RecoveryNotFoundError`; malformed handles and invalid ranges are also errors.

Core recovery calls are logged before attempting the read, including failed
calls. MCP logs only the first page of a logical recovery; continuation reads
validate the snapshot without adding recovery-log rows. CLI `stats` counts calls across clients; core's `recoveryStats()` groups
them by task and compressor when those caller-supplied labels are available.
MCP `stats` reports evidence counts and its run ID; `agenthead stats tools --run <id>`
summarizes the separate local MCP call telemetry. See [MCP pagination](mcp.md#evidence-tools).

The benchmark adapter's `recover` accepts an omitted or compressed **path** and
resolves it through the attempt's handles internally. That is a benchmark-only
tool, distinct from the public MCP tool's `handle`/`id` inputs.
