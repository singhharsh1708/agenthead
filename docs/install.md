---
title: Install
nav_order: 2
---

# Install

Use Node 22 (the repository's `.nvmrc`) and npm. Cortex is currently distributed
as a source checkout; the workspace packages are marked private.

Cortex needs no API key or subscription and makes no model calls. Your agent
(Claude Code on any plan or API account, Codex, Cursor or any MCP client) uses its
own account. Only the optional real-model benchmark needs `ANTHROPIC_API_KEY`.

```sh
git clone https://github.com/singhharsh1708/cortex.git
cd cortex
npm ci
npm run build
npm link --workspace packages/cli --workspace packages/mcp
```

The link step puts `cortex` and `cortex-mcp` on your `PATH`. Your MCP client must
inherit that `PATH`; restart an already running editor if necessary. If the client
does not inherit it, configure the absolute path to the built
`packages/mcp/dist/bin.js`, launched with `node`.

Check the CLI:

```sh
cortex --help
```

`cortex-mcp` requires an existing project directory as its single argument, or
`CORTEX_PROJECT` in its environment. It speaks MCP over stdio; it is not an
interactive terminal command and has no `--help` mode.

In the project you want Cortex to serve:

```sh
cd /absolute/path/to/your/project
cortex init
cortex stats
```

The CLI's evidence commands need `cortex init` first. The MCP server creates the
store when it starts. Keep `.cortex/` out of version control. For upgrades, update
the source checkout, run `npm ci` and `npm run build`, then restart your MCP client.

Continue with the [quick start](quick-start.md).
