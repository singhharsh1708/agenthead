---
title: Local models
nav_order: 35
---

# Local models

> **Unreleased.** This whole page describes `main`; v0.3.0, the latest release, has no
> local models, `agenthead local` or `devin-cli`.

AgentHead can route `plan`, `implement` and `verify` to a model running on your
own machine, through [Ollama](https://ollama.com) or [LM Studio](https://lmstudio.ai),
and manages that model for you: it checks the model is installed and fits in
memory, warms it up before the first call, runs local calls one at a time, and
falls back to the next routing choice when a local call fails. Local calls cost
no money. Reports keep local and cloud spend apart and show an "equivalent cloud
cost" so the savings are not overstated.

A local model is driven by an agent CLI you already have, not by AgentHead
itself: **Codex** (`codex exec --oss`) or **Claude Code** pointed at the local
server's Anthropic-compatible endpoint. Neither needs a cloud login for a local
call.

## Set up

Ollama:

```sh
brew install ollama
brew services start ollama
ollama pull qwen3:1.7b        # or a larger model that fits, see below
agenthead local check qwen3:1.7b
```

LM Studio: download a model in the app (or `lms get <model>`), then start its
server with `lms server start` (default `http://localhost:1234`).

AgentHead never pulls a model. If one is missing it prints the exact command
(`ollama pull <model>`) and uses the next routing choice.

Raise the server's context. Agent prompts are large: one measured Claude Code
planning call sent 25,000 tokens, and one Codex call with a full user
configuration sent 55,000. Ollama's default context follows your memory and was
32,768 tokens on a 32 GB Mac; for bigger repositories set
`OLLAMA_CONTEXT_LENGTH=65536` and restart Ollama. A request longer than the
loaded context fails with `context_too_small`, and AgentHead says so.

## Route to a local model

Add `provider` (and optionally `baseUrl`) to a routing target in
`.agenthead/routing.json`. The agent must be `codex` or `claude-code`:

```json
{
  "profiles": {
    "small": [
      {
        "agent": "codex",
        "model": "qwen3:1.7b",
        "effort": "medium",
        "provider": "ollama"
      }
    ],
    "coding": [
      {
        "agent": "codex",
        "model": "qwen3:1.7b",
        "effort": "medium",
        "provider": "ollama"
      },
      { "agent": "claude-code", "model": "claude-sonnet-5-5", "effort": "high" }
    ],
    "strongest": [
      { "agent": "claude-code", "model": "claude-opus-5-5", "effort": "high" }
    ]
  },
  "local": { "contextTokens": 32768, "referenceModel": "claude-sonnet-5-5" }
}
```

Here a local model plans and implements, a cloud Claude model verifies it, and
if the local model fails the cloud Sonnet takes over. Verification still needs a
different model from the implementer, and for local models that means different
weights: see below. For a run with nothing in the cloud, use two local models, and
let the second agent verify:

```json
{
  "profiles": {
    "small": [
      {
        "agent": "codex",
        "model": "qwen3:1.7b",
        "effort": "medium",
        "provider": "ollama"
      }
    ],
    "coding": [
      {
        "agent": "codex",
        "model": "qwen3:1.7b",
        "effort": "medium",
        "provider": "ollama"
      }
    ],
    "strongest": [
      {
        "agent": "claude-code",
        "model": "qwen3:4b",
        "effort": "medium",
        "provider": "ollama"
      }
    ]
  }
}
```

**A local model never verifies its own patch.** For a cloud target, independence
is a different agent or a different model, as before. For a local target it is
the model name alone: `qwen3:1.7b` through Codex on Ollama, through Claude Code
on Ollama, or through Codex on LM Studio is the same reviewer, and routing
refuses it (`No independent verifier available`) in `agenthead route`, `run` and
the benchmark's team mode. Give the verifier a different local model, or a cloud
model. A model name without a tag means `:latest`, as in Ollama, so `qwen3` and
`qwen3:latest` are the same reviewer, while `qwen3:8b` and `qwen3` are different
weights and may review each other. Names are compared case-insensitively. The
two local models are never run at once: AgentHead loads one, runs its
calls, and loads the other for the review, unloading the first only if both do
not fit in memory together. (`--agent single` in the benchmark is the explicit
self-verification control, not a verified run.)

Targets are validated strictly:

| Field      | Rule                                                                                                              |
| ---------- | ----------------------------------------------------------------------------------------------------------------- |
| `provider` | `ollama` or `lmstudio`.                                                                                           |
| `agent`    | `codex` or `claude-code` when `provider` is set.                                                                  |
| `model`    | A local model name such as `qwen3:1.7b` or `hf.co/org/model:Q4_K_M`; no spaces, shell characters or leading dash. |
| `baseUrl`  | Optional; needs `provider`. `http(s)` on `localhost`, `127.x.x.x` or `[::1]` only, with no credentials or query.  |
| `effort`   | Required like any target but not sent: a local model has no effort setting.                                       |

A remote `baseUrl` is refused on purpose: a local target means your code never
leaves the machine. Existing cloud routing is unchanged.

The optional `local` section sets limits:

| Setting          | Default                      | Meaning                                                                                                       |
| ---------------- | ---------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `concurrency`    | `1`                          | Local calls at once per server (1 to 8; only the same model overlaps).                                        |
| `contextTokens`  | `32768`                      | Context assumed for the memory check, and Claude Code's compact window.                                       |
| `memoryGb`       | RAM, or a lower cgroup limit | RAM the memory check assumes. Set it when the server runs under a different limit, e.g. in another container. |
| `memoryMarginGb` | a quarter of RAM             | Memory kept free for the system, at least 6 GiB when not set.                                                 |
| `keepAlive`      | `30m`                        | How long Ollama keeps a model loaded after warm-up.                                                           |
| `referenceModel` | none                         | Cloud model in the `--pricing` file whose rates price local tokens.                                           |

`agenthead route "<task>"` marks local choices (`[local: ollama, $0]`), says they
run on this machine at no API cost, how a failure falls back, and the
`agenthead local check` command for each.

## Choosing a model for your RAM

AgentHead's memory check is model size plus a KV-cache estimate for the context,
against total RAM minus a safety margin (a quarter of RAM, at least 6 GiB; on
Apple silicon this is close to the default GPU memory limit). It uses the
model's own layer and head counts from Ollama when available and a typical
0.16 MiB per token otherwise.

| RAM   | Budget (RAM minus margin) | What usually fits at 32k context        |
| ----- | ------------------------- | --------------------------------------- |
| 16 GB | 10 GiB                    | models up to about 5 GB on disk (7B Q4) |
| 32 GB | 24 GiB                    | models up to about 18 GB (a 27B MLX/Q4) |
| 64 GB | 48 GiB                    | models up to about 40 GB                |

Measured here (Apple M5, 32 GB, Ollama 0.40.21): `qwen3:1.7b` is 1.3 GiB on disk.
AgentHead estimated 4.8 GiB for it at a 32,768-token context (3.5 GiB of that
KV cache, from the model's own layer and head counts), and `ollama ps` showed
3.2 GB actually resident, so the estimate is conservative. Small models are fast but weak at
editing: in one real run a 1.7B model read its plan correctly and then wrote the
fix to a wrong path, which AgentHead's protected-storage check stopped. Use the
largest model that fits for `implement` and `verify`.

`agenthead local check <model>` runs the same check without loading anything.

## How AgentHead manages local models

Before each local call the conductor:

1. **Detects the server** (`/api/version` for Ollama, `/v1/models` for LM Studio).
   Down means a clear error with the start command (`brew services start ollama`
   or `lms server start`).
2. **Checks the model is installed** (`/api/tags`). Missing means the exact
   `ollama pull <model>` command. It never pulls.
3. **Checks it fits** in memory. Too big means an `out_of_memory` error that
   shows the sizes, and nothing is loaded.
4. **Waits its turn.** Local calls run one at a time by default per server. Calls
   for the same model may overlap only up to `concurrency`; a call for a
   different model always waits for the running ones.
5. **Makes room, only if needed.** Models already in memory, including your own,
   are left alone as long as this model fits beside them (model plus context,
   against RAM minus the safety margin). When it does not, resident models are
   unloaded (`keep_alive: 0`), largest first, until it does, and `agenthead run`
   prints `Unloaded <model> to make room`. LM Studio has no unload call:
   AgentHead warns and you should turn on LM Studio's JIT auto-evict.
6. **Warms the model up** with `keep_alive`, and records the **load time**
   separately from generation. A model already in memory costs 0 ms.

The call itself then runs, and AgentHead records its **wall time with load and
queueing taken out**, its tokens (what Codex or Claude Code report, which come
from Ollama's `prompt_eval_count` and `eval_count`) and tokens per second. An
agent's own tool time is inside the wall time, so tokens per second is a floor
for the model's decode speed, not its peak. These are on each attempt's `local`
field and in the run summary.

### Fallback

A local call that fails, times out, exits cleanly but changes no files
(`implement`), or returns an empty plan or review falls back to the next choice
for the role, using the existing quota-aware fallback. The failed attempt carries
`localFailure` with a `kind`:

| `kind`              | Meaning                                        | Counts against the model when learning |
| ------------------- | ---------------------------------------------- | -------------------------------------- |
| `server_down`       | Nothing listening; the call never started.     | no                                     |
| `model_not_pulled`  | Model not installed; never pulled for you.     | no                                     |
| `out_of_memory`     | Does not fit, or the server could not load it. | no                                     |
| `context_too_small` | The prompt outgrew the loaded context.         | yes                                    |
| `timeout`           | The role's time limit passed.                  | yes                                    |
| `no_patch`          | An implementer exited 0 and changed no files.  | yes                                    |
| `error`             | Any other failure, with the CLI's own message. | yes                                    |

The next attempt for that role has `fellBackFrom` naming the choice and the
reason, `agenthead run` prints a `Fallback:` line, and the summary's `fallbacks`
lists them in order. A call that never reached the model is recorded with zero
tokens, not an estimate.

## Cost and reports

A local call's money cost is **$0**; its tokens are still recorded and still
count toward `--budget-tokens` (raise it for long local runs). Run summaries and
benchmark reports show:

- **cloud spend** (billed models only) and **local spend** (always 0), apart;
- **equivalent cloud cost**: the local tokens priced at a reference rate, so a
  saving is measured against what the same tokens would have cost. It is not
  money spent, and it is `n/a` when no reference rate is set.

A reference rate comes from a `reference` block on the local model's pricing
entry, or from `local.referenceModel` naming a cloud model in the same
`--pricing` file:

```json
{
  "qwen3.8:27b-mlx": {
    "input": 0,
    "cached": 0,
    "output": 0,
    "reference": { "input": 2, "cached": 0.1, "cacheWrite": 2.5, "output": 10 }
  }
}
```

The benchmark requires this entry for every local model (zero rates and a
reference), so a routed report can never assume one.
[`bench-results/prices/local-qwen3.8.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/prices/local-qwen3.8.json)
is an example. `agenthead route learn` treats a local model as a candidate like
any other: its success rate is learned from logged outcomes, its cost per success
is 0, and calls that failed only because the server was down or the model was
missing are left out.

## Benchmarks

Routed and SWE-bench runs accept local targets in `--routing`. Two examples ship in
`bench-results/routing/`:

- [`local-team.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/routing/local-team.json):
  a local Qwen model plans and implements through Codex and Ollama, a cloud
  Claude model verifies (`--agent team`).
- [`local-single.json`](https://github.com/singhharsh1708/agenthead/blob/main/bench-results/routing/local-single.json):
  every role on the local model (`--agent single`, self-verification).

Each call's record has `provider`, `local` (load, generation, tokens per second)
and `equivalentCost`, and the Markdown report adds a local-models paragraph or
table. The benchmark gives each local Codex call a Codex home of its own and
copies no login into it.

## How the agents are pointed at the server

Replicated from `ollama launch claude` (Ollama 0.40.21) and its docs, applied to
one child process only. Nothing is written to your Claude settings, and your
login is untouched.

**Claude Code** gets, for that call:

```text
ANTHROPIC_BASE_URL=http://localhost:11434          (or the target's baseUrl)
ANTHROPIC_AUTH_TOKEN=ollama                        (lmstudio for LM Studio)
ANTHROPIC_API_KEY=                                  (empty: no real key is sent)
ANTHROPIC_DEFAULT_OPUS_MODEL / _SONNET_ / _HAIKU_MODEL = <model>
CLAUDE_CODE_SUBAGENT_MODEL=<model>
CLAUDE_CODE_ATTRIBUTION_HEADER=0                    (keeps the prompt prefix cacheable)
CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1
DISABLE_ERROR_REPORTING=1  DISABLE_FEEDBACK_COMMAND=1  CLAUDE_CODE_DISABLE_FEEDBACK_SURVEY=1
CLAUDE_CODE_AUTO_COMPACT_WINDOW=<local.contextTokens>
```

plus `--model <model>` and `--setting-sources ""`: **no settings file is read**,
not user, project or local. A settings file can carry an `env` block
(`ANTHROPIC_BASE_URL`, an auth token) or an `apiKeyHelper` that would send the
call, and a credential, to another endpoint; a project `settings.local.json` did
exactly that in testing with `project,local`. The cost is that a local Claude
call does not see your project's permission rules or hooks (or your user ones),
so it runs under the permission mode AgentHead passes and nothing else. Managed
(enterprise) settings are not a source this flag can exclude. Your real
`ANTHROPIC_*`, `CLAUDE_CODE_OAUTH_TOKEN` and cloud-provider variables are removed
from that child's environment, and the base URL is passed as a validated
loopback origin. No `--effort` is sent.

**Codex** runs `codex exec --oss --local-provider <provider> -c model_provider="<provider>" -m <model>`.
Codex 0.166's `exec` needs the `model_provider` override as well (without it the
turn fails with `modelProviderMismatch`). A non-default server address goes in
`CODEX_OSS_BASE_URL`, since Codex does not allow redefining its built-in
`ollama` and `lmstudio` providers. Unless the caller passes `CODEX_HOME` in the
call's own `options.env` (the benchmark does, with a home of its own), the call
runs in an empty Codex home made for it and removed on every path out, success or
error; a `CODEX_HOME` merely inherited from your shell is not used. It needs no
login, and your plugins, skills and memories are not sent to a small model (one
measured call sent 55k tokens of them to a 32k model). When Codex fails it prints
the reason on stdout; AgentHead surfaces it.

A Codex or Claude Code CLI that is installed but not logged in is still usable
for its local targets (and only those).

## Devin CLI

The `devin-cli` agent is the official Devin CLI run on your machine. It is not a
local model: the Devin CLI still talks to Devin's service, and it bills credits.
It is listed here because it is the other agent AgentHead drives as a local
process. See [Devin](integrations/devin.md#devin-cli-local) for its flags,
permission modes, login and cost handling.

## Limits

- **One process.** The queue and the one-model rule are enforced inside one
  AgentHead process. Two `agenthead` processes (for example parallel workers in
  separate processes) do not see each other's queue. Within one process,
  `localhost`, `127.0.0.1` and `[::1]` on one port share one queue. Across
  processes the unload step still frees memory when a model does not fit, but
  the models can thrash.
- **Memory is estimated.** The context estimate is a model's own KV figure or a
  typical one, not a measurement. The server's `ollama ps` figure is what is
  really resident.
- **Context is the server's.** AgentHead cannot set a per-call context through
  the agents' APIs; set it on the server (`OLLAMA_CONTEXT_LENGTH`).
- **Speed and quality.** Small local models are slow to read large prompts and
  often fail multi-step edits. Local runs need longer `--plan-timeout`,
  `--implement-timeout` and `--verify-timeout` than the cloud defaults, and a
  larger `--budget-tokens`.
- **No unload on LM Studio**, and its model sizes are not reported, so the memory
  check is skipped there.
- **Local Claude calls ignore settings files.** See above: project permissions and
  hooks do not apply to them.
- **Not a sandbox.** A local model edits your worktree with the same
  permissions as a cloud one; the conductor's protected-storage and
  independent-verification checks apply the same way.
