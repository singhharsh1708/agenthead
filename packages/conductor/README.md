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
