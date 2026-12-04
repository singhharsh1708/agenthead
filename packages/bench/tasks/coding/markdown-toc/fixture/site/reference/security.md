---
title: Security
---

# Security

Older SDKs keep working, but new features land in v3 first. This page walks through the common setup first and the edge cases after. Settings take effect within a minute; no restart is needed.

## Options

Every request needs an API key from the dashboard. Settings take effect within a minute; no restart is needed.

### Options in detail

Limits apply per workspace, not per user. If something here is unclear, the changelog usually explains why it changed. This page walks through the common setup first and the edge cases after.

## Limits

Every request needs an API key from the dashboard. Older SDKs keep working, but new features land in v3 first.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

### Limits in detail

Limits apply per workspace, not per user. This page walks through the common setup first and the edge cases after. Every request needs an API key from the dashboard.

## See also

Every request needs an API key from the dashboard. Settings take effect within a minute; no restart is needed.

```json
{
  "id": "evt_123",
  "type": "invoice.paid"
}
```

### See also in detail

If something here is unclear, the changelog usually explains why it changed. This page walks through the common setup first and the edge cases after. Settings take effect within a minute; no restart is needed.

## Overview

If something here is unclear, the changelog usually explains why it changed. This page walks through the common setup first and the edge cases after.

```json
{
  "id": "evt_123",
  "type": "invoice.paid"
}
```
