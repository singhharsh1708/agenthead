---
title: Search
---

# Search

Settings take effect within a minute; no restart is needed. Every request needs an API key from the dashboard. This page walks through the common setup first and the edge cases after.

## See also

This page walks through the common setup first and the edge cases after. Every request needs an API key from the dashboard.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

### See also in detail

Limits apply per workspace, not per user. If something here is unclear, the changelog usually explains why it changed. Older SDKs keep working, but new features land in v3 first.

## Examples

Settings take effect within a minute; no restart is needed. If something here is unclear, the changelog usually explains why it changed.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

## Limits

Older SDKs keep working, but new features land in v3 first. Settings take effect within a minute; no restart is needed.

### Limits in detail

If something here is unclear, the changelog usually explains why it changed. Every request needs an API key from the dashboard. Settings take effect within a minute; no restart is needed.

## Troubleshooting

If something here is unclear, the changelog usually explains why it changed. Older SDKs keep working, but new features land in v3 first.
