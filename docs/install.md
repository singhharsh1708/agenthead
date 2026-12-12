---
title: Install
nav_order: 2
---

# Install

Hand [AGENT_SETUP.md](https://github.com/singhharsh1708/agenthead/blob/main/AGENT_SETUP.md)
to a coding agent for an imperative install checklist. After installation, run
`agenthead setup auto --dry-run`, then `agenthead setup auto` and
`agenthead doctor --json`; see [Doctor](doctor.md) for diagnostics and safe fixes.

Use Node 22 (the repository's `.nvmrc`), 24 or 26, with npm. The supported
engine range is `^22.0.0 || ^24.0.0 || ^26.0.0`, matching the CI matrix.

## Install from npm (recommended)

```sh
npm install --global @agenthead/cli @agenthead/mcp
agenthead --version
agenthead-mcp --version
```

This installs the `agenthead` and `agenthead-mcp` executables. The CLI pulls in
`@agenthead/core`, `@agenthead/graph`, `@agenthead/conductor` and
`@agenthead/security` automatically. All six packages share version `0.3.0`;
internal dependencies use that exact version. The benchmark stays source-only.
To select this release explicitly, install `@agenthead/cli@0.3.0` and
`@agenthead/mcp@0.3.0`. The docs site follows `main`: a build from source reports
`0.3.0+dev` (the last release plus `+dev`), so `agenthead --version` tells a
release from `main`. Anything marked **Unreleased** in these docs needs a build
from source until the next release.

Include npm's global binary directory in the `PATH` of your terminal and MCP
client: `agenthead setup` writes the bare `agenthead-mcp` command into MCP configs.
No AgentHead checkout or `npm link` is needed on the consuming machine.

For a project-local installation, run `npm install @agenthead/cli @agenthead/mcp`
in your project and use `./node_modules/.bin/agenthead`. Add the absolute path to
the project's `node_modules/.bin` directory to your MCP client's `PATH`, or set
an absolute executable path in its MCP config.

Release tarballs and source builds are alternatives, described below.

AgentHead's evidence commands and MCP server need no API key or subscription and
make no model calls. Your agent
(Claude Code on any plan or API account, Codex, Cursor or any MCP client) uses its own
account, including when invoked by the optional conductor commands. Only the
optional real-model benchmark needs `ANTHROPIC_API_KEY`.

## Install with Homebrew

```sh
brew install singhharsh1708/agenthead/agenthead
```

This installs the npm packages and provides `agenthead` and `agenthead-mcp`.
It needs Node, which Homebrew pulls in automatically.

## Platform coverage

CI runs build, tests and packed installs on Linux, macOS and Windows with Node
22, 24 and 26, including native SQLite, graph WASM and MCP stdio, and every
combination is required. The native SQLite dependency (better-sqlite3) ships a
prebuilt binary for each supported platform, so installing from npm needs no
C++ toolchain on any Node version.

LSP is optional and off by default. CI uses fake servers; it does not certify
installed TypeScript or Python language servers on any platform. On Windows,
configure a native executable, or `node` with the server's JavaScript entry
as an argument; automatic npm `.cmd` LSP launchers are not supported yet.

The offline fake benchmark smoke runs on Linux. The benchmark sandbox and
routed Python launchers use POSIX process and shell behavior; Windows sandbox
support is still unverified. See the [benchmark method](benchmarks.md) for its
isolation limits.

## Download the release

Download the six `agenthead-*-0.3.0.tgz` files and `SHA256SUMS` from the
[v0.3.0 release](https://github.com/singhharsh1708/agenthead/releases/tag/v0.3.0)
into one directory, then check them:

```sh
shasum -a 256 -c SHA256SUMS
```

Continue with [Install tarballs globally](#install-tarballs-globally) or
[Install tarballs in a project](#install-tarballs-in-a-project), using that directory in place of
`artifacts`. To build the tarballs yourself instead, see the next section.

## Build from source

These instructions build local artifacts; they do not publish anything or assume
the packages are available on the npm registry. From a source checkout with its
development dependencies installed:

```sh
git clone https://github.com/singhharsh1708/agenthead.git
cd agenthead
npm ci
mkdir -p artifacts
npm pack --workspace packages/core --workspace packages/graph --workspace packages/conductor --workspace packages/security --workspace packages/cli --workspace packages/mcp --pack-destination artifacts
```

Each package's `prepack` hook forces a build of its JavaScript and TypeScript declarations,
even when build metadata exists but `dist` is missing,
and includes the Apache-2.0 `LICENSE` and its `THIRD_PARTY_NOTICES.md`. SQLite and Node type
declarations are installed as dependencies so consumers can typecheck the public
API without adding them separately. The graph's
`@agenthead/graph/lsp` export is included. No build hook runs when a consumer
installs the tarballs.

## Install tarballs globally

Copy all six `.tgz` files to the machine where your agent or MCP client runs,
then install them together:

```sh
npm install --global /absolute/path/to/artifacts/agenthead-{core,graph,conductor,security,cli,mcp}-0.3.0.tgz
agenthead --help
```

The `{core,graph,conductor,security,cli,mcp}` list is brace expansion, which bash, zsh and
fish perform. PowerShell and cmd pass it through literally, so there name the six files:

```text
npm install --global C:\path\to\artifacts\agenthead-core-0.3.0.tgz C:\path\to\artifacts\agenthead-graph-0.3.0.tgz C:\path\to\artifacts\agenthead-conductor-0.3.0.tgz C:\path\to\artifacts\agenthead-security-0.3.0.tgz C:\path\to\artifacts\agenthead-cli-0.3.0.tgz C:\path\to\artifacts\agenthead-mcp-0.3.0.tgz
```

This puts `agenthead` and `agenthead-mcp` in npm's global binary directory. Include that
directory in the `PATH` of your terminal and MCP client: `agenthead setup` writes the
bare `agenthead-mcp` command into MCP configs, so the client needs to find it on
`PATH`. No AgentHead checkout or `npm link` is needed on the consuming machine.

Supplying all six tarballs lets npm resolve the exact internal versions locally.
Third-party dependencies are installed normally by npm. SQLite uses a native
binding: if a compatible prebuilt binary is unavailable, its installation needs
a C++ build toolchain and Node headers. An offline install additionally needs
the third-party packages and a compatible SQLite binding available locally.

## Install tarballs in a project

For a project-local installation instead:

```sh
cd /absolute/path/to/your/project
npm install /absolute/path/to/artifacts/agenthead-{core,graph,conductor,security,cli,mcp}-0.3.0.tgz
./node_modules/.bin/agenthead --help
```

The executables are `node_modules/.bin/agenthead` and `node_modules/.bin/agenthead-mcp`.
Even when invoked as `./node_modules/.bin/agenthead setup`, setup writes the bare
`agenthead-mcp` command. Add the absolute path to the project's `node_modules/.bin`
directory to the MCP client's `PATH`, or manually set the executable's absolute
path in the generated MCP config. npm scripts include the local binary directory
on `PATH`; MCP clients started elsewhere generally need it configured explicitly.

## Initialize a project

`agenthead-mcp` requires an existing project directory as its single argument, or
`AGENTHEAD_PROJECT` in its environment. It speaks MCP over stdio; it is not an
interactive terminal command and has no `--help` mode. `agenthead-mcp --version`
prints its package version without starting the server.

In the project you want AgentHead to serve:

```sh
cd /absolute/path/to/your/project
agenthead init
agenthead stats
```

For a project-local installation, use `./node_modules/.bin/agenthead` in these commands.

The CLI's evidence commands need `agenthead init` first. The MCP server creates the
store when it starts. Keep `.agenthead/` out of version control. For upgrades, update both CLI and MCP together (or install
the matching set of new tarballs), then restart your MCP client.

## Verify packaging offline

From the development checkout after `npm ci`:

```sh
npm run test:pack
```

This removes each workspace's `dist` while retaining build metadata, packs the six
installable workspaces, checks their exports, types, executable
bins, licenses and notices, then installs into a clean temporary project with
`npm install --offline` and an empty cache. It reconstructs local third-party
tarballs from the locked installed runtime dependencies, preserving the already
built SQLite binding for the current Node version and platform. Dependency install
scripts are disabled to avoid prebuild or header downloads. The test does not
change the AgentHead tarballs or copy dependencies into the consumer after install.

After installation it removes the tarballs, checks TypeScript declarations with
`skipLibCheck` disabled, imports the public exports, and runs `agents`,
`route "x" --size tiny --risk low`, `init`, `ingest`,
`pack`, byte-for-byte `recover`, graph navigation and an MCP initialize handshake
through the installed executables. It passes no API keys or agent settings, never
invokes an agent or model, and removes its temporary files. CI runs this check
after the usual five gates.

Continue with the [quick start](quick-start.md).

Setup adds `.agenthead/` to the project's `.gitignore` (creating it if needed),
keeps existing rules and writes no duplicate entry. Claude Code setup also merges
`mcp__agenthead__*` into project tool permissions so `claude -p` can use the tools.
Codex setup checks project trust read-only and prints the next step when needed;
`agenthead setup codex --global` offers a user-config alternative only with
confirmation (`--global --yes` supplies explicit consent for scripts).

To uninstall integrations, run `agenthead setup auto --remove`. A terminal prompts
before deleting local evidence; noninteractive runs retain `.agenthead/` and
print a cleanup command. Use `agenthead setup auto --remove --purge` to explicitly
delete the store, or add `--dry-run` to preview removal. Clean removal exits 0
without running doctor against the integrations it removed.
