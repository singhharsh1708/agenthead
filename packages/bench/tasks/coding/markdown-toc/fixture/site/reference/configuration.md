---
title: Configuration
---

# Configuration

This page walks through the common setup first and the edge cases after. If something here is unclear, the changelog usually explains why it changed. Limits apply per workspace, not per user.

## Options

Settings take effect within a minute; no restart is needed. If something here is unclear, the changelog usually explains why it changed.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

## Troubleshooting

Limits apply per workspace, not per user. Older SDKs keep working, but new features land in v3 first.

```bash
# install the CLI
curl -fsSL https://example.test/install.sh | sh
# check the version
example --version
```

## Overview

Settings take effect within a minute; no restart is needed. Every request needs an API key from the dashboard.

## Examples

If something here is unclear, the changelog usually explains why it changed. Limits apply per workspace, not per user.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```
