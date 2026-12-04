---
title: Rate limits
---

# Rate limits

Every request needs an API key from the dashboard. Settings take effect within a minute; no restart is needed. If something here is unclear, the changelog usually explains why it changed.

## Limits

Every request needs an API key from the dashboard. Settings take effect within a minute; no restart is needed.

```json
{
  "id": "evt_123",
  "type": "invoice.paid"
}
```

### Limits in detail

Limits apply per workspace, not per user. Settings take effect within a minute; no restart is needed. Every request needs an API key from the dashboard.

## Troubleshooting

Settings take effect within a minute; no restart is needed. Older SDKs keep working, but new features land in v3 first.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

### Troubleshooting in detail

Older SDKs keep working, but new features land in v3 first. Every request needs an API key from the dashboard. Limits apply per workspace, not per user.

## See also

Older SDKs keep working, but new features land in v3 first. Every request needs an API key from the dashboard.

## Overview

If something here is unclear, the changelog usually explains why it changed. Settings take effect within a minute; no restart is needed.
