<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/brand/wordmark-dark.svg">
  <img src="docs/assets/brand/wordmark.svg" alt="AgentHead" height="44">
</picture>

# AgentHead

[![Sponsor](https://img.shields.io/badge/Sponsor-singhharsh1708-3c5937?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/singhharsh1708)

A local context layer for coding agents. AgentHead decides what your agent sees for
each task, keeps everything it leaves out recoverable, and records what was
actually verified. It ships as a CLI and an MCP server.

AgentHead runs on your machine and never calls a model, so **no API key is needed**.
Your agent (Claude Code on any plan, Codex, Cursor or any MCP client) uses its own
account.

**[Documentation](https://singhharsh1708.github.io/agenthead/)** · **[Sponsor](https://github.com/sponsors/singhharsh1708)** · Early development

## What it does

- **Packs context** for a task within a token budget, aiming to include the
  files the task needs and leaving out the rest.
- **Recovers** anything shortened or left out, byte for byte apart from filtered
  secrets, on request.
- **Navigates code** with a tree-sitter graph of definitions, references and
  imports for TypeScript, JavaScript and Python.
- **Records verification:** a task counts as done only when a change is followed
  by a passing check.
- **Shares project memory:** decisions and tasks any agent can read.
- **Filters secrets** and stays inside the project directory.

## Quick start

Requires Node 22, 24 or 26. From your project, run:

```sh
npx -p @agenthead/cli -p @agenthead/mcp agenthead start
```

This installs both packages into npm's cache, detects installed coding agents,
previews every client file, backup and local storage file, then asks
`Apply these changes? (y/N)` before writing. Approval configures the clients,
initializes `.agenthead/`, indexes code and runs [doctor](docs/doctor.md).
Use `--dry-run` to preview only. Non-interactive runs require `--yes`.
The launcher saves the MCP executable's absolute cache path so clients can start
it after npx exits; rerun start if you clear that cache.

`npx @agenthead/cli start` also resolves the CLI bin, but requires
`agenthead-mcp` already on PATH; the two-package command above supplies it.
For permanent binaries on PATH, install globally and run the same launcher:

```sh
npm install --global @agenthead/cli @agenthead/mcp
agenthead start
```

The CLI pulls in core, graph, conductor and security automatically. Release 0.2.0
uses exact internal version pins. Homebrew is another permanent installation:

```sh
brew install singhharsh1708/agenthead/agenthead
agenthead start
```

See [Install](docs/install.md) for project-local, release tarball and source
alternatives, or hand [AGENT_SETUP.md](AGENT_SETUP.md) to your coding agent.
`agenthead doctor --fix` repeats safe repairs.

Undo from the project root (removing `.agenthead` deletes local evidence,
project memory and indexes). Setup removal preserves unrelated settings and
keeps original `.bak` files for manual restoration:

```sh
npx -p @agenthead/cli -p @agenthead/mcp agenthead setup auto --remove
rm -rf .agenthead
# If installed globally with npm:
npm uninstall --global @agenthead/cli @agenthead/mcp
# If installed with Homebrew instead:
brew uninstall agenthead
```

| Agent              | Setup                         | Guide                                             |
| ------------------ | ----------------------------- | ------------------------------------------------- |
| Claude Code        | `agenthead setup claude-code` | [Claude Code](docs/integrations/claude-code.md)   |
| Claude Code plugin | see the guide                 | [Plugin](docs/integrations/claude-code-plugin.md) |
| Codex CLI          | `agenthead setup codex`       | [Codex](docs/integrations/codex.md)               |
| Cursor             | `agenthead setup cursor`      | [Cursor](docs/integrations/cursor.md)             |
| Any MCP client     | `agenthead setup generic`     | [Generic MCP](docs/integrations/generic.md)       |

The Claude Code, Codex and Cursor setups merge with existing configuration, keep
a backup and support `--remove`; generic setup only prints JSON. See the
[quick start](docs/quick-start.md).

## Benchmarks

Claude Sonnet 5.5 on ten small coding tasks, every attempt starting with an empty
cache. Both sides solved every task.

| Run                                     | Cost per success | 95% interval    | Wall time |
| --------------------------------------- | ---------------- | --------------- | --------- |
| Default, 3 repeats                      | -4.0%            | -10.9% to +3.9% | -22%      |
| With stop-on-pass and edit tool, 5 reps | -7.3%            | -15.7% to +2.4% | -33%      |

AgentHead was cheaper and faster in all three cold runs (a third, 3-repeat loop run
gave -15.9%), but every cost interval still crosses zero: the saving is
suggestive, not yet proven. The tasks are small; Claude Sonnet 5.5 and Codex
`gpt-6.1-sol` (est. -5.9%, interval also crossing zero) have been measured. Method, raw reports, earlier runs and limitations:
[Benchmarks](docs/benchmarks.md) and
[bench-results](bench-results/README.md).

## Results

Routed team vs a single model, in two separate runs. Codex: the team plans and
implements with `gpt-6.1-sol` and is reviewed by `gpt-6.2-astra`; the single model
is `gpt-6.2-astra` in every role; all 40 attempts passed. Claude: the team plans
with Haiku 5.5, implements with Sonnet 5.5 and is reviewed by Opus 5.5; the single
model is Opus 5.5 in every role; the team passed 20 of 20 attempts and the single
model 18 of 20 (two baseline-context attempts failed because the conductor
rejected the plan agent for modifying files).

| Comparison                        | Cost per success | 95% interval     | Wall time |
| --------------------------------- | ---------------- | ---------------- | --------- |
| Codex, team vs single, baseline   | -36.4%           | -46.1% to -22.7% | +58.9%    |
| Codex, team vs single, AgentHead  | -39.5%           | -58.0% to -20.4% | +36.0%    |
| Codex, AgentHead packs, team      | -6.8%            | -30.2% to +14.4% | -13.6%    |
| Codex, AgentHead packs, single    | -2.0%            | -10.3% to +10.4% | +0.9%     |
| Claude, team vs single, baseline  | -48.4%           | -59.5% to -37.7% | -13.6%    |
| Claude, team vs single, AgentHead | -44.6%           | -52.7% to -31.7% | -29.0%    |
| Claude, AgentHead packs, team     | -5.3%            | -21.9% to +10.9% | -12.9%    |
| Claude, AgentHead packs, single   | -11.9%           | -33.4% to +10.0% | +6.0%     |

The team was cheaper per success in both runs, slower with Codex and faster with
Claude. The effect of AgentHead's packs is small and not significant: all four
pack intervals cross zero. Method: 10 small tasks, 1 repeat per run, costs
estimated from a price table (Anthropic's public list prices for Claude). They are
not invoices. The Claude single model's baseline cost includes its two failed
attempts; over the eight tasks both sides passed, the saving is -44.5%. Reports:
[Codex JSON](bench-results/2026-12-06-routed/),
[Claude JSON](bench-results/2026-12-06-routed-claude/),
[Benchmarks](docs/benchmarks.md).

## Documentation

- [What AgentHead is](docs/index.md) · [Install](docs/install.md) ·
  [Quick start](docs/quick-start.md) · [FAQ](docs/faq.md)
- Reference: [CLI](docs/cli.md) · [MCP tools](docs/mcp.md) · [Doctor](docs/doctor.md)
- How it works: [Packing](docs/packing.md) · [Recovery](docs/recovery.md) ·
  [Verification ledger](docs/ledger.md) · [Project memory](docs/memory.md) ·
  [Code graph](docs/graph.md)
- Security: [Security](docs/security.md) ·
  [Threat model](docs/threat-model.md)
- Project: [Contributing](docs/contributing.md) ·
  [Attribution audit](docs/attribution-audit.md) ·
  [Publishing the docs](docs/PUBLISHING.md)

## Development

```sh
npm ci
npm run build
npm test
```

Also: `npm run lint`, `npm run typecheck`, `npm run format:check`. The
benchmark harness is documented in [packages/bench](packages/bench/README.md).

## Companies

Want AgentHead fully set up for your company on contract, with custom routing, benchmarks on your repositories and onboarding? Email [singhharsha1708@gmail.com](mailto:singhharsha1708@gmail.com?subject=AgentHead%20setup%20for%20my%20company), or [open a company request](https://github.com/singhharsh1708/agenthead/issues/new?template=company.yml) on GitHub.

## License

Apache-2.0. Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
