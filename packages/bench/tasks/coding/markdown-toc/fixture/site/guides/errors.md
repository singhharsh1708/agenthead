---
title: Errors
---

# Errors

Every request needs an API key from the dashboard. Settings take effect within a minute; no restart is needed. Limits apply per workspace, not per user.

## Overview

Older SDKs keep working, but new features land in v3 first. Every request needs an API key from the dashboard.

```json
{
  "id": "evt_123",
  "type": "invoice.paid"
}
```

## Options

Older SDKs keep working, but new features land in v3 first. Settings take effect within a minute; no restart is needed.

```bash
# install the CLI
curl -fsSL https://example.test/install.sh | sh
# check the version
example --version
```

## See also

This page walks through the common setup first and the edge cases after. If something here is unclear, the changelog usually explains why it changed.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

## Limits

If something here is unclear, the changelog usually explains why it changed. Limits apply per workspace, not per user.

### Limits in detail

Settings take effect within a minute; no restart is needed. Older SDKs keep working, but new features land in v3 first. This page walks through the common setup first and the edge cases after.
