---
title: Claude Code integration
nav_order: 4
---

# Claude Code

`agenthead setup claude-code` makes AgentHead available in [Claude Code](https://code.claude.com/docs) for one project. It registers the `agenthead-mcp` server, adds a skill that tells Claude when to use the AgentHead tools, and, with `--hooks`, adds hooks that store Bash output as evidence and, when a task is set, keep Claude from stopping once while that task is not verified.

AgentHead runs locally and never calls a model. **No API key is needed to use AgentHead.** Claude Code works with a Claude Pro or Max subscription as well as an API account. Only the real-agent benchmark (`agenthead-bench --agent claude`) needs an API key; its fake agent works offline. You can also install the [Claude Code plugin](claude-code-plugin.md) from this repository's marketplace.

## Prerequisites

`agenthead` and `agenthead-mcp` must be on your `PATH`, for you and for Claude Code. From a checkout of this repository:

```sh
npm ci
npm run build
npm link --workspace packages/cli --workspace packages/mcp
```

## Set up

Run setup in the project root. The generated MCP configuration and hooks look upward from the session directory for the nearest `.agenthead` entry, checking the first directory with a `.git` entry and stopping there (including a worktree's `.git` file). Claude Code can start in a monorepo subdirectory after the project store exists. If no store is found, the MCP server creates one in its starting directory; run `agenthead init` at the project root first when starting Claude Code below it.

For MCP, exactly `.` or `./` starts this search, whether passed as the argument or through `AGENTHEAD_PROJECT`. All other relative and absolute roots stay pinned, even if their store is missing or the path equals the working directory (as in the configs `agenthead setup codex` and `generic` write); relative spellings such as `./.` and `../app` stay pinned even when they resolve to cwd. See the [MCP reference](../mcp.md).

```sh
agenthead setup claude-code           # the MCP server and the skill
agenthead setup claude-code --hooks   # also the hooks
```

It writes the integration files and adds `.agenthead/` to `.gitignore`:

- `.mcp.json` gets a project-scoped server named `agenthead`. Claude Code starts it in the session directory; `agenthead-mcp` searches upward from `.` for an existing store:

  ```json
  {
    "mcpServers": {
      "agenthead": { "command": "agenthead-mcp", "args": ["."] }
    }
  }
  ```

- `.claude/skills/agenthead/SKILL.md` is a skill that tells Claude when to call `pack`, `search`, `recover`, `ingest`, `definitions` and `references`, the ledger tools, the memory tools and the link tools.
- `.claude/settings.json` always merges `"permissions": {"allow": ["mcp__agenthead__*"]}`,
  preserving existing permissions and keeping a `.bak` of the original. With
  `--hooks`, it also gets three hooks:

  ```json
  {
    "hooks": {
      "PostToolUse": [
        {
          "matcher": "Bash",
          "hooks": [
            {
              "type": "command",
              "command": "agenthead hook post-tool",
              "timeout": 30
            }
          ]
        }
      ],
      "PostToolUseFailure": [
        {
          "matcher": "Bash",
          "hooks": [
            {
              "type": "command",
              "command": "agenthead hook post-tool",
              "timeout": 30
            }
          ]
        }
      ],
      "Stop": [
        {
          "hooks": [
            {
              "type": "command",
              "command": "agenthead hook stop",
              "timeout": 30
            }
          ]
        }
      ]
    }
  }
  ```

How it treats files that already exist:

- It merges. Other servers, hooks, settings and top-level keys stay as they are; AgentHead adds its own entries alongside them.
- It is idempotent. A second run reports every file as `unchanged` and writes nothing. A `agenthead` server that runs `agenthead-mcp` some other way counts as already set up and is left alone. So does an AgentHead hook: any hook whose command is `agenthead hook post-tool` or `agenthead hook stop`, with or without arguments such as `--task fix-42`, whoever wrote it.
- Before it first changes a file, it saves the original version as `<file>.bak`, with the same permissions. An existing backup is kept, including on upgrades and removal. Then it writes the new version to a temporary file and renames it into place, so Claude Code never reads half a file.
- It refuses, and writes nothing to any file, when a file is not valid JSON (comments included), when a file or key has the wrong type (such as `"hooks": []`), when `.mcp.json` already has a server named `agenthead` that does not run `agenthead-mcp`, and when a path it would write is a symbolic link or leaves the project.
- An unchanged skill from an earlier AgentHead version is upgraded automatically. A `SKILL.md` with local edits is left alone. Delete it and run setup again to get the current one.
- JSON files it changes are written with two-space indentation.

Commit `.mcp.json`, `.claude/skills/agenthead/SKILL.md` and `.claude/settings.json` to share the setup; everyone who uses it needs `agenthead` and `agenthead-mcp` on their `PATH`. Setup ignores `.agenthead/`; also ignore `.mcp.json.bak` and `.claude/*.bak`: the store holds this checkout's evidence, and the backups are local copies.

## Headless and CI

`claude -p` needs approved tools; registering an MCP server alone does not grant
tool permission. Setup merges `mcp__agenthead__*` into the project's
`.claude/settings.json` `permissions.allow`. Existing allow/deny entries and other
settings are preserved, and removal drops only this exact allow entry. Existing
deny rules still apply. Approve the project and server interactively first if
Claude Code requires it. For an explicit per-call tool approval:

```sh
claude -p "Use the agenthead MCP tools to pack context for: Explain the README" --allowedTools "mcp__agenthead__*" --output-format json
```

The conductor also calls `claude -p`; run project setup before using it. Tool
permissions do not replace project/server trust or login.

## Check it in Claude Code

1. In the project root, run `claude mcp list`. Until you approve the server, it shows:

   ```text
   agenthead: agenthead-mcp . - ⏸ Pending approval (run `claude` to approve)
   ```

2. Start `claude` in the project root and approve the `agenthead` server when Claude Code asks. If the folder is new to Claude Code, it first asks you to trust it.
3. Run `claude mcp list` again. It shows `agenthead: agenthead-mcp . - ✔ Connected`, and `.agenthead/` now exists: the server creates the store on its first start.
4. In Claude Code, run `/mcp`. `agenthead` is listed as connected, with its tools. Select it to see them: `search`, `recover`, `ingest`, `stats`, `pack`, `ledger_record`, `ledger_status`, `decision_add`, `decision_list`, `decision_show`, `task_add`, `task_list`, `task_update`, `links_citing`, `links_stale`, `definitions` and `references`. Claude sees them as `mcp__agenthead__search` and so on.
5. Run `/skills`. `agenthead` is listed among the project skills.
6. If you installed the hooks, ask Claude to run `echo agenthead-hook-check`. Then, in a terminal, `agenthead pack --task "agenthead hook check" --budget 200` prints that output as `tool_output` evidence.

To check the stop hook without a Claude session:

```sh
echo '{}' | AGENTHEAD_TASK=demo agenthead hook stop
```

It prints a `"decision":"block"` line whose reason says task `demo` is not verified.

## Language servers

`definitions` and `references` answer from name matches in the code graph unless `agenthead-mcp` runs with `AGENTHEAD_LSP=on`; then an installed language server for TypeScript, JavaScript or Python answers when it can. A language server can run code from the project, so this is off by default; turn it on only for projects you trust. Claude Code passes its environment to the server, so start it with:

```sh
AGENTHEAD_LSP=on claude
```

Setting `"env": { "AGENTHEAD_LSP": "on" }` on the `agenthead` entry in `.mcp.json` also works and applies to everyone who uses the file, but the entry is then no longer the one setup writes, so `--remove` leaves it.

## The hooks

### `agenthead hook post-tool`

Runs after each Bash command, whether it succeeded (`PostToolUse`) or failed (`PostToolUseFailure`). It stores the command's output as `tool_output` evidence, with the command and its exit code as the source, `executed` provenance, `claude-code` as the producer, and the current task, if any, as the task id. For a command that succeeded, the output is the `stdout` Claude Code reports, which holds the command's stdout and stderr together; Claude Code's own notes, such as a reset working directory, are not stored. For a failed command, it is what follows Claude Code's `Exit code N` line, which holds both streams and can include lines Claude Code adds. The store's secret filter runs before anything is written, on the output and on the command.

It stores output with a known exit code and skips incomplete output reported by Claude Code, so it stores nothing for other tools, for an interrupted, timed-out or backgrounded run, for image output, for empty output, for a run whose exit code Claude Code reinterpreted as success (such as `grep` with no match), for a failure Claude Code reports as timed out or killed, or for truncated output when the full text is unavailable. When Claude Code supplies `persistedOutputPath`, the hook reads up to 32 MiB from that regular file, including files outside the project, and filters secrets before storing it. For a larger file, it keeps only complete UTF-8 characters within that byte limit and appends `[AgentHead: persisted output truncated at 32 MiB]`. If the file is missing, unreadable or contains Claude Code's incomplete-output markers, the hook skips it rather than storing the preview. The hook checks truncation, timeout, killed-command, background and exit-code markers as well as optional response fields; those fields are not guaranteed by the hooks documentation. For skipped long output, use `agenthead ingest` on the complete output or have Claude record it with `ingest`.

The hook runs before Claude sees the result, which adds about a tenth of a second to each Bash command; it is not asynchronous, so the evidence is stored in order and before the session can end.

### `agenthead hook stop`

When a task is set, it runs the same check as `agenthead ledger status --task <id> --require`. If the task is not verified, it blocks Claude from stopping, once, and tells Claude why and to record its change and checks with `ledger_record`. If Claude is already continuing because of a stop hook, it lets Claude stop and shows you a warning that the task is still not verified, so a task that cannot be verified does not loop. The reason and the warning name failing checks and unverified claims by id only, because their text is stored content; `ledger_status` has the details.

Each turn that ends while the task is unverified costs one more turn, because the gate applies to every turn, including ones that only answer a question. Claude learns the task id from the reason; tell it the id at the start of the session so it records its work under that id from the first turn. Set a task only while you want the gate.

Without a task, it does nothing and exits 0.

The task comes from, in order:

1. `--task <id>` in the hook's command, such as `agenthead hook stop --task fix-42`.
2. The `AGENTHEAD_TASK` environment variable. Start Claude Code with `AGENTHEAD_TASK=fix-42 claude`, or set it for this checkout only in `.claude/settings.local.json`, which Claude Code applies to hooks:

   ```json
   { "env": { "AGENTHEAD_TASK": "fix-42" } }
   ```

Use the same task id when Claude records ledger entries.

### When a hook fails

A hook never blocks Claude Code because of its own failure. A missing store, unreadable input or a database error is a note on stderr (shown by `claude --debug`) and exit code 0. An unknown hook name or option exits 1, which Claude Code treats as a non-blocking error; a hook never exits 2, which Claude Code would read as a block. Error notes never quote the hook input.

Both hooks use `CLAUDE_PROJECT_DIR` as the start of the upward search, falling back to their working directory if it is unset or empty. Claude Code sets it to the session's starting directory, which can be a monorepo subdirectory; it does not pin the store there. The search checks the first directory with a `.git` entry and stops there, including for a worktree's `.git` file. A `cd` in a Bash command does not move the session directory. Hooks need an existing store: run `agenthead init` at the project root, or let the MCP server create it.

## Remove

```sh
agenthead setup claude-code --remove
```

This takes out the `agenthead` server if it is exactly the entry setup writes, the skill if it is unchanged, and hooks whose command exactly matches `agenthead hook post-tool` or `agenthead hook stop`, with or without `--hooks`. Extended commands such as `agenthead hook stop --task fix-42` are kept; remove them manually when no longer needed. A `agenthead` server written or edited by hand is left, and reported. Other entries stay. A file left holding nothing but AgentHead entries is deleted, along with any directory that is then empty. Every file it changes or deletes is backed up to `<file>.bak` first, except a file that holds exactly what setup would create. Existing backups are preserved. Running it again changes nothing. The evidence store in `.agenthead/` is not touched.

## Security notes

- Setup writes only inside the project and only through paths with no symbolic link in them, backups included. Backups keep the permissions of the file they copy.
- Setup does not approve the server. Claude Code asks before it starts a server from a project's `.mcp.json`.
- With the hooks installed, the output of every Bash command Claude runs is stored, after the secret filter, which is a best-effort pattern match. The path exclusions that refuse `agenthead ingest .env` do not apply to command output, so the output of `cat .env` is stored with only the filter in front of it. The hooks run no commands of their own.
- The stop hook's reason reaches Claude without the untrusted-data envelope that MCP results carry, so it holds only AgentHead's own text and ledger entry ids.
