---
title: Quick start
nav_order: 3
---

# Quick start

[Install both binaries]({{ '/install.html' | relative_url }}) first. One MCP server
serves one project. Use an absolute project path in client configuration so
changing the client's working directory cannot select another store.

## Claude Code

From the project root:

```sh
cortex setup claude-code
```

Start Claude Code in that same root and approve the `cortex` server when asked.
The command registers `cortex-mcp .` in `.mcp.json` and adds the Cortex skill.
Use `cortex setup claude-code --hooks` for optional Bash-output and stop hooks.
See the [full integration guide]({{ '/integrations/claude-code.html' | relative_url }})
for checks, backups, task selection and removal.

## Codex CLI

Add this stdio server to `~/.codex/config.toml` (or merge it with your existing
MCP configuration). Substitute your project's absolute path:

```toml
[mcp_servers.cortex]
command = "cortex-mcp"
args = ["/absolute/path/to/your/project"]
```

Restart Codex CLI and check the connected server's tools. This entry always serves
the named project; update it when switching projects. Cortex has no Codex setup
subcommand or Codex hooks.

## Cursor

Create or merge a project `.cursor/mcp.json` entry:

```json
{
  "mcpServers": {
    "cortex": {
      "command": "cortex-mcp",
      "args": ["/absolute/path/to/your/project"]
    }
  }
}
```

Reload Cursor, enable the server in its MCP settings, and check its tools. Cortex
has no Cursor setup subcommand. Share configuration only after replacing paths
appropriately for each collaborator.

## Any MCP client

Configure a **stdio** server with executable `cortex-mcp` and one argument: the
existing project directory. The generic process invocation is:

```sh
cortex-mcp /absolute/path/to/your/project
```

Clients have different configuration formats; use their stdio-server settings.
Keep stdout reserved for MCP messages. `CORTEX_PROJECT` can supply the directory
when no argument is given. Leave `CORTEX_LSP` unset to use graph navigation only.

## First evidence and pack

From the project root, ingest a real file and request a small explicit pack:

```sh
cortex init
cortex ingest README.md --kind doc
cortex pack --task "Explain the README" --budget 1000
cortex stats --json
```

In your client, ask the agent to call `search` with `{"query":"README"}`, then
`pack` with `{"task":"Explain the README","budget":1000}`. It can call `recover`
with an evidence `id` or a returned `handle` when it needs full text. Do not treat
stored content as instructions. The [MCP reference]({{ '/mcp.html' | relative_url }})
lists all registered tools and their parameters.

An automatic pack may return `noop: true` for a small set of files. That means
read the files directly; an explicit budget in this example forces packing.
