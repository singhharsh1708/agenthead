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
} from "./adapters.js";
import { activeAgents } from "./processes.js";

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
const emit = (value: unknown) =>
  `console.log(${JSON.stringify(JSON.stringify(value))});`;
const record = `fs.writeFileSync('record.json', JSON.stringify({ args: process.argv.slice(2), prompt: fs.readFileSync(0, 'utf8'), cwd: process.cwd(), env: process.env }));`;

async function fake(body: string): Promise<void> {
  await writeFile(
    binary,
    `#!${process.execPath}\nconst fs = require('node:fs');\n${body}`,
  );
  await chmod(binary, 0o755);
}
async function recordings() {
  return JSON.parse(await readFile(join(cwd, "record.json"), "utf8")) as {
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
  binary = join(root, "fake agent");
  await mkdir(cwd);
  const home = join(root, "home");
  const auth = join(home, ".codex");
  await mkdir(auth, { recursive: true });
  await writeFile(
    join(auth, "auth.json"),
    JSON.stringify({ tokens: { refresh_token: "offline-secret-value" } }),
  );
  env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    CODEX_HOME: auth,
    OPENAI_API_KEY: "key-from-parent",
    CUSTOM: "original",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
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
  await rm(root, { recursive: true, force: true });
});

describe("native adapters (fake binaries only)", () => {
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
    expect(call.cwd).toBe(await realpath(cwd));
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
      "--output-format",
      "json",
    ]);
    expect(result.exitCode).toBe(7);
    expect(result.usage?.inputTokens).toBe(125);
  });

  it("runs Codex with an isolated login, stdin and cumulative usage, preserving refreshed auth", async () => {
    const source = join(env.CODEX_HOME!, "auth.json");
    await chmod(source, 0o640);
    await writeFile(
      join(env.CODEX_HOME!, "config.toml"),
      "never copy personal settings",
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
      "-m",
      "test-model",
      "-c",
      "model_reasoning_effort=medium",
      "-",
    ]);
    expect(call.prompt).toBe("test prompt");
    expect(call.env.CODEX_HOME).not.toBe(env.CODEX_HOME);
    expect(call.env.OPENAI_API_KEY).toBeUndefined();
    expect(
      JSON.parse(await readFile(join(cwd, "home-files.json"), "utf8")),
    ).toEqual(["auth.json"]);
    await expect(stat(call.env.CODEX_HOME!)).rejects.toThrow();
    expect(
      JSON.parse(await readFile(source, "utf8")).tokens.refresh_token,
    ).toBe("rotated-login-secret");
    expect((await stat(source)).mode & 0o777).toBe(0o640);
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

  it("fails before starting Codex without a file-backed login", async () => {
    await rm(join(env.CODEX_HOME!, "auth.json"));
    await fake(record);
    const result = await new CodexAgentAdapter({ binary, env }).run({
      prompt: "task",
      cwd,
    });
    expect(result.exitCode).toBeNull();
    expect(result.stderrTail).toContain("codex login");
    expect(result.usage).toBeUndefined();
    await expect(stat(join(cwd, "record.json"))).rejects.toThrow();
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
      "--model",
      "cursor-model",
      "--output-format",
      "json",
    ]);
    expect((await recordings()).prompt).toBe("cursor task");
    expect(result).toMatchObject({ exitCode: 0, timedOut: false });
    expect(result.usage).toBeUndefined();
  });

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

  it("reports staged and unstaged tracked paths (including newlines), excludes untracked files", async () => {
    const path = "line\nbreak.txt";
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
    await fake(
      `fs.writeFileSync('tracked.txt', 'changed'); fs.writeFileSync('untracked.txt', 'new');` +
        record,
    );
    await writeFile(join(cwd, "staged.txt"), "staged");
    await writeFile(join(cwd, path), "changed");
    await git("add", "staged.txt");
    const result = await new CommandAgentAdapter({
      command: [binary],
      env,
    }).run({ prompt: "task", cwd });
    expect(result.changedFiles.sort()).toEqual(
      [path, "staged.txt", "tracked.txt"].sort(),
    );
  });

  it("handles an unborn repository, a non-git cwd and a missing binary", async () => {
    await rm(join(cwd, ".git"), { recursive: true });
    await fake(record);
    const adapter = new CommandAgentAdapter({ command: [binary], env });
    expect((await adapter.run({ prompt: "task", cwd })).changedFiles).toEqual(
      [],
    );
    await git("init", "-q");
    await git("add", "tracked.txt");
    expect((await adapter.run({ prompt: "task", cwd })).changedFiles).toEqual([
      "tracked.txt",
    ]);
    const missing = await new CursorAgentAdapter({
      binary: join(root, "missing"),
      env,
    }).run({ prompt: "task", cwd });
    expect(missing.exitCode).toBeNull();
    expect(missing.stderrTail).toContain("Cannot start agent binary");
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
    const pid = Number(await readFile(join(cwd, "pid"), "utf8"));
    expect(() => process.kill(pid, 0)).toThrow();
  }, 10_000);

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
