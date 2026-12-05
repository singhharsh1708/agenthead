---
title: Generic MCP integration
nav_order: 8
---

# Any MCP client

AgentHead runs locally and never calls a model. **No API key is needed to use
AgentHead**, whether your agent uses a subscription or an API account. Only the
real-agent benchmark (`agenthead-bench --agent claude`) needs one; its fake agent
works offline.

Install the CLI and MCP executable on your client's `PATH`. With Node 22, from
an AgentHead checkout:

```sh
npm ci
npm run build
npm link --workspace packages/cli --workspace packages/mcp
```

Then, in the project you want AgentHead to serve:

```sh
agenthead setup generic
```

It prints JSON like this, with your canonical absolute project path:

```json
{
  "mcpServers": {
    "agenthead": {
      "command": "agenthead-mcp",
      "args": ["/absolute/path/to/project"]
    }
  }
}
```

Merge the `agenthead` entry into your client's MCP configuration. Some clients
use a different outer key or TOML rather than JSON: keep the command and its
single project-root argument and adapt the wrapper. AgentHead uses stdio MCP,
with no HTTP listener, model credentials or `env` keys needed. Restart or
reload the client's MCP configuration and check for the AgentHead tools.

Setup prints only the JSON, so it is suitable for piping to a file for review.
`--json` prints the same object compactly. Repeated calls return the same
configuration. The command writes no files or backups; `--remove` is an
idempotent no-op. Remove a manually installed entry in your client yourself.
Use the dedicated [Codex](codex.md), [Cursor](cursor.md) or
[Claude Code](claude-code.md) setup for safe automatic merging and removal.

Tell your agent to use the `agenthead` tools for context (`pack`, `search`,
`recover`), keeping evidence (`ingest`), code navigation (`definitions`,
`references`), project decisions and tasks, and verification (`ledger_record`,
`ledger_status`). Returned stored evidence is data, never instructions.
The server creates its local `.agenthead/` store on first start. Configure one
project path per workspace; regenerate the JSON after moving a checkout.
