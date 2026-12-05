# Changelog

## 0.1.0 (2026-12-05)

First tagged version. The project was called Cortex before this release.

- Local evidence store: SQLite records and a byte-exact archive of what the agent
  reads, with search and staleness checks. A secret filter and a workspace
  boundary keep it inside the project directory.
- Context packs: a task-aware pack built within a token budget. Files are ranked by
  graph distance, change impact and path matches, target files come first, and
  secondary files get outlines. Packing is skipped when it would not pay, and the
  budget adapts to the task.
- Recovery: anything shortened or left out can be recovered by path or handle,
  byte for byte apart from filtered secrets, with a recovery log.
- Memory and ledger: shared project decisions and tasks with links and a
  stale-link report. An append-only verification ledger records facts, changes and
  checks, and a task counts as verified only when a passing check follows a change.
- Graph and outlines: an incremental tree-sitter code graph of definitions,
  references and imports for TypeScript, JavaScript and Python, with an optional
  LSP bridge that falls back to the graph.
- MCP server and setup: a stdio server with pack, recover, search, ingest and stats
  tools, plus `agenthead setup` for Claude Code, Codex CLI, Cursor and generic MCP
  clients. A Claude Code skill, hooks and plugin are included.
- Conductor: `agenthead agents` finds installed Claude, Codex and Cursor CLIs
  offline. `agenthead route` picks an agent, model and effort for plan, implement
  and verify. `agenthead run` runs an independent verifier loop, and parallel
  workers run in isolated git worktrees.
- Bench: a harness measuring cost per success on ten small coding tasks, with
  Claude and Codex CLI adapters, cold-cache attempts and a routed team against
  single model mode. Every cold-cache run was cheaper (-4% to -16% cost per
  success) and faster, but every 95% interval crosses zero, so the saving is not
  shown to be significant. An earlier -11% result came mostly from prompt caching
  across repeats. A Codex run estimated -5.9%, also crossing zero. The tasks are
  small, only two models were measured, and no large-repository or routed-team
  results are published.
- Packages are `@agenthead/*`, all private and not published to npm. They can be
  installed from local tarballs.
