import {
  executablePath,
  writeNodeExecutable,
  readStdin,
  canonicalPath,
  waitForExit,
} from "../../../test/helpers.js";
import { execFile } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  readdir,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  ClaudeAgentAdapter,
  CodexAgentAdapter,
  CommandAgentAdapter,
  CursorAgentAdapter,
  UNSANDBOXED_BASH_DENY,
} from "./adapters.js";
import { differenceUsage } from "./usage.js";
import { activeAgents } from "./processes.js";
import { FINAL_MESSAGE_BYTES } from "./output.js";

const exec = promisify(execFile);
let root: string;
let cwd: string;
let binary: string;
let env: NodeJS.ProcessEnv;
const claudeUsage = {
  input_tokens: 100,
  output_tokens: 12,
  cache_read_input_tokens: 20,
  cache_creation_input_tokens: 5,
};
const codexUsage = {
  input_tokens: 100,
  output_tokens: 12,
  cached_input_tokens: 20,
  reasoning_output_tokens: 4,
};
const truncationMarker = "\n[truncated at 256 KiB]";
const emit = (value: unknown) =>
  `console.log(${JSON.stringify(JSON.stringify(value))});`;
const record = `fs.writeFileSync(require('node:path').join(require('node:path').dirname(process.argv[1]), 'record.json'), JSON.stringify({ args: process.argv.slice(2), prompt: stdin, cwd: process.cwd(), env: process.env }));`;

async function fake(body: string): Promise<void> {
  writeNodeExecutable(
    binary,
    `const fs = require('node:fs');\n(async () => { ${readStdin}\n${body}\n})().catch(error => { console.error(error); process.exitCode = 1; });`,
  );
}
async function recordings() {
  return JSON.parse(await readFile(join(root, "record.json"), "utf8")) as {
    args: string[];
    prompt: string;
    cwd: string;
    env: NodeJS.ProcessEnv;
  };
}
async function git(...args: string[]) {
  return exec("git", args, { cwd, env });
}
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "conductor-adapters-"));
  cwd = join(root, "workspace");
  binary = executablePath(join(root, "fake agent"));
  await mkdir(cwd);
  const home = join(root, "home");
  const auth = join(home, ".codex");
  await mkdir(auth, { recursive: true });
  await writeFile(
    join(auth, "auth.json"),
    JSON.stringify({ tokens: { refresh_token: "offline-secret-value" } }),
  );
  env = {
    PATH: process.env.PATH,
    HOME: home,
    CODEX_HOME: auth,
    OPENAI_API_KEY: "key-from-parent",
    CUSTOM: "original",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
  };
  await git("init", "-q");
  await writeFile(join(cwd, "tracked.txt"), "original\n");
  await writeFile(join(cwd, "staged.txt"), "original\n");
  await git("add", ".");
  await git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=test@example.invalid",
    "commit",
    "-qm",
    "fixture",
  );
});
afterEach(async () => {
  expect(activeAgents.size).toBe(0);
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

describe("native adapters (fake binaries only)", () => {
  it("does not launch an agent when cancelled during its Git snapshot", async () => {
    await fake(record);
    const controller = new AbortController();
    const running = new CommandAgentAdapter({ command: [binary], env }).run({
      prompt: "task",
      cwd,
      signal: controller.signal,
    });
    // run() is awaiting its initial Git status; no agent has been spawned yet.
    controller.abort();
    expect(await running).toMatchObject({ exitCode: null, timedOut: false });
    await expect(recordings()).rejects.toMatchObject({ code: "ENOENT" });
  });

  it.each([4000, 20000, 300000])(
    "captures %i-character plans and reviews independently of diagnostic tails",
    async (size) => {
      for (const role of ["plan", "review"]) {
        const suffix = role === "review" ? "\nVERDICT: SHIP" : "";
        const text = "x".repeat(size - suffix.length) + suffix;
        for (const kind of ["claude", "codex", "cursor", "command"]) {
          const body =
            kind === "claude"
              ? emit({ type: "result", result: text, usage: claudeUsage })
              : kind === "codex"
                ? emit({
                    type: "item.completed",
                    item: { type: "agent_message", text },
                  }) + emit({ type: "turn.completed", usage: codexUsage })
                : `process.stdout.write(${JSON.stringify(text)});`;
          await fake(body);
          const adapter =
            kind === "command"
              ? new CommandAgentAdapter({ command: [binary], env })
              : kind === "claude"
                ? new ClaudeAgentAdapter({ binary, env })
                : kind === "codex"
                  ? new CodexAgentAdapter({ binary, env })
                  : new CursorAgentAdapter({ binary, env });
          const result = await adapter.run({ prompt: role, cwd });
          expect(result.exitCode).toBe(0);
          expect(result.finalMessage).toBe(
            size > FINAL_MESSAGE_BYTES
              ? text.slice(0, FINAL_MESSAGE_BYTES - truncationMarker.length) +
                  truncationMarker
              : text,
          );
          expect(Buffer.byteLength(result.stdoutTail)).toBeLessThanOrEqual(
            4096,
          );
        }
      }
    },
  );

  it("keeps the last Codex assistant message through later events and diagnostics", async () => {
    await fake(
      emit({
        type: "item.completed",
        item: { type: "agent_message", text: "first" },
      }) +
        emit({
          type: "item.completed",
          item: { type: "agent_message", text: "last" },
        }) +
        emit({ type: "turn.completed", usage: codexUsage }) +
        "console.log('diagnostics'.repeat(2000));",
    );
    expect(
      (
        await new CodexAgentAdapter({ binary, env }).run({
          prompt: "task",
          cwd,
        })
      ).finalMessage,
    ).toBe("last");
  });

  it.each(
    [ClaudeAgentAdapter, CodexAgentAdapter, CursorAgentAdapter].map(
      (Adapter) => ({ Adapter, name: Adapter.name }),
    ),
  )(
    "returns no assistant text for event-only output from $name",
    async ({ Adapter }) => {
      await fake(
        emit({ type: "result", usage: claudeUsage }) +
          emit({ type: "turn.completed", usage: codexUsage }),
      );
      expect(
        (await new Adapter({ binary, env }).run({ prompt: "task", cwd }))
          .finalMessage,
      ).toBe("");
    },
  );

  it("parses pretty-printed Claude JSON across stream chunks and caps UTF-8 text", async () => {
    const text = "🦊".repeat(70000) + "key-from-parent";
    await fake(
      `const text = ${JSON.stringify(JSON.stringify({ type: "result", result: text, usage: claudeUsage }, null, 2))}; const bytes = Buffer.from(text); for (let i = 0; i < bytes.length; i += 997) process.stdout.write(bytes.subarray(i, i + 997));`,
    );
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(Buffer.byteLength(result.finalMessage)).toBeLessThanOrEqual(
      FINAL_MESSAGE_BYTES,
    );
    expect(result.finalMessage).toBe(
      "🦊".repeat(
        Math.floor((FINAL_MESSAGE_BYTES - truncationMarker.length) / 4),
      ) + truncationMarker,
    );
  });

  it("keeps the UTF-8 truncation marker final through later stdout chunks", async () => {
    await fake(
      `process.stdout.write('🦊'.repeat(70000)); setTimeout(() => process.stdout.write('\\nVERDICT: SHIP'), 20);`,
    );
    const result = await new CommandAgentAdapter({
      command: [binary],
      env,
    }).run({
      prompt: "review",
      cwd,
    });
    expect(result.finalMessage).toBe(
      "🦊".repeat(
        Math.floor((FINAL_MESSAGE_BYTES - truncationMarker.length) / 4),
      ) + truncationMarker,
    );
    expect(Buffer.byteLength(result.finalMessage)).toBeLessThanOrEqual(
      FINAL_MESSAGE_BYTES,
    );
  });

  it("runs Claude headless with documented effort and normalizes cache usage", async () => {
    await fake(
      record +
        `fs.writeFileSync('tracked.txt', 'changed');` +
        emit({ type: "result", usage: claudeUsage }),
    );
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "--help is prompt text\n" + "x".repeat(140 * 1024),
      cwd,
      model: "test-model",
      effort: "high",
      env: { CUSTOM: "override" },
    });
    const call = await recordings();
    expect(call.args).toEqual([
      "-p",
      "--permission-mode",
      "acceptEdits",
      "--no-session-persistence",
      "--model",
      "test-model",
      "--output-format",
      "json",
      "--effort",
      "high",
    ]);
    expect(call.prompt).toBe(
      "--help is prompt text\n" + "x".repeat(140 * 1024),
    );
    expect(canonicalPath(call.cwd)).toBe(canonicalPath(await realpath(cwd)));
    expect(call.env.CUSTOM).toBe("override");
    expect(result).toMatchObject({
      exitCode: 0,
      changedFiles: ["tracked.txt"],
      timedOut: false,
      usage: {
        inputTokens: 125,
        outputTokens: 12,
        cachedTokens: 20,
        cacheWriteTokens: 5,
      },
    });
    expect(result.stderrTail).toBe("");
  });

  it("omits unspecified model and effort, accepts pretty JSON and preserves nonzero exits", async () => {
    await fake(
      record +
        `console.log(${JSON.stringify(JSON.stringify({ type: "result", usage: claudeUsage }, null, 2))}); process.exitCode = 7;`,
    );
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect((await recordings()).args).toEqual([
      "-p",
      "--permission-mode",
      "acceptEdits",
      "--no-session-persistence",
      "--output-format",
      "json",
    ]);
    expect(result.exitCode).toBe(7);
    expect(result.usage?.inputTokens).toBe(125);
  });

  it("runs Codex with real user config, stdin and cumulative usage, redacting refreshed auth", async () => {
    const source = join(env.CODEX_HOME!, "auth.json");
    await chmod(source, 0o640);
    await writeFile(
      join(env.CODEX_HOME!, "config.toml"),
      'model = "personal-model"\n[mcp_servers.personal]\ncommand = "personal-mcp"\n',
    );
    await fake(
      record +
        `
      fs.writeFileSync('home-files.json', JSON.stringify(fs.readdirSync(process.env.CODEX_HOME)));
      fs.writeFileSync(process.env.CODEX_HOME + '/auth.json', JSON.stringify({tokens:{refresh_token:'rotated-login-secret'}}));
      process.stderr.write('offline-secret-value rotated-login-secret key-from-parent\\n');
      console.log('not json'); console.log('null');
    ` +
        emit({ type: "turn.completed", usage: codexUsage }) +
        emit({ type: "turn.completed", usage: codexUsage }) +
        `process.exitCode = 3;`,
    );
    const result = await new CodexAgentAdapter({ binary, env }).run({
      prompt: "test prompt",
      cwd,
      model: "test-model",
      effort: "medium",
    });
    const call = await recordings();
    expect(call.args).toEqual([
      "exec",
      "--json",
      "--ephemeral",
      "--skip-git-repo-check",
      "-s",
      "workspace-write",
      "-m",
      "test-model",
      "-c",
      "model_reasoning_effort=medium",
      "-",
    ]);
    expect(call.prompt).toBe("test prompt");
    expect(call.env.CODEX_HOME).toBe(env.CODEX_HOME);
    expect(call.env.OPENAI_API_KEY).toBe(env.OPENAI_API_KEY);
    expect(
      JSON.parse(await readFile(join(cwd, "home-files.json"), "utf8")),
    ).toEqual(["auth.json", "config.toml"]);
    expect(
      JSON.parse(await readFile(source, "utf8")).tokens.refresh_token,
    ).toBe("rotated-login-secret");
    expect((await stat(source)).mode & 0o777).toBe(
      process.platform === "win32" ? 0o666 : 0o640,
    );
    expect(await readdir(env.CODEX_HOME!)).toEqual([
      "auth.json",
      "config.toml",
    ]);
    expect(result).toMatchObject({
      exitCode: 3,
      usage: {
        inputTokens: 200,
        outputTokens: 24,
        cachedTokens: 40,
        cacheWriteTokens: 0,
        reasoningTokens: 8,
      },
    });
    expect(result.stderrTail).not.toMatch(
      /offline-secret-value|rotated-login-secret|key-from-parent/,
    );
  });

  it("runs Codex without requiring file-backed credentials or setting CODEX_HOME", async () => {
    await rm(join(env.CODEX_HOME!, "auth.json"));
    await writeFile(
      join(env.CODEX_HOME!, "config.toml"),
      'cli_auth_credentials_store = "keyring"\n',
    );
    delete env.CODEX_HOME;
    await fake(record);
    const result = await new CodexAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderrTail).toBe("");
    expect((await recordings()).env.CODEX_HOME).toBeUndefined();
    expect((await recordings()).env.HOME).toBe(env.HOME);
  });

  it("runs cursor-agent headless and leaves missing usage unknown", async () => {
    await fake(record + emit({ type: "result", result: "done" }));
    const result = await new CursorAgentAdapter({ binary, env }).run({
      prompt: "cursor task",
      cwd,
      model: "cursor-model",
      effort: "high",
    });
    expect((await recordings()).args).toEqual([
      "-p",
      "--force",
      "--model",
      "cursor-model",
      "--output-format",
      "json",
    ]);
    expect((await recordings()).prompt).toBe("cursor task");
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(result.usage).toBeUndefined();
  });

  const verifySettings = JSON.stringify({
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      filesystem: { disabled: false },
      network: { allowedDomains: [], strictAllowlist: true },
    },
  });
  const sandboxStatus = {
    statusVersion: 3,
    supported: true,
    enabled: true,
    unavailableReason: null,
    strictMode: true,
    filesystemPolicy: "strict",
    autoAllowBashIfSandboxed: true,
  };

  it("uses exact sandboxed Claude verifier argv after confirming the effective policy", async () => {
    await fake(`
      if (process.argv.at(-1) === 'status') {
        fs.writeFileSync(require('node:path').join(require('node:path').dirname(process.argv[1]), 'probe.json'), JSON.stringify(process.argv.slice(2)));
        ${emit(sandboxStatus)}
        process.exit(0);
      }
      ${record}
      ${emit({ type: "result", result: "VERDICT: BLOCK" })}
    `);
    await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "Run project checks",
      cwd,
      permissions: "workspace-write",
      allowBash: true,
      model: "reviewer",
      effort: "high",
    });
    expect(
      JSON.parse(await readFile(join(root, "probe.json"), "utf8")),
    ).toEqual([
      "--setting-sources",
      "",
      "--settings",
      verifySettings,
      "sandbox",
      "status",
    ]);
    expect((await recordings()).args).toEqual([
      "-p",
      "--permission-mode",
      "acceptEdits",
      "--no-session-persistence",
      "--setting-sources",
      "",
      "--settings",
      verifySettings,
      "--model",
      "reviewer",
      "--output-format",
      "json",
      "--effort",
      "high",
    ]);
  });

  it("runs the Claude verifier unsandboxed, with Bash pre-approved and no status probe, when asked", async () => {
    await fake(`
      if (process.argv.at(-1) === 'status') {
        fs.writeFileSync(require('node:path').join(require('node:path').dirname(process.argv[1]), 'probe.json'), 'probed');
        process.exit(1);
      }
      ${record}
      ${emit({ type: "result", result: "VERDICT: BLOCK" })}
    `);
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "Run project checks",
      cwd,
      permissions: "workspace-write",
      allowBash: true,
      verifierSandbox: "off",
      model: "reviewer",
    });
    await expect(readFile(join(root, "probe.json"), "utf8")).rejects.toThrow();
    expect((await recordings()).args).toEqual([
      "-p",
      "--permission-mode",
      "acceptEdits",
      "--no-session-persistence",
      "--setting-sources",
      "",
      "--settings",
      JSON.stringify({
        sandbox: { enabled: false },
        permissions: { deny: UNSANDBOXED_BASH_DENY },
      }),
      "--allowedTools",
      "Bash",
      "--model",
      "reviewer",
      "--output-format",
      "json",
    ]);
    expect(result.stderrTail).toContain("sandbox is off");
  });

  it("with the sandbox off, approves only the allowed Bash patterns and denies network tools by name", async () => {
    await fake(record + emit({ type: "result", result: "ok" }));
    const adapter = new ClaudeAgentAdapter({ binary, env });
    const args = adapter.args({
      prompt: "x",
      cwd,
      permissions: "workspace-write",
      allowBash: true,
      verifierSandbox: "off",
      bashAllow: ["/ci/exec/run-in-image *"],
    });
    // One Bash(...) token per rule; the prefix rule syntax Claude Code documents.
    const allowed = args.slice(args.indexOf("--allowedTools") + 1);
    expect(allowed.slice(0, 1)).toEqual(["Bash(/ci/exec/run-in-image *)"]);
    expect(allowed[1]).toMatch(/^--/);
    expect(args).not.toContain("Bash");
    const settings = JSON.parse(args[args.indexOf("--settings") + 1]!);
    expect(settings.sandbox).toEqual({ enabled: false });
    for (const command of ["curl", "wget", "pip", "docker", "git fetch"])
      expect(settings.permissions.deny).toContain(`Bash(${command} *)`);
    // An empty list approves no command at all: only built-in read-only ones run.
    const none = adapter.args({
      prompt: "x",
      cwd,
      allowBash: true,
      verifierSandbox: "off",
      bashAllow: [],
    });
    expect(none).not.toContain("--allowedTools");
    expect(none).toContain("--settings");
    // bashAllow means nothing with the sandbox on.
    expect(
      adapter.args({
        prompt: "x",
        cwd,
        allowBash: true,
        bashAllow: ["x *"],
      }),
    ).not.toContain("--allowedTools");
  });

  it("keeps the sandbox on unless verifierSandbox is off, and never opens Bash for the planner or without allowBash", async () => {
    await fake(`
      if (process.argv.at(-1) === 'status') { ${emit(sandboxStatus)} process.exit(0); }
      ${record}
      ${emit({ type: "result", result: "ok" })}
    `);
    const adapter = new ClaudeAgentAdapter({ binary, env });
    expect(
      adapter.args({
        prompt: "x",
        cwd,
        allowBash: true,
        verifierSandbox: "on",
      }),
    ).toContain(verifySettings);
    for (const options of [
      { role: "plan" as const, allowBash: true },
      { allowBash: false },
      { allowBash: true, permissions: "read-only" as const },
    ])
      expect(
        adapter.args({
          prompt: "x",
          cwd,
          verifierSandbox: "off",
          ...options,
        }),
      ).not.toContain("--allowedTools");
  });

  it.each([
    null,
    { ...sandboxStatus, statusVersion: 2 },
    { ...sandboxStatus, supported: false },
    { ...sandboxStatus, enabled: false },
    { ...sandboxStatus, unavailableReason: "missing backend" },
    { ...sandboxStatus, strictMode: false },
    { ...sandboxStatus, filesystemPolicy: "relaxed" },
    { ...sandboxStatus, autoAllowBashIfSandboxed: false },
    "malformed output",
    "unsupported command",
  ])(
    "denies Bash and uses read-only Claude verification when sandbox confirmation fails: %j",
    async (status) => {
      await fake(`
      if (process.argv.at(-1) === 'status') {
        ${status === "unsupported command" ? "process.exit(1);" : emit(status)}
        process.exit(0);
      }
      ${record}
    `);
      const result = await new ClaudeAgentAdapter({ binary, env }).run({
        prompt: "review",
        cwd,
        permissions: "workspace-write",
        allowBash: true,
      });
      expect((await recordings()).args).toEqual([
        "-p",
        "--permission-mode",
        "plan",
        "--no-session-persistence",
        "--output-format",
        "json",
        "--disallowedTools",
        "Bash",
      ]);
      expect(result.stderrTail).toContain("sandbox could not be confirmed");
    },
  );

  it("substitutes generic argument templates without a shell, even when named codex", async () => {
    await fake(record + emit({ type: "result", usage: claudeUsage }));
    const prompt = "$(touch escaped); --help `false`";
    const result = await new CommandAgentAdapter({
      command: [binary, "{model}", "--task={prompt}", "{cwd}", "{effort}"],
      env,
      name: "codex",
    }).run({ prompt, cwd, model: "model with spaces", effort: "low" });
    expect((await recordings()).args).toEqual([
      "model with spaces",
      `--task=${prompt}`,
      cwd,
      "low",
    ]);
    expect((await recordings()).prompt).toBe(prompt);
    expect((await recordings()).env.CODEX_HOME).toBe(env.CODEX_HOME);
    expect(result.usage?.inputTokens).toBe(125);
    await expect(stat(join(cwd, "escaped"))).rejects.toThrow();
  });

  it.each(
    (
      [
        [
          ClaudeAgentAdapter,
          [
            "-p",
            "--permission-mode",
            "plan",
            "--no-session-persistence",
            "--output-format",
            "json",
          ],
        ],
        [
          CodexAgentAdapter,
          [
            "exec",
            "--json",
            "--ephemeral",
            "--skip-git-repo-check",
            "-s",
            "read-only",
            "-",
          ],
        ],
        [CursorAgentAdapter, ["-p", "--output-format", "json"]],
      ] as const
    ).map(([Adapter, args]) => ({ Adapter, args, name: Adapter.name })),
  )("maps read-only permissions for $name", async ({ Adapter, args }) => {
    await fake(record);
    await new Adapter({ binary, env }).run({
      prompt: "review",
      cwd,
      permissions: "read-only",
    });
    expect((await recordings()).args).toEqual(args);
  });

  it.each([undefined, "workspace-write", "read-only"] as const)(
    "enforces read-only plan argv even with permissions %s and Bash requested",
    async (permissions) => {
      await fake(record);
      for (const Adapter of [ClaudeAgentAdapter, CodexAgentAdapter]) {
        const result = await new Adapter({ binary, env }).run({
          prompt: "Plan the task",
          role: "plan",
          cwd,
          permissions,
          allowBash: true,
        });
        expect(result.exitCode).toBe(0);
        expect(result.stderrTail).toBe("");
        expect((await recordings()).args).toEqual(
          Adapter === ClaudeAgentAdapter
            ? [
                "-p",
                "--permission-mode",
                "plan",
                "--no-session-persistence",
                "--disallowedTools",
                "Edit,Write,NotebookEdit,Bash",
                "--output-format",
                "json",
              ]
            : [
                "exec",
                "--json",
                "--ephemeral",
                "--skip-git-repo-check",
                "-s",
                "read-only",
                "-",
              ],
        );
      }
    },
  );

  // Win32 filenames cannot contain control characters, including a newline.
  describe.each([" ", "\n"])(
    "Git status with separator %j in filenames",
    (separator) => {
      it.skipIf(process.platform === "win32" && separator === "\n")(
        "reports status changes and new untracked files, excluding untouched dirty paths",
        async () => {
          const path = `line${separator}break.txt`;
          const newPath = `new/line${separator}break.txt`;
          await writeFile(join(cwd, path), "original");
          await git("add", path);
          await git(
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.invalid",
            "commit",
            "-qm",
            "path fixture",
          );
          await writeFile(join(cwd, "staged.txt"), "staged");
          await git("add", "staged.txt");
          await writeFile(join(cwd, path), "dirty before run");
          await writeFile(join(cwd, "old-untracked.txt"), "already here");
          await fake(`
      fs.writeFileSync('tracked.txt', 'changed');
      fs.writeFileSync('staged.txt', 'also unstaged');
      fs.mkdirSync('new');
      fs.writeFileSync('new/untracked.txt', 'new');
      fs.writeFileSync(${JSON.stringify(newPath)}, 'new');
    `);
          const result = await new CommandAgentAdapter({
            command: [binary],
            env,
          }).run({ prompt: "task", cwd });
          expect(result.changedFiles).toEqual([
            newPath,
            "new/untracked.txt",
            "staged.txt",
            "tracked.txt",
          ]);
        },
      );
    },
  );

  it("reports paths that become clean or disappear and parses rename sources", async () => {
    await writeFile(join(cwd, "tracked.txt"), "dirty");
    await git("mv", "staged.txt", "old name.txt");
    await fake(`
      const {execFileSync} = require('node:child_process');
      execFileSync('git', ['restore', 'tracked.txt']);
      execFileSync('git', ['mv', 'old name.txt', 'new name.txt']);
    `);
    const result = await new CommandAgentAdapter({
      command: [binary],
      env,
    }).run({ prompt: "task", cwd });
    expect(result.changedFiles).toEqual([
      "new name.txt",
      "old name.txt",
      "tracked.txt",
    ]);
  });

  describe.each(["new name.txt", "new\nname.txt"])(
    "staged rename to %j",
    (destination) => {
      // Newline names are valid on POSIX but unsupported by the Win32 filesystem.
      it.skipIf(process.platform === "win32" && destination.includes("\n"))(
        "reports both paths of a new staged rename",
        async () => {
          await fake(
            `require('node:child_process').execFileSync('git', ['mv', 'tracked.txt', ${JSON.stringify(destination)}]);`,
          );
          const result = await new CommandAgentAdapter({
            command: [binary],
            env,
          }).run({ prompt: "task", cwd });
          expect(result.changedFiles).toEqual(
            [destination, "tracked.txt"].sort(),
          );
        },
      );
    },
  );

  it("reports paths relative to a repository subdirectory and ignores its siblings", async () => {
    const subdirectory = join(cwd, "sub dir");
    await mkdir(subdirectory);
    await fake(
      `fs.writeFileSync('local.txt', 'new'); fs.writeFileSync('../tracked.txt', 'outside cwd');`,
    );
    const result = await new CommandAgentAdapter({
      command: [binary],
      env,
    }).run({ prompt: "task", cwd: subdirectory });
    expect(result.changedFiles).toEqual(["local.txt"]);
  });

  it("handles an unborn repository, a non-git cwd and a missing binary", async () => {
    await rm(join(cwd, ".git"), { recursive: true });
    await fake(record + `fs.writeFileSync('created.txt', 'new');`);
    const adapter = new CommandAgentAdapter({ command: [binary], env });
    const nonGit = await adapter.run({ prompt: "task", cwd });
    expect(nonGit.changedFiles).toEqual([]);
    expect(nonGit.stderrTail).toContain("non-Git cwd");
    await git("init", "-q");
    await git("add", "tracked.txt");
    await fake(`
      const {execFileSync} = require('node:child_process');
      fs.writeFileSync('staged.txt', 'changed');
      execFileSync('git', ['add', 'staged.txt']);
      fs.writeFileSync('new.txt', 'new');
    `);
    expect((await adapter.run({ prompt: "task", cwd })).changedFiles).toEqual([
      "new.txt",
      "staged.txt",
    ]);
    const missing = await new CursorAgentAdapter({
      binary: join(root, "missing"),
      env,
    }).run({ prompt: "task", cwd });
    expect(missing.exitCode).toBeNull();
    expect(missing.changedFiles).toEqual([]);
    expect(missing.stderrTail).toContain("Cannot start agent binary");
  });

  it("does not redact short or obvious non-secret environment values", async () => {
    Object.assign(env, {
      TOKENIZERS_PARALLELISM: "1",
      SHORT_TOKEN: "seven77",
      BOOLEAN_TOKEN: "false",
      TRUE_TOKEN: "true",
      NUMERIC_TOKEN: "1234567890",
      SECRET_PATH: "/some/long/path",
      TOKEN_DIRECTORY: "./relative/path",
      KEY_FILE: "C:\\some\\long\\path",
      SECRET_VALUE: "eight888",
    });
    await fake(
      `console.log('1 seven77 true false 1234567890 /some/long/path ./relative/path C:\\\\some\\\\long\\\\path eight888');`,
    );
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(result.stdoutTail).toBe(
      "1 seven77 true false 1234567890 /some/long/path ./relative/path C:\\some\\long\\path [REDACTED]\n",
    );
  });

  it("scrubs both output streams, caps byte tails and drops a partial first line", async () => {
    await fake(`
      process.stdout.write('offline-start\\n' + 'x'.repeat(9000) + 'key-from-parent\\nlast line key-from-parent\\n');
      process.stderr.write('password=unlisted-secret-value\\nAuthorization: Bearer unknown-token-value\\n');
    `);
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(Buffer.byteLength(result.stdoutTail)).toBeLessThanOrEqual(4096);
    expect(result.stdoutTail).toContain("last line [REDACTED]");
    expect(result.stdoutTail).not.toContain("key-from-parent");
    expect(result.stderrTail).not.toMatch(
      /unlisted-secret-value|unknown-token-value/,
    );
  });

  it("keeps early reported usage when tails roll over and ignores invalid counts", async () => {
    await fake(
      emit({ type: "turn.completed", usage: codexUsage }) +
        emit({
          type: "turn.completed",
          usage: { ...codexUsage, cached_input_tokens: 999 },
        }) +
        emit({
          type: "turn.completed",
          usage: { ...codexUsage, output_tokens: -1 },
        }) +
        `console.log('x'.repeat(20000));`,
    );
    const result = await new CodexAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(result.usage?.inputTokens).toBe(100);
    expect(result.stdoutTail).not.toContain("turn.completed");
    expect(result.finalMessage).toBe("");
  });

  it.each([20, 300000])(
    "extracts %i-character Cursor JSON results before truncation",
    async (size) => {
      const text = "x".repeat(size);
      const output = JSON.stringify({ type: "result", result: text });
      await fake(`process.stdout.write(${JSON.stringify(output)});`);
      expect(
        (
          await new CursorAgentAdapter({ binary, env }).run({
            prompt: "task",
            cwd,
          })
        ).finalMessage,
      ).toBe(
        size > FINAL_MESSAGE_BYTES
          ? text.slice(0, FINAL_MESSAGE_BYTES - truncationMarker.length) +
              truncationMarker
          : text,
      );
    },
  );

  it("fails closed for generic event-only output", async () => {
    await fake(emit({ type: "result", usage: claudeUsage }));
    expect(
      (
        await new CommandAgentAdapter({ command: [binary], env }).run({
          prompt: "task",
          cwd,
        })
      ).finalMessage,
    ).toBe("");
  });

  it("scrubs known credentials from the final message", async () => {
    await fake(
      emit({
        type: "result",
        result: "key-from-parent password=unlisted-secret-value",
      }),
    );
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(result.finalMessage).not.toMatch(
      /key-from-parent|unlisted-secret-value/,
    );
    expect(result.finalMessage).toContain("[REDACTED]");
  });

  it("kills the process group on timeout and preserves usage already reported", async () => {
    await fake(
      emit({ type: "turn.completed", usage: codexUsage }) +
        `
      const {spawn} = require('node:child_process');
      const child = spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"], {stdio:'ignore'});
      fs.writeFileSync('pid', String(child.pid));
      process.on('SIGTERM', () => {});
      setInterval(() => {}, 1000);
    `,
    );
    const result = await new CodexAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
      timeoutMs: 1000,
    });
    expect(result).toMatchObject({
      exitCode: null,
      timedOut: true,
      usage: { inputTokens: 100 },
    });
    await waitForExit([Number(await readFile(join(cwd, "pid"), "utf8"))]);
  }, 10_000);

  it("reports Claude's turn count", async () => {
    await fake(emit({ type: "result", usage: claudeUsage, num_turns: 9 }));
    const result = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(result.turns).toBe(9);
    await fake(emit({ type: "result", usage: claudeUsage, num_turns: -1 }));
    expect(
      (await new ClaudeAgentAdapter({ binary, env }).run({ prompt: "t", cwd }))
        .turns,
    ).toBeUndefined();
  });

  describe("Codex session log", () => {
    // What Codex writes under CODEX_HOME/sessions: running totals per response.
    const rollout = (...totals: object[]) =>
      `const dir = require('node:path').join(process.env.CODEX_HOME, 'sessions', '2026', '12', '07');
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(require('node:path').join(dir, 'rollout-test.jsonl'), ${JSON.stringify(
        [
          JSON.stringify({ type: "session_meta", payload: {} }),
          ...totals.map((total) =>
            JSON.stringify({
              type: "event_msg",
              payload: {
                type: "token_count",
                info: { total_token_usage: total },
              },
            }),
          ),
          "not json at all",
        ].join("\n"),
      )});`;
    const hang = `process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);`;
    const logged = {
      input_tokens: 5000,
      cached_input_tokens: 3000,
      cache_write_input_tokens: 0,
      output_tokens: 300,
      reasoning_output_tokens: 100,
    };

    it("keeps the session log, so a call cut off by its timeout still has usage", async () => {
      await fake(
        record +
          rollout({ ...logged, input_tokens: 10, output_tokens: 1 }, logged) +
          hang,
      );
      const result = await new CodexAgentAdapter({ binary, env }).run({
        prompt: "task",
        cwd,
        timeoutMs: 1000,
        recordSession: true,
      });
      expect((await recordings()).args).not.toContain("--ephemeral");
      expect(result).toMatchObject({
        timedOut: true,
        usageSource: "session-log",
        usage: {
          inputTokens: 5000,
          cachedTokens: 3000,
          cacheWriteTokens: 0,
          outputTokens: 300,
          reasoningTokens: 100,
        },
      });
    }, 10_000);

    it("leaves a call that reported its usage as reported, unless the log holds more", async () => {
      await fake(
        emit({ type: "turn.completed", usage: codexUsage }) + rollout(logged),
      );
      const bigger = await new CodexAgentAdapter({ binary, env }).run({
        prompt: "task",
        cwd,
        recordSession: true,
      });
      // Not timed out, and usage was reported: the log is not consulted.
      expect(bigger.usageSource).toBeUndefined();
      expect(bigger.usage?.inputTokens).toBe(100);
      await fake(
        emit({ type: "turn.completed", usage: codexUsage }) +
          rollout(logged) +
          hang,
      );
      const timedOut = await new CodexAgentAdapter({ binary, env }).run({
        prompt: "task",
        cwd,
        timeoutMs: 1000,
        recordSession: true,
      });
      expect(timedOut.usageSource).toBe("session-log");
      expect(timedOut.usage?.inputTokens).toBe(5000);
      await fake(
        emit({
          type: "turn.completed",
          usage: { ...codexUsage, input_tokens: 90_000 },
        }) +
          rollout(logged) +
          hang,
      );
      const reportedMore = await new CodexAgentAdapter({ binary, env }).run({
        prompt: "task",
        cwd,
        timeoutMs: 1000,
        recordSession: true,
      });
      expect(reportedMore.usageSource).toBeUndefined();
      expect(reportedMore.usage?.inputTokens).toBe(90_000);
    }, 20_000);

    it("stays ephemeral and ignores logs unless asked", async () => {
      await fake(record + rollout(logged) + hang);
      const result = await new CodexAgentAdapter({ binary, env }).run({
        prompt: "task",
        cwd,
        timeoutMs: 1000,
      });
      expect((await recordings()).args).toContain("--ephemeral");
      expect(result.usage).toBeUndefined();
      expect(result.usageSource).toBeUndefined();
    }, 10_000);

    it("ignores a log whose counts do not add up", async () => {
      await fake(rollout({ ...logged, cached_input_tokens: 6000 }) + hang);
      const result = await new CodexAgentAdapter({ binary, env }).run({
        prompt: "task",
        cwd,
        timeoutMs: 1000,
        recordSession: true,
      });
      expect(result.usage).toBeUndefined();
    }, 10_000);
  });

  it("handles early stdin closure and rejects invalid deadlines", async () => {
    await fake("process.exit(5);");
    const adapter = new ClaudeAgentAdapter({ binary, env });
    expect(
      (await adapter.run({ prompt: "x".repeat(500_000), cwd })).exitCode,
    ).toBe(5);
    for (const timeoutMs of [0, -1, NaN, Infinity, 2 ** 31])
      await expect(
        adapter.run({ prompt: "task", cwd, timeoutMs }),
      ).rejects.toThrow("timeoutMs");
  });
});

it("never emits a bare Bash allow for any Claude permission or verification option", () => {
  const adapter = new ClaudeAgentAdapter();
  const base = { prompt: "Run project checks", cwd: "/tmp" };
  for (const permissions of [
    undefined,
    "read-only",
    "workspace-write",
  ] as const)
    for (const allowBash of [undefined, false, true]) {
      const args = adapter.args({ ...base, permissions, allowBash });
      expect(args).not.toContain("--allowedTools");
      expect(args).not.toContain("--allowed-tools");
      expect(args).not.toContain("Bash");
      expect(args.includes("--settings")).toBe(
        allowBash === true && permissions !== "read-only",
      );
    }
});

it.each([ClaudeAgentAdapter, CodexAgentAdapter, CursorAgentAdapter])(
  "strips unrelated provider keys from %s child environments, including overrides",
  async (Adapter) => {
    await fake(record);
    env.DEVIN_API_KEY = "parent-devin-secret";
    env.CURSOR_API_KEY = "parent-cursor-secret";
    await new Adapter({ binary, env }).run({
      cwd,
      prompt: "task",
      env: {
        DEVIN_API_KEY: "override-devin-secret",
        CURSOR_API_KEY: "override-cursor-secret",
      },
    });
    const child = (await recordings()).env;
    expect(child.DEVIN_API_KEY).toBeUndefined();
    expect(child.CURSOR_API_KEY).toBe(
      Adapter === CursorAgentAdapter ? "override-cursor-secret" : undefined,
    );
    expect(env.DEVIN_API_KEY).toBe("parent-devin-secret");
  },
);

describe("Claude session resume (fake binary only)", () => {
  const result = (extra: Record<string, unknown> = {}) =>
    emit({
      type: "result",
      session_id: "sess-1",
      total_cost_usd: 0.5,
      usage: claudeUsage,
      ...extra,
    });

  it("keeps the session on request and returns its handle with what the CLI reported", async () => {
    await fake(record + result());
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
      keepSession: true,
    });
    const args = (await recordings()).args;
    expect(args).not.toContain("--no-session-persistence");
    expect(args).not.toContain("--resume");
    expect(out.session).toEqual({
      id: "sess-1",
      usage: {
        inputTokens: 125,
        outputTokens: 12,
        cachedTokens: 20,
        cacheWriteTokens: 5,
      },
      costUsd: 0.5,
    });
    expect(out.resumed).toBeUndefined();
    expect(out.usageDifferenced).toBeUndefined();
  });

  it("is non-persistent and returns no session unless asked, as before", async () => {
    await fake(record + result());
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect((await recordings()).args).toContain("--no-session-persistence");
    expect(out.session).toBeUndefined();
  });

  it("resumes by exact id, never --last, and bills only what the call added", async () => {
    // The CLI reports the whole conversation: the earlier 125 + 12 and this call's own.
    await fake(
      record +
        result({
          total_cost_usd: 0.8,
          usage: {
            input_tokens: 130,
            output_tokens: 40,
            cache_read_input_tokens: 220,
            cache_creation_input_tokens: 30,
          },
          modelUsage: {
            "claude-sonnet-5-5": {
              inputTokens: 130,
              outputTokens: 40,
              cacheReadInputTokens: 220,
              cacheCreationInputTokens: 30,
            },
          },
        }),
    );
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "feedback only",
      cwd,
      resume: {
        id: "sess-1",
        usage: {
          inputTokens: 125,
          outputTokens: 12,
          cachedTokens: 20,
          cacheWriteTokens: 5,
        },
        costUsd: 0.5,
      },
    });
    const call = await recordings();
    expect(call.args).toContain("--resume");
    expect(call.args[call.args.indexOf("--resume") + 1]).toBe("sess-1");
    expect(call.args).not.toContain("--continue");
    expect(call.args).not.toContain("--no-session-persistence");
    expect(call.prompt).toBe("feedback only");
    expect(out.resumed).toBe(true);
    expect(out.usageDifferenced).toBe(true);
    // modelUsage's session total equals the report, so the subtraction is corroborated.
    expect(out.usageLowerBound).toBeUndefined();
    expect(out.usage).toEqual({
      inputTokens: 380 - 125,
      outputTokens: 28,
      cachedTokens: 200,
      cacheWriteTokens: 25,
    });
    // The next resume subtracts this report, not the difference.
    expect(out.session).toMatchObject({
      id: "sess-1",
      costUsd: 0.8,
      usage: { inputTokens: 380, outputTokens: 40 },
    });
  });

  const perModel = (
    input: number,
    output: number,
    read: number,
    write: number,
  ) => ({
    "claude-sonnet-5-5": {
      inputTokens: input,
      outputTokens: output,
      cacheReadInputTokens: read,
      cacheCreationInputTokens: write,
      costUSD: 1,
    },
  });
  const earlier = {
    id: "sess-1",
    usage: {
      inputTokens: 125,
      outputTokens: 12,
      cachedTokens: 20,
      cacheWriteTokens: 5,
    },
    costUsd: 0.5,
  };
  // 130 + 220 + 30 input, 40 output, 220 read, 30 write: the whole conversation.
  const conversation = {
    input_tokens: 130,
    output_tokens: 40,
    cache_read_input_tokens: 220,
    cache_creation_input_tokens: 30,
  };

  it("trusts the difference without a lower-bound mark when modelUsage shows the report is the whole conversation, even with no cost", async () => {
    await fake(
      record +
        emit({
          type: "result",
          session_id: "sess-1",
          usage: conversation,
          modelUsage: perModel(130, 40, 220, 30),
        }),
    );
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "x",
      cwd,
      resume: earlier,
    });
    expect(out.usageDifferenced).toBe(true);
    expect(out.usageLowerBound).toBeUndefined();
    expect(out.usage?.inputTokens).toBe(380 - 125);
  });

  it("does not subtract when modelUsage shows the report is this call's own", async () => {
    // The session total is this call's usage plus the earlier report.
    await fake(
      record +
        emit({
          type: "result",
          session_id: "sess-1",
          total_cost_usd: 0.8,
          usage: conversation,
          modelUsage: perModel(130 + 100, 40 + 12, 220 + 20, 30 + 5),
        }),
    );
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "x",
      cwd,
      resume: earlier,
    });
    expect(out.usageDifferenced).toBeUndefined();
    expect(out.usageLowerBound).toBeUndefined();
    expect(out.usage).toEqual({
      inputTokens: 380,
      outputTokens: 40,
      cachedTokens: 220,
      cacheWriteTokens: 30,
    });
  });

  it("marks the difference a lower bound when the cost rose but modelUsage settles nothing", async () => {
    await fake(
      record +
        result({
          total_cost_usd: 0.8,
          usage: conversation,
          modelUsage: perModel(1, 1, 1, 1),
        }),
    );
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "x",
      cwd,
      resume: earlier,
    });
    expect(out.usageDifferenced).toBe(true);
    expect(out.usageLowerBound).toBe(true);
  });

  it("does not confirm a resume when the CLI answers with another session", async () => {
    await fake(record + result({ session_id: "other-session" }));
    const out = await new ClaudeAgentAdapter({ binary, env }).run({
      prompt: "x",
      cwd,
      resume: { id: "sess-1" },
    });
    expect(out.resumed).toBe(false);
  });

  it("refuses an id that could be read as an option", async () => {
    await fake(record + result());
    await expect(
      new ClaudeAgentAdapter({ binary, env }).run({
        prompt: "x",
        cwd,
        resume: { id: "--last" },
      }),
    ).rejects.toThrow("Invalid session id");
  });

  it("does not offer resume for Codex, Cursor or a command adapter", () => {
    expect(new ClaudeAgentAdapter({ binary }).resumable).toBe(true);
    expect(new CodexAgentAdapter({ binary }).resumable).toBe(false);
    expect(new CursorAgentAdapter({ binary }).resumable).toBe(false);
    expect(new CommandAgentAdapter({ command: [binary] }).resumable).toBe(
      false,
    );
  });
});

describe("differenceUsage", () => {
  const usage = (
    inputTokens: number,
    outputTokens: number,
    cachedTokens: number,
    cacheWriteTokens: number,
  ) => ({ inputTokens, outputTokens, cachedTokens, cacheWriteTokens });
  const prior = { usage: usage(100, 10, 40, 20), costUsd: 1 };

  it("returns the report as it is with nothing to difference against", () => {
    const now = usage(100, 10, 40, 20);
    expect(differenceUsage(now, undefined, 1)).toEqual({
      usage: now,
      differenced: false,
      lowerBound: false,
    });
  });

  it("subtracts a cumulative-looking report but, with only the cost to go on, marks it a lower bound", () => {
    expect(differenceUsage(usage(300, 30, 150, 50), prior, 1.8)).toEqual({
      usage: usage(200, 20, 110, 30),
      differenced: true,
      lowerBound: true,
    });
  });

  it("marks the difference a lower bound with no cost either", () => {
    expect(differenceUsage(usage(300, 30, 150, 50), prior, undefined)).toEqual({
      usage: usage(200, 20, 110, 30),
      differenced: true,
      lowerBound: true,
    });
    expect(
      differenceUsage(usage(300, 30, 150, 50), { usage: prior.usage }, 2),
    ).toMatchObject({ differenced: true, lowerBound: true });
  });

  it("takes the report as this call's when the cost fell: totals were not carried over", () => {
    const now = usage(300, 30, 150, 50);
    expect(differenceUsage(now, prior, 0.2)).toEqual({
      usage: now,
      differenced: false,
      lowerBound: false,
    });
  });

  it("takes a report with a smaller count as per call, and flags a cost that disagrees", () => {
    const now = usage(90, 30, 10, 5);
    expect(differenceUsage(now, prior, undefined)).toMatchObject({
      usage: now,
      differenced: false,
      lowerBound: false,
    });
    expect(differenceUsage(now, prior, 2)).toMatchObject({
      usage: now,
      differenced: false,
      lowerBound: true,
    });
  });

  it("lets modelUsage's session total settle whether the report is cumulative", () => {
    const now = usage(300, 30, 150, 50);
    // The total equals the report: cumulative, exact, whatever the cost says.
    expect(
      differenceUsage(now, { usage: prior.usage }, undefined, now),
    ).toEqual({
      usage: usage(200, 20, 110, 30),
      differenced: true,
      lowerBound: false,
    });
    // The total is the report plus the earlier one: the report is this call's own.
    expect(differenceUsage(now, prior, 2, usage(400, 40, 190, 70))).toEqual({
      usage: now,
      differenced: false,
      lowerBound: false,
    });
    // It fits neither, as with a subagent's tokens: subtract, and say it is a guess.
    expect(
      differenceUsage(
        now,
        { usage: prior.usage },
        undefined,
        usage(900, 90, 1, 1),
      ),
    ).toMatchObject({
      differenced: true,
      lowerBound: true,
    });
    // A cost that fell still means the totals were not carried over.
    expect(differenceUsage(now, prior, 0.2, now)).toEqual({
      usage: now,
      differenced: false,
      lowerBound: false,
    });
  });

  it("keeps the report when subtracting would leave the cache above the input", () => {
    const now = usage(110, 20, 100, 25);
    expect(differenceUsage(now, prior, 2)).toEqual({
      usage: now,
      differenced: false,
      lowerBound: false,
    });
  });
});
