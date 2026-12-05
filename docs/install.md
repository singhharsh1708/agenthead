---
title: Install
nav_order: 2
---

# Install

Use Node 22 (the repository's `.nvmrc`) or newer and npm. The installable packages
keep the `@atelyohq` scope: `cortex-core`, `cortex-graph`, `cortex-conductor`,
`cortex-cli` and `cortex-mcp`. They currently share version `0.0.0`; internal
dependencies use that exact version. The benchmark stays private and source-only.

Cortex's evidence commands and MCP server need no API key or subscription and
make no model calls. Your agent
(Claude Code (any plan or API account), Codex, Cursor or any MCP client) uses its own
account, including when invoked by the optional conductor commands. Only the
optional real-model benchmark needs `ANTHROPIC_API_KEY`.

## Install local tarballs

These instructions build local artifacts; they do not publish anything or assume
the packages are available on the npm registry. From a source checkout with its
development dependencies installed:

```sh
git clone https://github.com/singhharsh1708/cortex.git
cd cortex
npm ci
mkdir -p artifacts
npm pack --workspace packages/core --workspace packages/graph --workspace packages/conductor --workspace packages/cli --workspace packages/mcp --pack-destination artifacts
```

Each package's `prepack` hook builds its JavaScript and TypeScript declarations
and includes the Apache-2.0 `LICENSE` and its `THIRD_PARTY_NOTICES.md`. SQLite type
declarations are installed as dependencies so consumers can typecheck the public
API without adding them separately. The graph's
`@atelyohq/cortex-graph/lsp` export is included. No build hook runs when a consumer
installs the tarballs.

Copy all five `.tgz` files to another directory or machine. A project can install
them without a Cortex checkout or `npm link`:

```sh
cd /absolute/path/to/your/project
npm install /absolute/path/to/artifacts/atelyohq-cortex-*.tgz
./node_modules/.bin/cortex --help
```

Supplying all five tarballs lets npm resolve the exact internal versions locally.
Third-party dependencies are installed normally by npm. SQLite uses a native
binding: if a compatible prebuilt binary is unavailable, its installation needs
a C++ build toolchain and Node headers. An offline install additionally needs
the third-party packages and a compatible SQLite binding available locally.

The project-local executables are `node_modules/.bin/cortex` and
`node_modules/.bin/cortex-mcp`. Use their absolute paths in MCP client settings,
or add that directory to the client's `PATH`. A global install is also possible
with `npm install --global /absolute/path/to/artifacts/atelyohq-cortex-*.tgz`;
make sure the client's `PATH` includes npm's global binary directory.

`cortex-mcp` requires an existing project directory as its single argument, or
`CORTEX_PROJECT` in its environment. It speaks MCP over stdio; it is not an
interactive terminal command and has no `--help` mode.

In the project you want Cortex to serve:

```sh
cd /absolute/path/to/your/project
./node_modules/.bin/cortex init
./node_modules/.bin/cortex stats
```

The CLI's evidence commands need `cortex init` first. The MCP server creates the
store when it starts. Keep `.cortex/` out of version control. For upgrades, install
the matching set of new tarballs and restart your MCP client.

## Verify packaging offline

From the development checkout after `npm ci`:

```sh
npm run test:pack
```

This packs the five installable workspaces, checks their exports, types, executable
bins, licenses and notices, then installs into a clean temporary project with
`npm install --offline` and an empty cache. It reconstructs local third-party
tarballs from the locked installed runtime dependencies, preserving the already
built SQLite binding for the current Node version and platform. Dependency install
scripts are disabled to avoid prebuild or header downloads. The test does not
change the Cortex tarballs or copy dependencies into the consumer after install.

After installation it removes the tarballs, checks TypeScript declarations with
`skipLibCheck` disabled, imports the public exports, and runs `init`, `ingest`,
`pack`, byte-for-byte `recover`, graph navigation and an MCP initialize handshake
through the installed executables. It passes no API keys or agent settings, never
invokes an agent or model, and removes its temporary files. CI runs this check
after the usual five gates.

Continue with the [quick start](quick-start.md).
