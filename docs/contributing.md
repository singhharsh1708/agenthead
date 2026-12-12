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

Use Node 22, 24 or 26 (engines: `^22.0.0 || ^24.0.0 || ^26.0.0`).
From the monorepo root:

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
`mcp`, `graph`, `conductor` (native agent adapters), and `bench`. Tests use fake
agents or mocked API clients and do not require a model key. Python 3 is needed
for the bundled Python task checks.
`npm ci` uses better-sqlite3's bundled prebuild, so no C++ toolchain is needed.
The root `package.json` denies its install script through `allowScripts`,
because a lockfile install would otherwise compile it
([#166](https://github.com/singhharsh1708/agenthead/issues/166)). npm 10, which
ships with Node 22, ignores `allowScripts`; there, run `npm ci --ignore-scripts`
instead.

For a local harness dry run with no API calls:

```sh
npm run bench -- run --tasks packages/bench/tasks/dry-run --agent fake --fake-recover --repeats 3 --out report.json
```

Locally, tests that need `python3` are skipped when it cannot run, and on
Windows tests that create symlinks are skipped without Developer Mode or an
elevated shell. CI never skips them.

## CI checks

Run `npm ci` first. CI preserves the following checks:

| Job                                       | Local equivalent                                                                                                                                                                                                                                                                                   |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fast checks (Ubuntu, Node 22)             | `npm run check:notices`, `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm audit --omit=dev --audit-level=high`                                                                                                                                                                    |
| Test (Linux/macOS/Windows, Node 22/24/26) | `npm run build`, `npm test -- --maxWorkers=4`, `npm run test:pack`                                                                                                                                                                                                                                 |
| Docs site                                 | `npm run build`, `npx vitest run packages/cli/src/docs.test.ts packages/bench/src/routed-docs.test.ts --maxWorkers=4`, then the Jekyll commands below                                                                                                                                              |
| Workflow lint                             | `actionlint` v1.7.12 from the repository root (download the pinned release used in `.github/workflows/ci.yml`)                                                                                                                                                                                     |
| Dependency review (PRs)                   | GitHub compares PR dependencies and rejects high/critical vulnerabilities; use `npm audit --omit=dev --audit-level=high` locally for the runtime audit                                                                                                                                             |
| Offline bench smoke (Ubuntu)              | `npm run bench -- run --agent fake --tasks packages/bench/tasks/dry-run --out report.json`, then `node -e 'require("node:assert/strict").ok(require("./report.json").tasks.length > 0)'`                                                                                                           |
| CodeQL (push to main, PRs, weekly)        | With the CodeQL CLI and JavaScript queries installed: `codeql database create /tmp/agenthead-codeql --language=javascript-typescript --source-root=.` then `codeql database analyze /tmp/agenthead-codeql javascript-code-scanning.qls --format=sarif-latest --output=/tmp/agenthead-codeql.sarif` |

The test job checks tarball installs, SQLite, graph WASM and MCP stdio offline.
It also runs the packed CLI's `doctor --json` in a fresh temporary Git repo,
accepting diagnostic exit codes 0, 1 and 2 while requiring schema version 1 and
structured checks. It also fails if better-sqlite3 was compiled instead of
using its bundled prebuild. Every OS and Node combination is required.
The matrix runs every test; real LSP and Windows benchmark sandbox support are
tracked separately in [Install](install.md#platform-coverage).

To reproduce the Pages build, install Ruby 3.3 and Bundler, then run from the
repository root (PowerShell users can set the equivalent environment variable):

```sh
export BUNDLE_GEMFILE="$PWD/.github/pages/Gemfile"
bundle install
bundle exec jekyll build --source docs --destination _site --baseurl /agenthead
node scripts/check-site-links.mjs _site
```

The Gemfile stays under `.github/pages/` so branch-based Pages keeps using its
managed dependency set. The link checker makes no network calls and validates
rendered internal files and fragment anchors. Its tiny fixture tests run with
`npx vitest run scripts/check-site-links.test.mjs`.

## Documentation

Pages live in `docs/`, with a title and `nav_order` in YAML front matter. The
default layout is set in `docs/_config.yml`; `_layouts/`, `_includes/` and
`assets/` are the whole theme, with no remote theme. Keep every page reachable from the root README through the
documentation links. Use relative `.md` links between pages so they work on
github.com and GitHub Pages via
`jekyll-relative-links`. Reserve `relative_url` for raw HTML asset URLs;
repository files outside `docs/` need GitHub links. Ruby and Jekyll are only
needed to reproduce the rendered-site CI check locally; the source docs tests
run with npm.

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

## Versions and releases

`main` carries the last release's version plus `+dev` (for example `0.3.0+dev`),
so `agenthead --version` and `agenthead-mcp --version` tell a build of `main` from
the release. The docs follow `main`; a page, section or flag that the latest
release lacks is labelled **Unreleased**.

To release `X.Y.Z`:

1. In a release commit, set every package version and every internal
   `@agenthead/*` dependency to `X.Y.Z` (no `+dev`) and update
   `package-lock.json`. Also update every other place that names the version:
   `THIRD_PARTY_NOTICES.md` and the per-package notices (`npm run
check:notices`), `.claude-plugin/plugin.json` and `marketplace.json`,
   `docs/_includes/footer.html`, `docs/landing.html`,
   `docs/_layouts/default.html`, the version in `scripts/generate-llms.mjs`,
   `packages/cli/src/doctor-process.test.ts`, the install docs and the
   changelog. Remove the **Unreleased** labels for what ships. `git grep` the
   old version to catch the rest.
2. Tag it `vX.Y.Z`, publish to npm and publish the GitHub release. Each
   package's `prepublishOnly` refuses a `+dev` version.
3. Publishing the release runs `.github/workflows/release.yml`. It builds the
   six `agenthead-*-X.Y.Z.tgz` tarballs and `SHA256SUMS` from the tag, attaches
   them, and fails unless all seven files are on the release. It refuses a tag
   whose packages are still `+dev`.
4. Set `main` back to `X.Y.Z+dev` (versions only; the pins stay `X.Y.Z`).

To attach the files to a release that lacks them, run
`node scripts/backfill-release-assets.mjs vX.Y.Z`. It builds from the tag in a
clean worktree and prints the `gh release upload` command; it uploads nothing.
Or run the **Release assets** workflow by hand with the tag.

Report vulnerabilities through
[private advisories](https://github.com/singhharsh1708/agenthead/security/advisories/new),
not public issues.
