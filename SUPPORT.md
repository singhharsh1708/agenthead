# Support

AgentHead is in early development. Support happens through this repository;
responses depend on maintainer availability.

Start with the [README](README.md), the
[Claude Code integration guide](docs/integrations/claude-code.md), and the
relevant package guide: [core](packages/core/README.md),
[graph](packages/graph/README.md), or [bench](packages/bench/README.md).
Source checkouts use Node 22 and npm workspaces. Follow the README's build steps
before using the CLI or MCP server.

| You need help with                    | Where to go                                                                                                                                                     |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Installation, build or client setup   | [Installation or setup form](https://github.com/singhharsh1708/agenthead/issues/new?template=install.yml)                                                       |
| Incorrect behavior                    | [Bug report form](https://github.com/singhharsh1708/agenthead/issues/new?template=bug.yml)                                                                      |
| Benchmark failures or results         | [Benchmark report form](https://github.com/singhharsh1708/agenthead/issues/new?template=benchmark.yml)                                                          |
| Usage questions or feature ideas      | Search [existing issues](https://github.com/singhharsh1708/agenthead/issues), then open a [blank issue](https://github.com/singhharsh1708/agenthead/issues/new) |
| A suspected vulnerability             | Follow [SECURITY.md](SECURITY.md) to report it privately                                                                                                        |
| Harassment or another conduct concern | Use the private reporting contact in the [code of conduct](CODE_OF_CONDUCT.md)                                                                                  |

For questions, describe your goal, what you tried, and the result. For feature
ideas, explain the use case and current limitation. For reports, include the
AgentHead version or commit, OS and architecture, Node and npm versions, exact
commands, expected and actual behavior, and relevant exit codes and logs.
Include client or language server versions when relevant.

Before sharing examples or logs, remove credentials, private source, personal
data and sensitive paths. Do not upload `.agenthead/` databases or blob archives,
credential files, or a full environment dump. AgentHead's secret filtering is a
best-effort safeguard; review shared material yourself. If the problem may be
a vulnerability, use the private security route instead of a public issue.

Benchmark reports should include both baseline and AgentHead outcomes, task and
model settings, budgets, repeats and cache conditions. The
[offline fake-agent run](packages/bench/README.md#offline-dry-run) needs no API
key; its results are synthetic. A paid model run is not required to ask for help.

See [CONTRIBUTING.md](CONTRIBUTING.md) before preparing a pull request. All
community participation follows the [code of conduct](CODE_OF_CONDUCT.md).
