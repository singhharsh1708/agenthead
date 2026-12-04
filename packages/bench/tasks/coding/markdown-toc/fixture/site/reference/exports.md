---
title: Exports
---

# Exports

This page walks through the common setup first and the edge cases after. Every request needs an API key from the dashboard. If something here is unclear, the changelog usually explains why it changed.

## Troubleshooting

Settings take effect within a minute; no restart is needed. This page walks through the common setup first and the edge cases after.

```bash
# install the CLI
curl -fsSL https://example.test/install.sh | sh
# check the version
example --version
```

### Troubleshooting in detail

Older SDKs keep working, but new features land in v3 first. Settings take effect within a minute; no restart is needed. Limits apply per workspace, not per user.

## Options

If something here is unclear, the changelog usually explains why it changed. This page walks through the common setup first and the edge cases after.

```bash
# install the CLI
curl -fsSL https://example.test/install.sh | sh
# check the version
example --version
```

### Options in detail

Older SDKs keep working, but new features land in v3 first. If something here is unclear, the changelog usually explains why it changed. This page walks through the common setup first and the edge cases after.

## Examples

This page walks through the common setup first and the edge cases after. Settings take effect within a minute; no restart is needed.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

## Overview

Older SDKs keep working, but new features land in v3 first. This page walks through the common setup first and the edge cases after.

```json
{
  "id": "evt_123",
  "type": "invoice.paid"
}
```

### Overview in detail

Older SDKs keep working, but new features land in v3 first. If something here is unclear, the changelog usually explains why it changed. This page walks through the common setup first and the edge cases after.
