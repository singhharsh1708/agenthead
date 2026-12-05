# Publishing the documentation

This file is excluded from the site. Maintainers publish using GitHub's built-in
Pages build; no workflow, local Jekyll install, Gemfile or npm dependency is needed.

1. Merge the documentation into `main`.
2. In the repository's **Settings → Pages → Build and deployment**, select
   **Deploy from a branch**, branch **main**, folder **/docs**, and save. This
   repository setting requires maintainer access; committing files does not set it.
3. Wait for GitHub's Pages build/deployment to succeed, then visit
   `https://singhharsh1708.github.io/agenthead/`. Check the grouped sidebar, search, previous/next links, code copying,
   and the benchmark page's loaded-data status.

The site is self-contained: local `_layouts/`, `_includes/` and `assets/site.css`
are the theme, and no remote theme, fonts or CSS are loaded. Navigation groups live
in `_data/navigation.yml`, which also sets the previous/next links. Search is
client-side (`assets/search.js`) over `search.json`, which Jekyll generates from
the page titles and text. The URL/baseurl describe a project site;
update them when moving the repository or using a custom domain.

GitHub builds push updates to the configured source branch, including new reports
under `bench-results/`. Jekyll's source directory is `docs/`, so it cannot include
those sibling files directly. The benchmark page retains readable historical
tables and a shared interval plot (`_data/intervals.yml`) for 2026-12-05,
and loads all committed report JSONs in the browser via GitHub's public
tree API and raw-content URLs, pinned to `site.github.build_revision`. Adding a
dated report therefore adds a run and a model table on the next deployment with
no copied data file or manual model inventory. No model API is called by the site.

The public API can be unavailable or rate-limited. If loading fails, the page
labels its historical fallback and links to raw results; it never silently
labels the fallback as current. With JavaScript disabled, the fallback and its
caveats remain visible. The site needs no authentication or embedded API token.

The header's GitHub link shows the star count from `site.github.stargazers_count`,
which GitHub's Pages build fills in at build time; the link omits the count when
it is missing. The site never calls the GitHub API for it.

The figures are inline SVG drawn at build time, with no charting library. The
interval plot and the cost and wall-time bars read `_data/intervals.yml`; the
routing figure reads `_data/routing.json`. The pack and run-loop diagrams are
fixed drawings of `packing.md` and `conductor-run.md`.

Run the repository's five gates before merging. The offline docs test validates
navigation, local links, report loading with committed fixtures and future model
discovery. It also checks the figures' data: costs, wall times and changes
against each report's `summary`, and every routing rule through `routeTask`. It does not replace the actual GitHub Pages build. After publishing, the GitHub deployment result is the final build check.

For a local Jekyll installation with its dependencies available, run
`bundle exec jekyll build --source docs --destination /tmp/agenthead-site`
from the checkout. Keep generated output outside `docs/`. The interval plot is a
labelled historical snapshot and is never replaced by the live report loader.
When adding a historical interval, preserve its raw JSON link, model, method,
and cost basis; new reports continue to appear automatically in the live tables.
