---
title: Billing
---

# Billing

Limits apply per workspace, not per user. This page walks through the common setup first and the edge cases after. Older SDKs keep working, but new features land in v3 first.

## Options

Older SDKs keep working, but new features land in v3 first. If something here is unclear, the changelog usually explains why it changed.

## Examples

This page walks through the common setup first and the edge cases after. If something here is unclear, the changelog usually explains why it changed.

## Troubleshooting

Every request needs an API key from the dashboard. This page walks through the common setup first and the edge cases after.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

## Limits

Every request needs an API key from the dashboard. This page walks through the common setup first and the edge cases after.
