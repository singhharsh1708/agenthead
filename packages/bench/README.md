# Cortex benchmark harness

From the repository root, `npm run bench -- run --tasks packages/bench/tasks --agent fake --repeats 3 --out report.json` builds the harness and runs the local copy agent. After `npm run build`, the same CLI is available as `npx cortex-bench`. To save the Markdown table, redirect the CLI's stdout to `report.md`.

## Reading the report

The JSON report records the run configuration, each attempt, and summaries for the run, each task group and each task. An attempt records the task ID, group, repeat number (starting at 1), input, output and cached token counts, cost in USD, elapsed milliseconds and the check outcome. Elapsed time covers the agent and its check.

Each passing repeat counts as one success. Success rate is successes divided by attempts. **Cost per success = total cost of all attempts, including failures, divided by successful attempts.** The JSON field is `costPerSuccess` and the Markdown column is "Cost per success (USD)". Both formats show `n/a` when there are zero successes.

In the JSON, `cost`, `totalCost` and `costPerSuccess` are rounded to 12 significant digits so that float noise (such as `0.30000000000000004`) does not show up in diffs. The Markdown table uses 8 significant digits. Token counts are exact.

Each task row also has `passedAny` (at least one attempt passed) and `passedAll` (every attempt passed). The overall summary adds `tasks` (tasks run) and `tasksSolved` (tasks with `passedAny`). The Markdown shows the same as "Passed any" and "Passed all" columns plus a "Tasks solved at least once" line.

## Pricing and run settings

The CLI defaults to model `fake`, a budget of 1 USD per attempt, and `workspace-write` permissions. Use `--model`, `--budget` and `--permissions` to select fixed values for a run. The fake skips the copy under `read-only` permissions. If the simulated cost would exceed the budget, it skips the work, records zero usage and checks the starting fixture.

Supply a model-keyed JSON file with `--pricing prices.json --model local`. These example rates are synthetic, in USD per million tokens.

```json
{ "local": { "input": 1, "output": 2, "cached": 0.25 } }
```

`inputTokens` includes `cachedTokens`. Cost is `((inputTokens - cachedTokens) × input + cachedTokens × cached + outputTokens × output) / 1,000,000`.

## Task sets are trusted code

A task's `check` is an arbitrary command. It runs with your user's permissions and your full environment (including any credentials in it), and it is not sandboxed. The timeout only stops a hung check, and the temporary workspace is only a working directory, not a boundary. Only run task sets you have read and trust, as you would a build script.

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

To plug in an agent, implement the exported `Agent` interface and pass it to `runTasks(tasks, agent, config)`. Its `run(task, context)` method gets the prompt, attempt workspace, repeat number and fixed configuration. The adapter implements the selected permissions and budget in its own tools. After doing the work, it can `return context.finish(usage)` to get a priced, checked result. If `run` throws, the runner records the attempt as failed with reason `agent_error`, charges the usage last passed to `context.finish(usage)` (zero if none), and continues with the next attempt. An adapter that has spent tokens before an error should call `finish(usage)` with that spend before rethrowing. The runner records the full cost of reported usage, including attempts that exceed the budget, and requires a passing check within budget for success.
