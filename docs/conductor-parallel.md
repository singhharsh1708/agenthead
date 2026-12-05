---
title: Parallel workers
nav_order: 19
---

# Parallel workers

`agenthead parallel <plan.json>` implements a split that you have already planned.
Each part declares exclusive ownership of repository-relative paths. AgentHead
refuses overlapping ownership before starting agents, runs parts on separate
branches in temporary Git worktrees, checks their changes, and merges them into
the current branch in plan order.

## Plan and local agent

Start on a clean, committed branch in a Git repository. Commit the plan or keep
it outside the repository, so it does not count as an untracked base change.
There is no need to run `agenthead init`.

```json
{
  "model": "your-agent-model",
  "command": ["/absolute/path/to/your-agent-wrapper"],
  "concurrency": 3,
  "timeoutMs": 300000,
  "parts": [
    {
      "id": "parser",
      "prompt": "Implement the parser changes and its tests.",
      "ownedPaths": ["src/parser.ts", "tests/parser.test.ts"]
    },
    {
      "id": "renderer",
      "prompt": "Implement the renderer changes and its tests.",
      "ownedPaths": ["src/render/**", "tests/render/**"]
    },
    {
      "id": "guide",
      "prompt": "Update the usage guide.",
      "ownedPaths": ["docs/usage.md"]
    }
  ]
}
```

```sh
agenthead parallel /tmp/plan.json
agenthead parallel /tmp/plan.json --json
```

The CLI uses the shared `CommandAgentAdapter` with an explicit local executable.
`command` is an argv array executed without a shell. Relative executable paths
resolve from the directory where AgentHead was started; use an absolute path for an
external wrapper. The wrapper receives the part's prompt and ownership
instructions on stdin, the model in `AGENTHEAD_MODEL`, and plan `effort` in
`AGENTHEAD_EFFORT` (default `high`; allowed values: `low`, `medium`, `high`, `xhigh`).
Arguments can also contain `{prompt}`, `{cwd}`, `{model}` and `{effort}` templates.
The wrapper must exit after its child processes stop. AgentHead does not
translate these environment variables into provider flags: the wrapper selects
the agent's model/effort flags. The executable inherits the caller's environment
and permissions. A configured coding agent may use its own account or network;
AgentHead itself makes no model API calls.

`concurrency` defaults to 3 and must be a positive integer. `timeoutMs` defaults
to 300000 and must be a positive integer below 2^31. Exceeding it terminates the
process group, allows a two-second grace period, then kills any remaining
processes and fails the part. Output tails are redacted and limited to 4096 bytes
per stream. Launch failures, signals, timeouts and nonzero exits fail the part.
The CLI exits 0 on a
complete merge, 2 for invalid plans/arguments, and 1 for execution or merge errors.
With `--json`, stdout contains the structured run report; errors go to stderr.
SIGINT and SIGTERM stop agents and wait for cleanup before exiting with 130 and
143, respectively. Queued parts are not started after interruption.
Repeated signals during cleanup are ignored; the first signal determines the exit code.

Unknown plan or part keys are rejected. Part ids must be unique regardless of
case.

## Ownership rules

Paths are case-sensitive POSIX paths, relative to the repository root, including
when the command runs from a subdirectory. A literal path owns that file or
its entire directory subtree; a trailing `/` owns a directory's contents.
Supported globs are `*` (within one segment), `?` (one non-slash character),
`**` (a whole segment spanning directories), and character classes such as
`[a-z]` or `[!a]`. `**/` includes zero directory levels. Wildcards include dotfiles.
Brace expansion, extglobs, backslash escapes, absolute paths, parent traversal,
empty segments, and literal `.git` segments are refused.

Overlap detection compares the patterns themselves, including paths that do not
exist yet. For example, `src/**/*.ts` overlaps `src/new.ts`, and `src/` overlaps
`src/nested/**`. Choose disjoint ownership before running; shared interfaces
should be a separate prerequisite or assigned to exactly one part. Workers may
read each other's owned files from their common starting snapshot, but cannot
see another worker's unmerged changes.

AgentHead audits committed, staged, unstaged, untracked and ignored changes using
Git, including both sides of renames and files touched by earlier worker commits
even if later reverted. Adapter-reported paths are checked too. Out-of-scope
changes fail the part. Owned ignored files are explicitly staged and committed;
include generated files in the ownership declaration only if they belong in Git.
This audit is an ownership check after execution, not a filesystem sandbox.
Trusted agents must stay inside their worktree and stop before returning.

## Merging and recovery

Every worker starts from the same base commit on a unique
`agenthead/parallel-<run-id>/<part-id>` branch. A repository lock prevents concurrent
Conductor runs. Agent execution is bounded, and all running workers settle before
cleanup. All workers must succeed before the first merge; any worker failure
leaves the base untouched by AgentHead.

AgentHead commits owned changes with a local Conductor identity and disables Git
hooks and commit signing for its operations. It then performs serial `--no-ff`
merges of the recorded worker commit SHAs in plan order, so later branch ref
changes cannot alter what is merged. The base must remain clean and on the same
branch. Forward commits made on the base while workers run are allowed; a base
reset is refused.
Merge commit messages use `Merge <part branch>` to identify the worker.

On the first merge conflict, the report names the part, branch and conflicting
files. AgentHead aborts that merge, leaves earlier successful merges intact, and
skips subsequent merges. Worktrees are removed on success and failure; cleanup
errors are included in the report. Worker branches are deleted after complete
success. After failure, branches whose tips are already merged into the base are
also deleted, including earlier successful parts after a conflict.
Branches with unmerged commits are retained, so you can inspect or
merge them manually; branches still at the base are deleted:

```sh
git show agenthead/parallel-<run-id>/<part-id>
git merge agenthead/parallel-<run-id>/<part-id>
```

Uncommitted failed edits are discarded during cleanup; retained branches contain
only commits that existed before failure. Failed branches may contain rejected
agent commits, so review them before merging. A forced process termination or
machine crash can interrupt cleanup; inspect `git worktree list` and the
`agenthead-parallel.lock` file in Git's common directory before removing stale state.

## Library integration

The private `@agenthead/conductor` package, available through
[local tarball installation](install.md), exports `runParallel(parts,
options)` and the shared `AgentAdapter`, `RunOptions` and `RunResult` types from
its built declarations. The public name and scope are undecided. Supply
`options.cwd`, `options.agents`, and an explicit implement `options.route`
(`RoutingDecision` from `@agenthead/core`, including `effort` and
`fallbacks`). The implement decision returned by `routeTask` can be passed
directly; its `claude-code` agent id resolves to the native `claude` adapter.
A library part can override `route` to
select a different configured agent/model. `concurrency`, `timeoutMs`, and `env`
are optional. Use the shared native adapters or `CommandAgentAdapter`; availability
discovery is separate from the adapter interface. The adapter must enforce its timeout and settle only once its
processes stop, so cleanup cannot race an agent still editing files.
An optional `signal` cancels queued parts and is passed to adapters to stop their
processes; the shared command and native adapters support it.

`RunResult.exitCode` can be null for a launch failure or signal, and `timedOut`
fails a part even if the process exits zero. A decision's fallbacks are retained
as routing metadata; parallel workers execute the selected implementation once.

Invalid splits and preflight errors throw before agent execution. Worker and
merge failures return a `ParallelReport` with part outcomes, merged ids, conflict
details and cleanup errors. The implementation uses only Node.js built-ins;
tests use fake adapters and local executable fixtures with temporary repositories.

See the [CLI reference](cli.md) for the other commands.
