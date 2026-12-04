# Cortex benchmark harness

From the repository root, `npm run bench -- run --tasks packages/bench/tasks --agent fake --repeats 3 --out report.json` builds the harness and runs the local copy agent. After `npm run build`, the same CLI is available as `npx cortex-bench`. To save the Markdown table, redirect the CLI's stdout to `report.md`.

## Reading the report

The JSON report records the run configuration, each attempt, and summaries for the run, each task group and each task. An attempt records the task ID, group, repeat number (starting at 1), input, output and cached token counts, cost in USD, elapsed milliseconds and the check outcome. Elapsed time covers the agent and its check.

Each passing repeat counts as one success. Success rate is successes divided by attempts. Cost per success is the **cost of all attempts, including failures, divided by successes**. Both formats show `n/a` for cost per success when there are zero successes.

## Pricing and run settings

The CLI defaults to model `fake`, a budget of 1 USD per attempt, and `workspace-write` permissions. Use `--model`, `--budget` and `--permissions` to select fixed values for a run. The fake skips the copy under `read-only` permissions. If the simulated cost would exceed the budget, it skips the work, records zero usage and checks the starting fixture.

Supply a model-keyed JSON file with `--pricing prices.json --model local`. These example rates are synthetic, in USD per million tokens.

```json
{ "local": { "input": 1, "output": 2, "cached": 0.25 } }
```

`inputTokens` includes `cachedTokens`. Cost is `((inputTokens - cachedTokens) × input + cachedTokens × cached + outputTokens × output) / 1,000,000`.

## Adding a task or agent

Give each immediate subdirectory of the task set a `task.json` manifest. For example, the bundled copy task uses this shape.

```json
{
  "id": "copy-note",
  "group": "text",
  "prompt": "Copy input.txt to answer.txt, preserving every line and the final newline.",
  "fixture": "fixture",
  "check": ["node", "{taskDir}/../check-answer.mjs", "{taskDir}/expected.txt"]
}
```

Each attempt starts with a fresh copy of the fixture. The check runs its argument array directly in that workspace. `{taskDir}` expands to the manifest's directory so checks and expected files can live alongside the fixture. A zero exit code passes the check.

A check that runs too long is killed, along with every process it started, and the attempt fails with reason `timeout`. The limit is 60 seconds by default. Set `--check-timeout <seconds>` for a whole run, or `"checkTimeout": <seconds>` in a task's `task.json` to override it for that task. Temporary workspaces are removed on every path, including when the CLI receives SIGINT or SIGTERM, which also stops any running check.

To plug in an agent, implement the exported `Agent` interface and pass it to `runTasks(tasks, agent, config)`. Its `run(task, context)` method gets the prompt, attempt workspace, repeat number and fixed configuration. The adapter implements the selected permissions and budget in its own tools. After doing the work, it can `return context.finish(usage)` to get a priced, checked result. The runner records the full cost of reported usage, including attempts that exceed the budget, and requires a passing check within budget for success.
