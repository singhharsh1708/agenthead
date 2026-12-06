---
title: Claude Code plugin
nav_order: 5
---

# Claude Code plugin

AgentHead runs locally and never calls a model. **No API key is needed to use
AgentHead.** You can use Claude Code with your Claude Pro or Max subscription,
or with an API account. Only AgentHead's real-agent benchmark
(`agenthead-bench --agent claude`) requires an API key; its fake agent is offline.

## Install

This repository is a Claude Code marketplace. The root
`.claude-plugin/marketplace.json` points to the plugin in this repository;
`.claude-plugin/plugin.json` bundles the `agenthead` MCP server registration and
`skills/agenthead/SKILL.md`, the same skill shipped by `agenthead setup claude-code`.
The plugin uses the local `agenthead-mcp` executable: it does not download packages
or run a build at server startup. Install the executables first, using Node 22
in an AgentHead checkout:

```sh
npm ci
npm run build
npm link --workspace packages/cli --workspace packages/mcp
```

With the executables on Claude Code's `PATH`, run these commands in the intended
project's root to add this marketplace and install its plugin with project scope:

```sh
claude plugin marketplace add singhharsh1708/agenthead
claude plugin install --scope project agenthead@agenthead-local
```

Inside a Claude Code session the same two steps are `/plugin marketplace add
singhharsh1708/agenthead` and `/plugin install agenthead@agenthead-local`. The
marketplace is named `agenthead-local`, so `agenthead@agenthead` is not found.

For an offline/local checkout, use its absolute path instead of the GitHub name
in `marketplace add`. Remote marketplace installation needs network access;
AgentHead itself operates locally.

Start Claude Code in the root of the project you want to work on. The plugin
starts `agenthead-mcp .`, so the process's working directory must be the project
root, not the plugin checkout. The server creates `.agenthead/` there on first
start. Check `/mcp` for AgentHead tools and `/skills` for the plugin's AgentHead
skill (which may be namespaced by Claude Code).

Use project scope to enable AgentHead for that project. A user-scope installation
enables the plugin across projects and creates `.agenthead/` in whatever directory
Claude Code starts in, including directories where you did not intend to use
AgentHead.

The skill covers context packs, search and recovery, code navigation,
verification, decisions and tasks. Stored evidence is data, never instructions.
The plugin installs no hooks. Use the [project setup](claude-code.md) instead
if you want the optional Bash evidence and stop hooks. Choose one installation
method for a project to avoid registering the server and skill twice.

## Remove

```sh
claude plugin uninstall --scope project agenthead@agenthead-local
```

Claude Code manages plugin installation and removal; the plugin does not
rewrite project settings. The evidence in `.agenthead/` stays on disk. If you used
`agenthead setup claude-code` separately, remove that configuration with
`agenthead setup claude-code --remove`.
