# Contributing

Follow the [code of conduct](CODE_OF_CONDUCT.md). For questions, installation
help, bug reports and benchmark reports, see [SUPPORT.md](SUPPORT.md) and the
[issue forms](https://github.com/singhharsh1708/agenthead/issues/new/choose).

- Work on one issue per branch, branched from `main`.
- Open a pull request that links the issue.
- Add or update tests for behavior changes. For documentation and community
  files, check formatting and links.
- Format changed files before committing; `npm run format` formats the whole repository.

Run all CI gates from the repository root before requesting review:

```sh
npm run lint
npm run format:check
npm run typecheck
npm test
npm run build
```

Use the [pull request template](.github/pull_request_template.md) to record the
verification commands you actually ran and their outcomes, including failures
or a reason for any command not run. CI must be green before merge. Tests use
local fixtures and mocked model clients; no real model API call or paid
benchmark is required.

Report security problems privately as described in [SECURITY.md](SECURITY.md).
