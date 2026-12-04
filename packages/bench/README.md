# Cortex benchmark harness

## Offline dry run

From the repository root:

```sh
npm run bench -- run --tasks packages/bench/tasks/dry-run --agent fake --fake-recover --repeats 3 --out report.json
```

This builds the harness and runs the local fake agent with no network access or API keys. It writes JSON to `report.json` and prints a side-by-side Markdown table. After `npm run build`, the same CLI is available as `npx cortex-bench`; redirect its stdout to `report.md` to save the table. The seven bundled tasks produce 21 attempts per configuration, 42 total, with 9 successes per configuration. These synthetic results exercise the harness and do not measure a real coding agent's effectiveness.

The `incident-summary` fixture includes ten minutes of gateway and worker logs,
service configuration, operations notes and a short handoff. Its raw context
exceeds the default budget, and Cortex omits both logs. Two tasks share it:
`incident-summary` copies the handoff, while `incident-trace` asks for a line
that exists only in the omitted worker log. With `--fake-recover`, each Cortex
`incident-trace` attempt recovers that log, three recoveries across three
repeats, and still sends about half of baseline's input tokens, since baseline
carries both logs. Without the option, Cortex fails all three `incident-trace`
attempts: 6 successes against baseline's 9, and 2 of 7 tasks solved against 3.
Its cost per success stays lower because the fake's failed attempts are cheap,
so read the success columns too. Small tasks still fit whole.

## Context configurations

Every task/repeat runs twice with fresh fixture copies and independent core `EvidenceStore` instances:

- `baseline` sends the prompt and raw fixture text, without packing.
- `cortex` sends the prompt and the result of core `buildPack`, always passing the attempt's store. Compressed and omitted items carry durable recovery handles.

Both configurations snapshot UTF-8 fixture files without NUL bytes in stable path order, using core's secret filtering and path exclusions. `.git`, `.cortex`, `node_modules`, and binary files are skipped. Expected answers and check scripts outside the fixture are not input context. The store lives outside the agent's workspace and is removed with the attempt.

Use `--context-budget <tokens>` to set the Cortex evidence-text budget (default `4000`, zero is allowed). This is separate from the USD `--budget`. Core can exceed the context budget for pinned evidence; the prompt, file labels, handles and other metadata are outside core's evidence budget. Tiny fixtures may fit entirely, so both configurations can have identical usage. The bundled incident fixture exercises packing at the default budget. The fake estimates tokens from the complete prepared input, including metadata, with a fixed cached prefix and output. It copies `input.txt` to `answer.txt`, unless the prompt quotes text in backticks: then it writes the first line containing that text from the files the prompt names ("the worker log" names `logs/worker.log`), reading only its prepared input. `--fake-recover` (or `RunConfig.fakeRecover: true`) lets it first recover each such file that Cortex shows as a view or omits, adding the recovered text's estimated tokens to usage. It recovers nothing else, so copy tasks and named files that fit whole cost no recoveries. Baseline attempts have no packed handles to recover.

## Reading the report

The JSON report records the run settings as `config`, every attempt as `attempts`, and summaries for the run (`summary`), each group (`groups`) and each task (`tasks`). Each summary has adjacent `baseline` and `cortex` objects containing `attempts`, `successes`, `successRate`, `totalCost`, `costPerSuccess`, `inputTokens`, `outputTokens`, `cachedTokens`, `cacheWriteTokens`, `recoveries` and `wallTimeMs`. Token, recovery and wall time totals include failed attempts. The Markdown table places baseline and Cortex metrics side by side at each level, with wall time in seconds.

Each attempt records `configuration` (`baseline` or `cortex`), task ID, group, repeat number (starting at 1), input/output/cache-read/cache-write tokens, `recoveries`, cost in USD, elapsed milliseconds and the check outcome. An adapter failure or budget stop also retains its message in `error`, alongside `reason: "agent_error"` or `reason: "budget"`, in the JSON report, and the Markdown lists each such attempt with its message under "Adapter errors" after the summary lines. Elapsed time covers the agent and its check. Recoveries are counted from core `recoveryStats()` for that attempt's store; adapters call `context.recover(handle)`, which delegates to core `recover`. Successful reads and failed recovery calls both count, including when the agent later fails. Packing or creating a handle does not count as a recovery.

Each passing task repeat counts as one success. Within each configuration, success rate is successes divided by attempts. **Cost per success = total cost of all attempts, including failures, divided by successful task attempts.** The JSON field is `costPerSuccess` and the Markdown columns are "baseline Cost per success (USD)" and "cortex Cost per success (USD)". Both formats show `n/a` when there are zero successes. Empty configurations have zero counts, a success rate of zero and `n/a` cost per success.

In the JSON, `cost`, `totalCost` and `costPerSuccess` are rounded to 12 significant digits so that float noise (such as `0.30000000000000004`) does not show up in diffs. The Markdown table uses 8 significant digits. Token counts are exact.

Each task row also has `passedAny` (at least one attempt passed) and `passedAll` (every attempt passed). The overall summary adds `tasks` (tasks run) and `tasksSolved` (tasks with `passedAny`). The Markdown shows the same as "Passed any" and "Passed all" columns plus a "Tasks solved at least once" line.

## Pricing and run settings

The CLI defaults to model `fake`, a budget of 1 USD per attempt, and `workspace-write` permissions. Use `--model`, `--budget` and `--permissions` to select fixed values for a run. The fake writes no answer under `read-only` permissions. If the simulated cost would exceed the budget, it skips the work, records zero usage and checks the starting fixture.

Supply a model-keyed JSON file with `--pricing prices.json --model local`. These example rates are synthetic, in USD per million tokens.

```json
{ "local": { "input": 1, "output": 2, "cached": 0.25 } }
```

`inputTokens` includes `cachedTokens` (cache reads) and `cacheWriteTokens` (cache writes). An optional `cacheWrite` rate prices cache writes; without one they cost the `input` rate. Cost is `((inputTokens - cachedTokens - cacheWriteTokens) × input + cachedTokens × cached + cacheWriteTokens × cacheWrite + outputTokens × output) / 1,000,000`.

## Task sets are trusted code

A task's `check` is an arbitrary command. It runs with your user's permissions and your full environment (including any credentials in it) except `ANTHROPIC_API_KEY`, and it is not sandboxed. The timeout only stops a hung check, and the temporary workspace is only a working directory, not a boundary. Only run task sets you have read and trust, as you would a build script.

With a real agent, checks usually import or run the code the agent wrote, so that code runs with the same access. Run real-agent benchmarks in a container or virtual machine that holds no other credentials.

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

## Implementing a real coding agent

Implement the exported `AgentAdapter` interface and pass it to `runTasks(tasks, adapter, config)`. The previous name `Agent` remains an alias. The contract is:

```ts
interface AgentAdapter {
  readonly name: string;
  run(
    task: Readonly<{ id: string; group: string; prompt: string }>,
    context: AttemptContext,
  ): Promise<Usage>;
}
```

`context` provides the fresh `workspace`, `repeat`, `configuration`, fixed `config`, complete initial `input`, optional Cortex `pack`, `remainingRunBudget`, `recover(handle)`, `runCheck()` and `finish(usage)`. `runCheck()` runs the task's check on the workspace as it stands and resolves to `"passed"`, `"failed"` or `"timeout"`; it can run any number of times and does not end the attempt. Send `context.input` to the agent so the selected context configuration is measured. The prompt is already included. Expose `context.recover` as an agent tool to fetch the original bytes behind view/omitted handles from `context.pack` or the serialized input. Report actual provider usage for all agent turns, including recovered text sent back to the model and tool responses; do not add `pack.usedTokens` to provider totals. Recovery counts come from the runner, not adapter-supplied telemetry.

Return cumulative `{ inputTokens, outputTokens, cachedTokens, cacheWriteTokens }`, where `inputTokens` includes the cache-read and cache-write subsets; `cacheWriteTokens` may be left out when there are none. The runner independently prices usage, runs the check, enforces the reported cost budget and records recoveries. The adapter implements the selected permissions and spend limits in its own tools. It must start a fresh agent session for each invocation and avoid carrying context across configurations or repeats.

The exported stub is a starting point for an integration:

```ts
import {
  StubAgentAdapter,
  runTasks,
  type AgentAdapter,
  type RunConfig,
  type Task,
} from "@atelyohq/cortex-bench";

async function measure(tasks: Task[], config: RunConfig) {
  const adapter: AgentAdapter = new StubAgentAdapter();
  // Replace the stub's run implementation with your agent SDK/tool loop.
  return runTasks(tasks, adapter, { ...config, agent: adapter.name });
}
```

Calling the stub's `run(task, context)` rejects with `Coding agent adapter not configured: implement AgentAdapter.run() and pass it to runTasks().` When invoked through `runTasks`, that message is preserved as the failed attempt's `error`. It selects no provider and requires no credentials. The CLI currently selects only `--agent fake`; real adapters are injected through the library API.

After all agent work, an adapter can instead `return context.finish(usage)` to get a priced, checked result. If `run` throws, the runner records a failed attempt with reason `agent_error`, charges the usage last passed to `context.finish(usage)` (zero if none), and continues. An adapter that has spent tokens before an error should call `finish(usage)` with that cumulative spend before rethrowing. `finish` starts the check only once, so use it after workspace edits are complete. Reported over-budget usage is charged in full; success requires a passing check within the USD budget.

`RunConfig.runBudget` is a hard USD cap for the whole run. The runner starts no attempt once the attempts so far cost that much, and passes each attempt the amount left as `context.remainingRunBudget` (`Infinity` without a cap). Only the adapter can stop mid-attempt. Before each model call it should check that the call cannot exceed what is left of `config.budget` or of `remainingRunBudget`. When the attempt's own budget is the limit, end the attempt as usual with `finish(usage)`, so the check decides it. When the run's cap is the limit, throw `BudgetExhaustedError`: the run stops, and the attempt fails with reason `budget`, or is left out of the results if it never called `finish(usage)`, as nothing ran. Throw `StopRunError` for a failure every later attempt would repeat, such as rejected credentials: the attempt fails with reason `agent_error` and the run stops.
