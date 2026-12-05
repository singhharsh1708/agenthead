---
title: Contributing
nav_order: 24
---

# Contributing

Work on one issue per branch from `main`. Open a pull request linking the issue,
add or update tests for changes, and keep CI green. The repository's
[contributing policy](https://github.com/singhharsh1708/agenthead/blob/main/CONTRIBUTING.md)
is the source of these rules.

## Development

Use Node 22. From the monorepo root:

```sh
npm ci
npm run format
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

The npm workspaces are `core` (evidence, packing, ledger and memory), `cli`,
`mcp`, `graph`, `conductor` (native agent adapters), and `bench`. Tests use fake agents or mocked API clients and do
not require a model key. Python 3 is needed for the bundled Python task checks.
For a local harness dry run with no API calls:

```sh
npm run bench -- run --tasks packages/bench/tasks/dry-run --agent fake --fake-recover --repeats 3 --out report.json
```

## Documentation

Pages live in `docs/`, with a title and `nav_order` in YAML front matter. The
default layout is set in `docs/_config.yml`; `_layouts/`, `_includes/` and
`assets/` are the whole theme, with no remote theme. Keep every page reachable from the root README through the
documentation links. Use relative `.md` links between pages so they work on
github.com and GitHub Pages via
`jekyll-relative-links`. Reserve `relative_url` for raw HTML asset URLs;
repository files outside `docs/` need GitHub links. No local Ruby, Jekyll or npm
documentation dependency is required.

GitHub Pages builds from the branch's `/docs` folder. Maintainers can follow
the [publishing instructions](https://github.com/singhharsh1708/agenthead/blob/main/docs/PUBLISHING.md).
The docs test checks local links, navigation and the command/tool inventories.

For a benchmark run, commit its unedited JSON report under
`bench-results/YYYY-MM-DD/<run>.json`, with a Markdown report and reproduction
details alongside it. The [benchmark page](benchmarks.md)
discovers these JSON files at the site's build revision and groups them by model.
Keep separate configurations visible and explain changed methods; a new model
needs evidence, not an empty claim of coverage. Update the written interpretation
and limitations when the data warrants it.

Report vulnerabilities through
[private advisories](https://github.com/singhharsh1708/agenthead/security/advisories/new),
not public issues.
