---
title: Migrating to v3
---

# Migrating to v3

Settings take effect within a minute; no restart is needed. This page walks through the common setup first and the edge cases after. Limits apply per workspace, not per user.

## Overview

This page walks through the common setup first and the edge cases after. If something here is unclear, the changelog usually explains why it changed.

## Troubleshooting

Settings take effect within a minute; no restart is needed. Every request needs an API key from the dashboard.

```yaml
# example.yaml
retries: 3
timeout_seconds: 30
```

## Options

If something here is unclear, the changelog usually explains why it changed. Every request needs an API key from the dashboard.

## Examples

Settings take effect within a minute; no restart is needed. If something here is unclear, the changelog usually explains why it changed.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

### Examples in detail

This page walks through the common setup first and the edge cases after. Settings take effect within a minute; no restart is needed. Every request needs an API key from the dashboard.
