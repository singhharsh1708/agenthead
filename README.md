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

## The same task, with and without a pack

A real run on [expressjs/cors](https://github.com/expressjs/cors) at `5317ebe`,
with the published `@agenthead/cli` 0.2.0, for the task "When the origin option
is a function and its callback returns false, the request continues with no CORS
headers; add an option to answer 403 instead". No model was called.

|                        | Without a pack             | With an AgentHead pack                    |
| ---------------------- | -------------------------- | ----------------------------------------- |
| Context the agent sees | all 8 files, 13,728 tokens | one excerpt of `lib/index.js`, 986 tokens |
| Left out               | nothing                    | 7 files, each with a recovery handle      |

Recovering `test/test.js`, which the pack left out, is byte-exact:

```text
$ agenthead recover sha256:d07e0796…:0:21892 > recovered.js
$ cmp recovered.js test/test.js && echo byte-exact
byte-exact
```

That is 93% fewer tokens in the context for this one task, counted with
AgentHead's own estimator; the left side is an upper bound (an agent that opens
every file) and it is not a cost result. On 20 SWE-bench Verified issues packs
raised cost per resolved task by 60%. On ten small tasks they changed cost per
success by -4% to -16% in the three cold-cache runs, where every 95% interval
crosses zero, and an early fixed-budget pilot cost 53% more. Full transcript:
[`docs/_data/before_after.yml`](docs/_data/before_after.yml).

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

**Claude Code plugin.** With the executables on your `PATH` (the npm command
below), two commands in Claude Code from your project root:

```text
/plugin marketplace add singhharsh1708/agenthead
/plugin install agenthead@agenthead-local
```

For permanent binaries on PATH, install globally and run the same launcher:

```sh
npm install --global @agenthead/cli @agenthead/mcp
agenthead start
```

The CLI pulls in core, graph, conductor and security automatically. Release 0.3.0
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

### SWE-bench Verified: packs cost more

On 20 real GitHub issues (19 of them run on both sides), two attempts per side (Haiku 5.5 plans, Sonnet 5.5
implements, Opus 5.5 reviews), packs raised cost per resolved task by 60.1% (95%
interval +35.2% to +89.6%) and resolved no more issues: 36 of the 38 paired
attempts with packs, and the same 36 without. The reviewer approved every final
patch, including the six that failed the hidden tests. Costs are lower bounds
from list prices; at every cache price that could apply, packs cost more (+32.1%
to +110.6%). Method, data and limits: [Paper](docs/paper.md) and
[Benchmarks](docs/benchmarks.md#results-on-20-instances).

### Ten small tasks

Claude Sonnet 5.5 on ten small coding tasks, every attempt starting with an empty
cache. Both sides solved every task.

| Run                                     | Cost per success | 95% interval    | Wall time |
| --------------------------------------- | ---------------- | --------------- | --------- |
| Default, 3 repeats                      | -4.0%            | -10.9% to +3.9% | -22%      |
| With stop-on-pass and edit tool, 5 reps | -7.3%            | -15.7% to +2.4% | -33%      |

AgentHead was cheaper and faster in all three cold runs (a third, 3-repeat loop run
gave -15.9%), but every cost interval crosses zero, and the saving did not carry
over to SWE-bench. Codex `gpt-6.1-sol` on the same tasks gave an estimated -5.9%,
its interval also crossing zero. Method, raw reports, earlier runs and limitations:
[Benchmarks](docs/benchmarks.md) and
[bench-results](bench-results/README.md). Where AgentHead loses, with every
number and its report: [Where AgentHead loses](docs/where-agenthead-loses.md).

### Routed team vs a single model

The same ten small tasks, in two separate runs. Codex: the team plans and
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

The team was cheaper per success in both runs, mainly because its models cost
less, slower with Codex and faster with Claude. This comparison has not been run
on SWE-bench. The effect of AgentHead's packs is small and not significant: all four
pack intervals cross zero. Method: 10 small tasks, 1 repeat per run, costs
estimated from a price table (Anthropic's public list prices for Claude). They are
not invoices. The Claude single model's baseline cost includes its two failed
attempts; over the eight tasks both sides passed, the saving is -44.5%. Reports:
[Codex JSON](bench-results/2026-12-06-routed/),
[Claude JSON](bench-results/2026-12-06-routed-claude/),
[Benchmarks](docs/benchmarks.md).

## Limits

- **No model calls.** AgentHead selects, stores and recovers evidence; your agent
  does the modelling. The conductor runs agents you have installed.
- **Graph languages.** The code graph covers TypeScript, JavaScript and Python.
- **Small samples.** Twenty SWE-bench issues, where packs cost more, and ten small
  tasks, where packs had no statistically clear effect in the cold-cache runs. The routed team has not been
  compared with one model on SWE-bench; the Codex team was slower in wall time.
- **Early development.** Version 0.3.0 is the current release; 0.2.0 was the
  first public one. CI is required on Linux, macOS and Windows with Node 22, 24 and 26.

Every number and its report: [Where AgentHead loses](docs/where-agenthead-loses.md).

## Documentation

- [What AgentHead is](docs/index.md) · [Install](docs/install.md) ·
  [Quick start](docs/quick-start.md) · [FAQ](docs/faq.md) ·
  [Comparison with similar tools](docs/comparison.md) ·
  [Where AgentHead loses](docs/where-agenthead-loses.md) ·
  [Verifier catches](docs/verifier-catches.md) ·
  [Paper (PDF)](docs/paper.md)
- For agents: [llms.txt](https://singhharsh1708.github.io/agenthead/llms.txt) ·
  [AGENT_SETUP.md](AGENT_SETUP.md) · [MCP tools](docs/mcp.md)
- Reference: [CLI](docs/cli.md) · [MCP tools](docs/mcp.md) · [Doctor](docs/doctor.md)
- How it works: [Packing](docs/packing.md) · [Recovery](docs/recovery.md) ·
  [Verification ledger](docs/ledger.md) · [Project memory](docs/memory.md) ·
  [Code graph](docs/graph.md) · [Local models](docs/local-models.md)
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
