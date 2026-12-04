---
title: Audit logs
---

# Audit logs

Settings take effect within a minute; no restart is needed. Every request needs an API key from the dashboard. This page walks through the common setup first and the edge cases after.

## Troubleshooting

Every request needs an API key from the dashboard. If something here is unclear, the changelog usually explains why it changed.

```bash
# install the CLI
curl -fsSL https://example.test/install.sh | sh
# check the version
example --version
```

## Overview

Older SDKs keep working, but new features land in v3 first. Every request needs an API key from the dashboard.

### Overview in detail

Limits apply per workspace, not per user. If something here is unclear, the changelog usually explains why it changed. Settings take effect within a minute; no restart is needed.

## Limits

Every request needs an API key from the dashboard. If something here is unclear, the changelog usually explains why it changed.

## Options

Limits apply per workspace, not per user. Settings take effect within a minute; no restart is needed.

```python
# create a client
client = Client(api_key=os.environ["EXAMPLE_KEY"])
## list the first page
items = client.items.list(limit=20)
```

### Options in detail

This page walks through the common setup first and the edge cases after. Older SDKs keep working, but new features land in v3 first. Every request needs an API key from the dashboard.
