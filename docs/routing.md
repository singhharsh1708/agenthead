---
title: Agent routing
nav_order: 17
---

# Agent routing

The Conductor routing policy chooses an agent, model and effort for `plan`,
`implement` and `verify`, in that order. It uses the existing task classifier,
optional change size and risk hints, and a caller-supplied agent inventory.
It only returns a plan: it never starts an agent, probes an executable, calls a
model API or retries work itself.

```sh
agenthead route "Implement CSV export"
agenthead route "Fix a typo in the help text" --size tiny
agenthead route "Change authorization checks" --risk high --json
```

{% include routing-figure.html wide=true %}

Run in the project root; `agenthead init` is not required. Text output explains the
classification, each choice and its ordered fallbacks. JSON contains `taskClass`,
`confidence`, `classificationReasons`, `size`, `risk`, `source` and `plan`. Each
plan entry has `role`, `agent`, `model`, `effort`, `reason` and `fallbacks` (choices
with the same fields except `role` and `fallbacks`). Errors use the standard
[CLI exit codes](cli.md).

## Default preferences

Model IDs and effort levels are configuration values. The shipped table is a
policy preference, not a live model inventory or a capability guarantee. Model
availability and accepted effort levels must be supplied by the executor.

| Profile     | First preference                             | Next preference                            |
| ----------- | -------------------------------------------- | ------------------------------------------ |
| `small`     | `claude-code` / `claude-haiku-5-5` / `low`   | `codex` / `gpt-6.1-sol` / `low`            |
| `coding`    | `claude-code` / `claude-sonnet-5-5` / `high` | `codex` / `gpt-6.1-sol` / `high`           |
| `strongest` | `codex` / `gpt-6.2-astra` / `xhigh`          | `claude-code` / `claude-opus-5-5` / `high` |

Planning and implementation select a profile using these rules, in order:

1. `architecture`, `security_review`, high risk, or a large change uses `strongest`.
2. A tiny/small change, a `question` or `learning` task, or a task beginning with
   “Fix a typo”, “Correct typos”, “Format” or “Reformat” uses `small`, unless size
   or risk is explicitly medium. The typo/format rule also accepts “please”.
3. Other code writing uses `coding`.

Sizes are `tiny`, `small`, `medium`, `large`; risks are `low`, `medium`, `high`.
AgentHead does not estimate line counts or risk from a repository diff. In the
absence of hints it uses the router class and the narrow mechanical text rules.
High risk and architecture/security classes take precedence over a tiny hint.

Verification starts with `strongest` and always uses `medium` or `high` effort.
Profile `low` is raised to `medium` and `xhigh` is reduced to `high` for this role.
An agent/model pair must differ from the implementer: either a different agent
or a different model is sufficient. Changing effort alone is insufficient.
Agent and model identities are compared case-insensitively, including inventory
matching, model restrictions and fallback deduplication. A verifier using the
implementer's agent with another model says "same agent as implementer, different
model" in its reason. A planner may also verify if that identity did not implement
or modify files; planning alone does not make it an author.

## Project overrides

Use `.agenthead/routing.json`. AgentHead has no YAML parser dependency (the lockfile's
optional Vite peer is not installed), so this feature uses JSON without adding
a dependency. A lone `routing.yaml` or `routing.yml` produces an error explaining
the JSON path. If both formats exist, JSON takes precedence.

```json
{
  "agents": [
    { "agent": "claude-code", "status": "rate_limited" },
    {
      "agent": "codex",
      "models": ["gpt-6.1-sol", "gpt-6.2-astra"]
    }
  ],
  "roleTimeoutsMs": { "plan": 300000, "implement": 300000, "verify": 900000 },
  "profiles": {
    "coding": [{ "agent": "codex", "model": "gpt-6.1-sol", "effort": "high" }]
  },
  "classes": {
    "architecture": {
      "plan": [
        { "agent": "codex", "model": "gpt-6.2-astra", "effort": "xhigh" }
      ]
    }
  }
}
```

> **Unreleased.** On main, not in v0.3.0, the latest release. Local targets:

A target may also run a model on this machine: add `"provider": "ollama"` or
`"lmstudio"` (and optionally a loopback `"baseUrl"`) with agent `codex` or
`claude-code` and a local model name, and a `local` section for limits. Local
targets are validated strictly and never change cloud routing; a local target and
a cloud target with the same agent and model are different identities, but for
verification independence a local target is its model name alone: the same
weights through another agent or server cannot verify their own patch. See
[local models](local-models.md).

All sections are optional. `roleTimeoutsMs` configures positive whole milliseconds
per conductor call, keyed by `plan`, `implement` and/or `verify`, below 2^31.
Omitted roles default to 300 seconds for plan/implement and 900 seconds for verify.
`agenthead run --plan-timeout <seconds> --implement-timeout <seconds>
--verify-timeout <seconds>` overrides the corresponding configured values.
The router validates these settings; the conductor enforces them and immediately
tries the next verifier after a timeout, skipping the timed-out pair for later
fix rounds. See [conductor run](conductor-run.md) for programmatic precedence.

A supplied profile list replaces that default list;
omitted profiles retain their defaults. A class/role list is tried first, followed
by the normal profile preferences. Classes are `question`, `bug_fix`, `feature`,
`architecture`, `security_review`, `learning`, `refactor`; roles are `plan`,
`implement`, `verify`. Targets accept arbitrary trimmed agent and model strings
and the effort levels `low`, `medium`, `high`, `xhigh`. Explicit `verify` overrides
must use `medium` or `high`. Unsafe verifier identities are skipped even when
explicitly requested. A verifier override equal to the implementer is explicitly
reported as rejected in verification reasons (or the error if no verifier remains).
Overrides cannot disable independent verification.

The CLI assumes `claude-code` and `codex` are available unless `agents` replaces
that inventory. This is a planning assumption, not executable or account
detection. A status is `available` (the default), `unavailable` or `rate_limited`.
Omitting `models` allows any configured model for that agent; an empty list allows
none. Optional inventory `roles` restricts an agent to the listed roles; omission
allows every role and an empty list allows none. Devin never verifies, regardless
of an inventory or preference override. Custom agents/models need both an inventory entry and a profile or class
preference. Unknown fields, invalid values and duplicate inventory agents are
rejected, including settings for classes other than the current task. The loader
does not create files and refuses symlinks in the configuration path.

## Fallback and verification safety

Unavailable, rate-limited, absent and unsupported agent/model choices are skipped.
Profile fallback order is `small → coding → strongest`, `coding → strongest →
small`, or `strongest → coding → small`, starting from the requested profile.
The first occurrence of an agent/model pair wins, including its effort setting.
Fallback to a weaker profile is allowed when stronger choices are unavailable.
Reasons identify a per-role preference group: group 0 is the class override;
groups 1–3 follow that role's profile order. Lower groups are preferred, and
targets within a group follow their configured list order. Group numbers describe
preference sources, not model quality or independence scores.

Before returning author fallbacks, the policy reserves the best eligible
independent verification preference group (the class override list, or the first
eligible profile). It excludes that group's identities from all implementation
choices. Verifier fallbacks exclude every implementation choice, so any combination
of the returned author and verifier fallbacks preserves independence. This can
leave a role with no fallback. No eligible author, planner or independent verifier
is an error; AgentHead never silently assigns the same identity to both roles.

An executor should try the returned fallbacks in order when a choice fails. It
must retain the actual author's identity when executing verification and skip
choices that have since become unhealthy. Recompute with updated health before
starting a new plan; a fresh plan may select a different author, so its verifier
must not be attached blindly to work already written under a previous plan.
The policy does not sleep, spawn processes or handle API errors.

## Core API

```ts
import { classifyTask, loadRoutingConfig, routeTask } from "@agenthead/core";

const task = "Implement CSV export";
const config = loadRoutingConfig(projectRoot);
const plan = routeTask(
  {
    task,
    taskClass: classifyTask(task).class,
    size: "medium",
    risk: "low",
    agents: [
      { agent: "claude-code", status: "unavailable" },
      { agent: "codex", models: ["gpt-6.1-sol", "gpt-6.2-astra"] },
    ],
  },
  config,
);
```

`routeTask` is deterministic, does not mutate its inputs and returns fresh choices.
Its explicit `agents` input is authoritative; `config.agents` only provides the
CLI's default inventory. Configuration loading is separate so Conductor can pass
an in-memory policy and live health without filesystem access. The existing
`policyFor` API still controls evidence retention and is independent of this
agent routing policy.

## Defensive remediation

The security module reuses `security_review` for its remediation prompt and
normal conductor dispatch. Existing class/role overrides apply; the strongest
profile preference, independent verification and detailed security packing stay
in force. No parallel routing policy is introduced. See [security module](security-module.md).

## Learn preferences from benchmarks

```sh
agenthead route learn --from results/team.json --from results/codex.json --dry-run
agenthead route learn --from results/team.json --tolerance 0.05 --min-samples 3
agenthead route explain "Implement CSV export"
```

`--from` is repeatable and accepts benchmark report JSON, including routed
`team`/`single` reports and nested `routed-team-vs-single` comparisons. Repeating
the same resolved filename counts it once. Use distinct runs; supplying a
comparison and its component reports counts those observations twice. Unreadable
or invalid files print a warning and are skipped; the command fails if all inputs
are invalid.
The command prints one row per task class, role, agent, model and effort, with
sample/success counts, success rate, total USD and USD per success. All failed
calls contribute cost. Zero successes produces `n/a`, never a free option.
Both baseline and AgentHead context configurations contribute observations.
Costs retain the report's API-equivalent estimate basis.

New benchmark attempts retain `taskClass` from the original task prompt, and new
conductor calls retain their actual `effort`, including fallbacks. Older reports
infer the class from `prompt`, when present, or the humanized `taskId`; a warning
identifies this heuristic. Older routed calls get effort from the matching fixed
`config.routing[role]` assignment. Unknown effort is skipped with a warning,
never guessed. Missing or invalid costs are errors; call usage and the report's
pricing table can supply a missing call cost. Ordinary attempts describe the
`implement` role; routed calls describe all three roles. Routed attempt totals
are not added to their call costs.

Implementation and planning success require the benchmark's hidden check to pass
and the call to have no error. Routed calls additionally require exit 0.
Implementation calls preceding the last fix round count as failures. Verification
success means the final verdict agrees with the hidden check: `SHIP` on passed
attempts and `BLOCK` on failed attempts. Self-reviews where the verifier and
implementer have the same agent/model identity are skipped.
Planning is credited using downstream benchmark success.
These are outcome associations, not isolated measurements of each role's quality.

The minimum sample count defaults to 3. Among options meeting that count, the
command finds the best success rate, keeps options within `--tolerance` (default
0.05, an absolute five percentage points), then sorts by total cost divided by
successes. Ties prefer higher success rate, more samples, then stable identity
order. Options with zero successes are never suggested. Each qualifying class
and role replaces that class/role preference list; other settings are preserved.
Custom learned agents are added to the planning inventory without changing
existing health/model restrictions. Verification preferences retain medium/high
effort, exclude Devin, and go through the existing independent-verifier rule.
Learning cannot disable that rule; an unsafe override is skipped by routing.

The command writes the suggested `.agenthead/routing.json` and a companion
`.agenthead/routing-learning.json` with counts, thresholds, report paths and a
configuration hash. Before replacing existing routing config, it copies the file
to `.agenthead/routing.json.bak`. Review the suggestion before running agents. `--dry-run`
prints it without creating directories or writing files. `--json` returns both
metrics and the suggested configuration. No initialized evidence store is needed;
configuration symlinks are refused.

`route explain` uses the same classifier and router as `route`, prints each
choice and fallbacks, then shows the learned rows for the selected task class
and their source reports. If configuration changed since learning, it labels the
evidence historical. Without learned evidence, it explains the configured/default
policy. Both commands accept the normal size/risk hints and `--json`.
