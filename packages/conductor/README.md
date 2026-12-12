# @agenthead/conductor

Agent routing, independent verification and isolated parallel work for coding
tasks using your installed agents.

Requires Node 22, 24 or 26.

```sh
npm install @agenthead/conductor
```

[Documentation](https://singhharsh1708.github.io/agenthead/) ·
[Install guide](https://singhharsh1708.github.io/agenthead/install.html)

Every run protects existing tests by default. New tests are allowed; runner config
edits are recorded with a diff for independent review. `--allow-test-edits` records
an explicit override, including without `--require-repro`. See
[Conductor run](https://singhharsh1708.github.io/agenthead/conductor-run.html)
for the protected paths, evidence fields and no-model exploit corpus.

Unreleased: `repackAfterPlan: true` with a `repack` dependency refreshes context
from task plus plan before implementation. `repackIterations` defaults to one
local pass, with no additional model calls. The CLI exposes `--repack-after-plan`
and `--repack-iterations`; summaries and evidence record citations and pack diffs.
It pins evidence the plan explicitly cites (code-like references) within the
remaining budget. Excess citations rank normally. `added` lists evidence the
first pack missed; `plan_unresolved` lists names the graph could not resolve.
Keep the raw task in `task`; use `agentTask` for rendered initial agent context.
This is off by default and unmeasured; no paid recall or success study has run.
