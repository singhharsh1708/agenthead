import { holdDeadline } from "../../../test/deadline.js";
import { killActiveAgents, killProcessGroup } from "./processes.js";
import {
  executablePath,
  writeNodeExecutable,
  readStdin,
  signalArgs,
  slashPath,
  waitForExit,
} from "../../../test/helpers.js";
import { execFile, spawn } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  stat,
  writeFile,
  link,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { existsSync, realpathSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { EvidenceStore } from "@agenthead/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderTaskPrompt } from "./agent-context.js";
import { CodexAgentAdapter, CODEX_MAX_ATTEMPTS } from "./codex.js";
import { calculateCost } from "./pricing.js";
import { buildReport, renderMarkdown, type Report } from "./report.js";
import {
  runTasks,
  type AgentAdapter,
  type Configuration,
  type RunConfig,
} from "./runner.js";
import { loadTasks, type Task } from "./tasks.js";

const exec = promisify(execFile);
const cli = fileURLToPath(
  new URL("../bin/agenthead-bench.js", import.meta.url),
);
const rates = { input: 2, cached: 0.5, cacheWrite: 3, output: 8 };
const eventUsage = {
  input_tokens: 1000,
  cached_input_tokens: 200,
  cache_write_input_tokens: 100,
  output_tokens: 100,
  reasoning_output_tokens: 40,
};
const emit = (event: unknown) =>
  `console.log(${JSON.stringify(JSON.stringify(event))});\n`;
const completed = (usage: unknown = eventUsage) =>
  emit({ type: "turn.completed", usage });

let root: string;
let binary: string;
let env: NodeJS.ProcessEnv;
let task: Task;
let config: RunConfig;

beforeEach(async () => {
  workspaceArms.clear();
  root = await mkdtemp(join(tmpdir(), "bench-codex-"));
  binary = executablePath(join(root, "fake codex"));
  const fixture = join(root, "set", "copy", "fixture");
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, "input.txt"), "hello\n");
  await writeFile(join(root, "set", "copy", "expected.txt"), "hello\n");
  await writeFile(
    join(root, "set", "copy", "check.cjs"),
    `
    const fs = require('node:fs');
    // A check writes both to its workspace copy and to its private task copy.
    fs.writeFileSync('check-leak.txt', __dirname);
    fs.writeFileSync(__dirname + '/check-marker', 'private');
    process.exit(fs.existsSync('answer.txt') && fs.readFileSync('answer.txt', 'utf8') === fs.readFileSync(__dirname + '/expected.txt', 'utf8') ? 0 : 1);
  `,
  );
  await writeFile(
    join(root, "set", "copy", "task.json"),
    JSON.stringify({
      id: "copy",
      group: "text",
      prompt: "Copy input.txt into answer.txt.",
      fixture: "fixture",
      check: ["node", "{taskDir}/check.cjs"],
    }),
  );
  [task] = (await loadTasks(join(root, "set"))) as [Task];
  const login = join(root, "login");
  await mkdir(login);
  await writeFile(join(login, "auth.json"), '{"fake":"offline-login"}');
  await writeFile(
    join(login, "config.toml"),
    '[mcp_servers.personal]\ncommand="never-run"\n',
  );
  env = {
    PATH: [dirname(process.execPath), process.env.PATH].join(delimiter),
    CODEX_HOME: login,
    AGENTHEAD_BENCH_CODEX_BIN: binary,
    AGENTHEAD_BENCH_MCP_BIN: join(root, "agenthead mcp"),
    OPENAI_API_KEY: "must-not-reach-child",
    ANTHROPIC_API_KEY: "must-not-reach-child",
    DEVIN_API_KEY: "must-not-reach-child",
    CURSOR_API_KEY: "must-not-reach-child",
    TMPDIR: root,
  };
  config = {
    agent: "codex",
    model: "test-model",
    effort: "medium",
    budget: 1,
    permissions: "workspace-write",
    repeats: 1,
    rates,
    checkTimeoutMs: 2000,
    contextBudget: 20,
    coldCache: false,
    attemptTimeoutMs: 3000,
  };
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

async function fake(body: string) {
  // Real Codex consumes the prompt before completing. An immediate fake exit
  // races the parent's stdin write and can report EPIPE even for a short prompt.
  writeNodeExecutable(
    binary,
    `const fs = require('node:fs');\n(async () => { ${readStdin}\nconst prompt = stdin;\n${body}\n})().catch(error => { console.error(error); process.exitCode = 1; });`,
  );
}
const solve = `fs.copyFileSync('input.txt', 'answer.txt');\n`;
const record = `fs.appendFileSync(RECORD, JSON.stringify({args: process.argv.slice(2), cwd: process.cwd(), stdin: prompt, home: process.env.CODEX_HOME, files: fs.readdirSync(process.env.CODEX_HOME), auth: fs.readFileSync(process.env.CODEX_HOME + '/auth.json', 'utf8'), key: process.env.OPENAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY, devin: process.env.DEVIN_API_KEY, cursor: process.env.CURSOR_API_KEY}) + '\\n');\n`;
// The two configurations run concurrently, so the order in which their fake
// Codex processes append to the record says nothing about which is which. The
// adapter below notes each workspace's configuration before spawning, and
// recordings() tags every record from the directory the process ran in.
const workspaceArms = new Map<string, Configuration>();
async function recordings() {
  const configurationOrder = { baseline: 0, agenthead: 1 };
  const records = (await readFile(join(root, "record"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => {
      const call = JSON.parse(line) as {
        args: string[];
        cwd: string;
        stdin: string;
        home: string;
        files: string[];
        auth: string;
        key?: string;
        anthropic?: string;
        devin?: string;
        cursor?: string;
      };
      const arm =
        workspaceArms.get(call.cwd) ??
        (existsSync(call.cwd)
          ? workspaceArms.get(realpathSync.native(call.cwd))
          : undefined);
      if (!arm) throw new Error(`No configuration noted for ${call.cwd}`);
      return { ...call, arm };
    });
  return records.sort(
    (a, b) => configurationOrder[a.arm] - configurationOrder[b.arm],
  );
}
/** The recorded call of each configuration, selected by tag and not by position. */
async function recordingsByArm() {
  const records = await recordings();
  const pick = (arm: Configuration) => {
    const call = records.find((record) => record.arm === arm);
    if (!call) throw new Error(`No ${arm} call was recorded`);
    return call;
  };
  return { baseline: pick("baseline"), agenthead: pick("agenthead") };
}
class NotingCodexAdapter extends CodexAgentAdapter {
  override run(
    ...[task, context]: Parameters<CodexAgentAdapter["run"]>
  ): ReturnType<CodexAgentAdapter["run"]> {
    // Windows may report the same folder by its 8.3 short name or its long
    // name, so note every spelling the fake codex could see as its cwd.
    for (const path of [
      context.workspace,
      realpathSync(context.workspace),
      realpathSync.native(context.workspace),
    ])
      workspaceArms.set(path, context.configuration);
    return super.run(task, context);
  }
}
function adapter(): CodexAgentAdapter {
  return new NotingCodexAdapter({ env });
}

describe("Codex CLI adapter (only a mocked executable)", () => {
  it("uses identical model, effort, sandbox, prompt and limits apart from AgentHead MCP flags and pack", async () => {
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        solve +
        emit({ type: "turn.started" }) +
        completed() +
        completed(),
    );
    const contexts: Partial<Record<Configuration, string>> = {};
    const workspaces: Partial<Record<Configuration, string>> = {};
    const workspaceFiles: string[][] = [];
    const native = adapter();
    const observed: AgentAdapter = {
      name: "codex",
      async run(t, c) {
        contexts[c.configuration] = renderTaskPrompt(t.prompt, c);
        workspaces[c.configuration] = c.workspace;
        workspaceFiles.push(await readdir(c.workspace));
        expect(c.config).toMatchObject({
          model: "test-model",
          effort: "medium",
          permissions: "workspace-write",
          attemptTimeoutMs: 3000,
          maxAttempts: 100,
        });
        const result = await native.run(t, c);
        expect(await readdir(c.workspace)).not.toContain("check-leak.txt");
        if (c.configuration === "agenthead") {
          // MCP's external store holds the pack's original evidence.
          const store = new EvidenceStore(dirname(c.workspace));
          try {
            expect(store.get("input.txt")?.content).toBe("hello\n");
            expect(store.get("input.txt")?.source).toMatchObject({
              path: "workspace/input.txt",
            });
          } finally {
            store.close();
          }
        }
        return result;
      },
    };
    const attempts = await runTasks([task], observed, config);
    const { baseline, agenthead } = await recordingsByArm();
    expect(workspaceFiles).toEqual([["input.txt"], ["input.txt"]]);
    expect(baseline.args.slice(0, -1)).toEqual([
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
    ]);
    expect(baseline.args.join(" ")).not.toContain("mcp_servers");
    const common = agenthead.args
      .slice(0, -1)
      .filter(
        (arg, index, args) =>
          !arg.startsWith("mcp_servers.") &&
          !(arg === "-c" && args[index + 1]?.startsWith("mcp_servers.")),
      );
    expect(common).toEqual(baseline.args.slice(0, -1));
    expect(agenthead.args).toContain(
      `mcp_servers.agenthead.command=${JSON.stringify(env.AGENTHEAD_BENCH_MCP_BIN)}`,
    );
    expect(agenthead.args).toContain(
      `mcp_servers.agenthead.args=${JSON.stringify([dirname(workspaces.agenthead!)])}`,
    );
    expect(baseline.stdin).toBe(task.prompt);
    expect(agenthead.stdin).toBe(contexts.agenthead);
    expect(contexts.agenthead).toMatch(
      /^Copy input.txt into answer.txt.\n\nAgentHead selected/,
    );
    for (const call of [baseline, agenthead]) {
      expect(call.args.at(-1)).toBe("-");
      expect(call.args).not.toContain(call.stdin);
      expect(call.files).toEqual(["auth.json"]);
      expect(call.auth).toBe('{"fake":"offline-login"}');
      expect(call.key).toBeUndefined();
      expect(call.anthropic).toBeUndefined();
      expect(call.devin).toBeUndefined();
      expect(call.cursor).toBeUndefined();
      expect(slashPath(call.cwd)).toMatch(
        /agenthead-workspaces-.*\/attempt-.*\/workspace$/,
      );
      await expect(access(call.cwd)).rejects.toThrow();
      await expect(access(call.home)).rejects.toThrow();
    }
    expect(baseline.home).not.toBe(agenthead.home);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        passed: true,
        turns: 2,
        inputTokens: 2000,
        cachedTokens: 400,
        cacheWriteTokens: 200,
        outputTokens: 200,
        reasoningTokens: 80,
      });
      expect(attempt.cost).toBe(calculateCost(attempt, rates));
      expect(attempt.requests.map((r) => r.turn)).toEqual([1, 2]);
      expect(attempt.requests.every((r) => r.usageReported)).toBe(true);
    }
    const report = buildReport(config, attempts);
    expect(report.costBasis).toBe("estimated");
    expect(report.summary.baseline).toMatchObject({
      reasoningTokens: 80,
      turns: 2,
    });
    const markdown = renderMarkdown(report);
    expect(markdown).toContain("baseline Estimated cost per success (USD)");
    expect(markdown).toContain("agenthead Reasoning output tokens");
    expect(markdown).toContain("Subscription runs have no per-call bill");
    await expect(
      access(join(task.directory!, "check-marker")),
    ).rejects.toThrow();
  });

  it("shares baseline prompt for an AgentHead noop and gives every cold attempt its own nonce", async () => {
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        solve +
        completed(),
    );
    const attempts = await runTasks([task], adapter(), {
      ...config,
      contextBudget: "adaptive",
      coldCache: true,
      repeats: 2,
    });
    const calls = await recordings();
    const prompts = calls.map((c) => c.stdin);
    expect(new Set(prompts).size).toBe(4);
    for (const prompt of prompts)
      expect(prompt.replace(/^Attempt nonce: [^\n]+\n\n/, "")).toBe(
        task.prompt,
      );
    expect(attempts.filter((a) => a.noop)).toHaveLength(2);
    expect(
      calls.filter((c) =>
        c.args.some((a) => a.startsWith("mcp_servers.agenthead.command=")),
      ),
    ).toHaveLength(2);
  });

  it.each([
    ["over 128 KiB", "p".repeat(140 * 1024)],
    ["starting with a dash", "--help is task text, not a Codex flag"],
  ])("sends a prompt %s through stdin and closes it", async (_name, prompt) => {
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        solve +
        completed(),
    );
    const attempts = await runTasks([{ ...task, prompt }], adapter(), {
      ...config,
      contextBudget: "adaptive",
    });
    expect(attempts.every((attempt) => attempt.passed)).toBe(true);
    for (const call of await recordings()) {
      expect(call.args.at(-1)).toBe("-");
      expect(call.args).not.toContain(prompt);
      expect(call.stdin).toBe(prompt);
    }
  });

  it("accepts an AgentHead-only pack larger than Linux's single-argument limit", async () => {
    await writeFile(
      join(task.fixture!, "notes.txt"),
      "reference notes\n".repeat(10_000),
    );
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        solve +
        completed(),
    );
    const attempts = await runTasks([task], adapter(), {
      ...config,
      contextBudget: 100_000,
    });
    expect(attempts.every((attempt) => attempt.passed)).toBe(true);
    const { baseline, agenthead } = await recordingsByArm();
    expect(baseline.stdin).toBe(task.prompt);
    expect(Buffer.byteLength(agenthead.stdin)).toBeGreaterThan(128 * 1024);
    expect(
      agenthead.args.every((arg) => Buffer.byteLength(arg) < 128 * 1024),
    ).toBe(true);
  });

  it("drains stdin before a short-lived fake completes, even beyond pipe capacity", async () => {
    await fake(solve + completed());
    const attempts = await runTasks(
      [{ ...task, prompt: "p".repeat(2 * 1024 * 1024) }],
      adapter(),
      { ...config, contextBudget: "adaptive", effort: "xhigh" },
    );
    expect(attempts).toHaveLength(2);
    for (const attempt of attempts)
      expect(attempt).toMatchObject({ passed: true, turns: 1 });
  });

  it("atomically preserves rotated auth with the source mode and reuses it on the next attempt", async () => {
    const source = join(env.CODEX_HOME!, "auth.json");
    await writeFile(source, '{"tokens":{"refresh_token":"original"}}');
    await chmod(source, 0o640);
    const before = await stat(source);
    // A second name keeps the original inode alive, so its number cannot be
    // reused for the replacement: a freed inode often is, which made the
    // inode comparison below flaky on ext4.
    const pinned = join(root, "auth-original.json");
    await link(source, pinned);
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        `
      const file = process.env.CODEX_HOME + '/auth.json';
      const auth = JSON.parse(fs.readFileSync(file, 'utf8'));
      auth.tokens.refresh_token += '-rotated';
      fs.writeFileSync(file, JSON.stringify(auth));
    ` +
        solve +
        completed(),
    );
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts.every((attempt) => attempt.passed)).toBe(true);
    const calls = await recordings();
    expect(JSON.parse(calls[0]!.auth).tokens.refresh_token).toBe("original");
    expect(JSON.parse(calls[1]!.auth).tokens.refresh_token).toBe(
      "original-rotated",
    );
    expect(
      JSON.parse(await readFile(source, "utf8")).tokens.refresh_token,
    ).toBe("original-rotated-rotated");
    const after = await stat(source);
    expect(after.mode & 0o777).toBe(before.mode & 0o777);
    // Replaced by rename, never written in place: the old inode is untouched.
    expect(after.ino).not.toBe(before.ino);
    expect(await readFile(pinned, "utf8")).toBe(
      '{"tokens":{"refresh_token":"original"}}',
    );
    expect(await readdir(env.CODEX_HOME!)).toEqual([
      "auth.json",
      "config.toml",
    ]);
  });

  it.each(["unchanged", "invalid", "missing"])(
    "leaves source auth intact when the attempt copy is %s",
    async (state) => {
      const source = join(env.CODEX_HOME!, "auth.json");
      const original = await readFile(source, "utf8");
      const before = await stat(source);
      await fake(
        (state === "invalid"
          ? `fs.writeFileSync(process.env.CODEX_HOME + '/auth.json', '{incomplete');`
          : state === "missing"
            ? `fs.unlinkSync(process.env.CODEX_HOME + '/auth.json');`
            : "") +
          solve +
          completed(),
      );
      await runTasks([task], adapter(), config);
      expect(await readFile(source, "utf8")).toBe(original);
      const after = await stat(source);
      expect(after.ino).toBe(before.ino);
      expect(after.mtimeMs).toBe(before.mtimeMs);
    },
  );

  it("preserves valid refreshed auth even when the attempt fails", async () => {
    await fake(
      `fs.writeFileSync(process.env.CODEX_HOME + '/auth.json', '{"tokens":{"refresh_token":"new-token"}}');` +
        completed() +
        "process.exit(7);",
    );
    const attempts = await runTasks([task], adapter(), config);
    expect(
      attempts.every(
        (attempt) => !attempt.passed && attempt.inputTokens === 1000,
      ),
    ).toBe(true);
    expect(
      await readFile(join(env.CODEX_HOME!, "auth.json"), "utf8"),
    ).toContain("new-token");
  });

  it("stops before spawning for a missing file-backed login", async () => {
    await rm(join(env.CODEX_HOME!, "auth.json"));
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        completed(),
    );
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({
      reason: "agent_error",
      error: expect.stringContaining("codex login"),
      turns: 0,
    });
    await expect(access(join(root, "record"))).rejects.toThrow();
  });

  it.each([
    "refresh token has been used",
    "HTTP 401",
    "please log in",
    "please sign in",
  ])(
    "stops the first attempt on an auth error in stderr or events: %s",
    async (message) => {
      for (const channel of ["stderr", "events"]) {
        await fake(
          completed() +
            (channel === "stderr"
              ? `process.stderr.write(${JSON.stringify(message)}); process.exitCode = 1;`
              : emit({ type: "turn.failed", error: { message } })),
        );
        const attempts = await runTasks([task], adapter(), config);
        expect(attempts).toHaveLength(1);
        expect(attempts[0]).toMatchObject({
          passed: false,
          reason: "agent_error",
          inputTokens: 1000,
          error: expect.stringContaining("codex login"),
        });
      }
    },
  );

  it("does not treat an ordinary failure that mentions 1401ms as a login failure", async () => {
    await fake(
      completed() +
        `process.stderr.write("WARN codex_core: stream retry after 1401ms\\n");` +
        emit({
          type: "turn.failed",
          error: { message: "stream disconnected before completion" },
        }),
    );
    const attempts = await runTasks([task, task], adapter(), config);
    expect(attempts.length).toBeGreaterThan(1);
    for (const attempt of attempts) {
      expect(attempt.error ?? "").not.toContain("codex login");
    }
  });

  it("retains a capped, scrubbed stderr tail and detects auth errors outside that tail", async () => {
    const loginToken = "short-login-token";
    await writeFile(
      join(env.CODEX_HOME!, "auth.json"),
      JSON.stringify({ tokens: { access_token: loginToken } }),
    );
    await fake(`
      process.stderr.write('please sign in\\n' + 'noise\\n'.repeat(2000));
      process.stderr.write(${JSON.stringify(`diagnostic: ${loginToken}\nOPENAI_API_KEY=${env.OPENAI_API_KEY}\nrefresh_token=new-short-token\nAuthorization: Bearer hidden-key\n{"api_key":"another-secret"}\nsk-test-abcdefghijklmnopqrstuv\neyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.fakeSignature\nlast diagnostic\n`)});
      process.exitCode = 1;
    `);
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts).toHaveLength(1);
    const error = attempts[0]!.error!;
    expect(error).toContain("codex login");
    expect(error).toContain("last diagnostic");
    for (const secret of [
      loginToken,
      env.OPENAI_API_KEY!,
      "new-short-token",
      "hidden-key",
      "another-secret",
      "sk-test-abcdefghijklmnopqrstuv",
      "eyJhbGciOiJIUzI1NiJ9",
    ])
      expect(error).not.toContain(secret);
    const tail = error.split("bytes, scrubbed):\n")[1]!;
    expect(Buffer.byteLength(tail)).toBeLessThanOrEqual(4096);
    expect(tail).toContain("REDACTED");
  });

  it("tolerates malformed JSONL, unknown events, partial chunks and a final line without newline", async () => {
    await fake(
      solve +
        `process.stdout.write('not json\\n{\\nnull\\n42\\n[]\\n');\n` +
        emit({ type: "future.event", data: {} }) +
        `const line = ${JSON.stringify(JSON.stringify({ type: "turn.completed", usage: eventUsage }))}; process.stdout.write(line.slice(0, 18)); setTimeout(() => process.stdout.write(line.slice(18)), 10);`,
    );
    const attempts = await runTasks([task], adapter(), config);
    expect(
      attempts.every(
        (a) => a.passed && a.turns === 1 && a.inputTokens === 1000,
      ),
    ).toBe(true);
  });

  it.each([
    "console.log('garbage');",
    completed({ input_tokens: -1, output_tokens: 1 }),
    completed({ input_tokens: 1, output_tokens: 1, cached_input_tokens: 2 }),
    completed({
      input_tokens: 1,
      output_tokens: 1,
      reasoning_output_tokens: 2,
    }),
    completed(null),
  ])(
    "fails missing or invalid usage instead of reporting a free success: %s",
    async (body) => {
      await fake(solve + body);
      const attempts = await runTasks([task], adapter(), config);
      for (const attempt of attempts) {
        expect(attempt).toMatchObject({
          passed: false,
          reason: "agent_error",
          turns: 1,
        });
        expect(attempt.requests).toMatchObject([{ usageReported: false }]);
      }
    },
  );

  it("defaults optional usage fields to zero without adding reasoning twice", async () => {
    await fake(solve + completed({ input_tokens: 1000, output_tokens: 100 }));
    const attempts = await runTasks([task], adapter(), config);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        inputTokens: 1000,
        cachedTokens: 0,
        cacheWriteTokens: 0,
        outputTokens: 100,
        reasoningTokens: 0,
      });
      expect(attempt.cost).toBe(0.0028);
    }
  });

  it("counts recoveries performed through the external MCP store", async () => {
    const core = new URL("../../core/dist/index.js", import.meta.url).href;
    await fake(`(async () => {
      ${solve}
      if (process.argv.some((arg) => arg.startsWith('mcp_servers.agenthead.command='))) {
        const { EvidenceStore, recordToolCall } = await import(${JSON.stringify(core)});
        const args = process.argv.find((arg) => arg.startsWith('mcp_servers.agenthead.args='));
        const [project] = JSON.parse(args.slice(args.indexOf('=') + 1));
        const store = new EvidenceStore(project);
        store.recover(store.getOriginal('input.txt').handle);
        recordToolCall(project, { run_id: 'test', tool: 'recover', page: 'first', tokens_returned: 123, latency_ms: 0, error: false });
        store.close();
      }
      ${completed()}
    })().catch(() => process.exit(1));`);
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts.map((a) => a.recoveries)).toEqual([0, 1]);
    expect(attempts.map((a) => a.toolCalls?.length)).toEqual([0, 1]);
    expect(attempts[1]?.toolCalls?.[0]?.tokens_returned).toBe(123);
    expect(attempts.every((a) => a.passed)).toBe(true);
  });

  it("retains measured usage when a later turn fails, without exposing provider error text", async () => {
    await fake(
      solve +
        completed() +
        emit({ type: "turn.started" }) +
        emit({ type: "turn.failed", error: { message: "secret-error-text" } }),
    );
    const attempts = await runTasks([task], adapter(), config);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        passed: false,
        reason: "agent_error",
        turns: 2,
        inputTokens: 1000,
      });
      expect(attempt.requests.map((r) => r.usageReported)).toEqual([
        true,
        false,
      ]);
      expect(attempt.error).not.toContain("secret-error-text");
    }
  });

  it("fails a truncated final turn while retaining earlier completed usage", async () => {
    await fake(solve + completed() + emit({ type: "turn.started" }));
    const attempts = await runTasks([task], adapter(), config);
    for (const attempt of attempts) {
      expect(attempt).toMatchObject({
        passed: false,
        inputTokens: 1000,
        turns: 2,
        error: "Codex exited before its final turn completed",
      });
      expect(attempt.requests.map((r) => r.usageReported)).toEqual([
        true,
        false,
      ]);
    }
  });

  it("records a nonzero binary exit and stops the run if the binary cannot start", async () => {
    await fake(solve + completed() + "process.exit(7);\n");
    const failed = await runTasks([task], adapter(), config);
    expect(failed).toMatchObject([
      {
        passed: false,
        inputTokens: 1000,
        error: "Codex exited unsuccessfully (code 7)",
      },
      { passed: false },
    ]);
    const missing = await runTasks(
      [task],
      new CodexAgentAdapter({
        env: { ...env, AGENTHEAD_BENCH_CODEX_BIN: join(root, "missing") },
      }),
      config,
    );
    expect(missing).toHaveLength(1);
    expect(missing[0]!.error).toContain("Cannot start the Codex binary");
  });

  it("kills the process group on timeout and preserves completed usage", async () => {
    const pidFile = join(root, "pids");
    await fake(`
      const {spawn} = require('node:child_process');
      const descendant = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(()=>{},1000)"], {stdio:['ignore', 'inherit', 'inherit', 'ipc']});
      descendant.once('message', () => {
        fs.appendFileSync(${JSON.stringify(pidFile)}, JSON.stringify([process.pid, descendant.pid]) + '\\n');
        ${completed()}
      });
      setInterval(()=>{},1000);
    `);
    const native = adapter();
    let reported = 0;
    const observed: AgentAdapter = {
      name: native.name,
      run: (task, context) =>
        native.run(task, {
          ...context,
          recordRequest: (request) => {
            context.recordRequest(request);
            if (request.usageReported) reported++;
          },
        }),
    };
    const deadline = holdDeadline(1500);
    const running = runTasks([task], observed, {
      ...config,
      attemptTimeoutMs: 1500,
    });
    const pids = async () =>
      (await readFile(pidFile, "utf8"))
        .trim()
        .split("\n")
        .flatMap((s) => JSON.parse(s) as number[]);
    try {
      for (let attempt = 1; attempt <= 2; attempt++) {
        await vi.waitFor(
          async () => {
            expect(await pids()).toHaveLength(attempt * 2);
            expect(reported).toBe(attempt);
          },
          { timeout: 10_000 },
        );
        for (const pid of (await pids()).slice(-2))
          expect(() => process.kill(pid, 0)).not.toThrow();
        deadline.fire();
      }
      const attempts = await running;
      expect(attempts).toHaveLength(2);
      for (const attempt of attempts)
        expect(attempt).toMatchObject({
          passed: false,
          reason: "timeout",
          inputTokens: 1000,
          turns: 1,
          error: "Codex attempt exceeded 1500 ms wall-time limit",
        });
      await vi.waitFor(async () => {
        for (const pid of await pids())
          expect(() => process.kill(pid, 0)).toThrow();
      });
    } finally {
      deadline.restore();
      killActiveAgents();
      await running;
    }
  }, 30_000);

  it("allows two seconds after SIGTERM before SIGKILL and preserves auth written during shutdown", async () => {
    const state = join(root, "shutdown.json");
    const term = join(root, "term");
    await fake(
      completed() +
        `
      const {spawn} = require('node:child_process');
      const descendant = spawn(process.execPath, ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], {stdio:'inherit'});
      fs.writeFileSync(${JSON.stringify(state)}, JSON.stringify([process.pid, descendant.pid]));
      process.on('SIGTERM', () => {
        fs.writeFileSync(${JSON.stringify(term)}, String(Date.now()));
        fs.writeFileSync(process.env.CODEX_HOME + '/auth.json', '{"tokens":{"refresh_token":"rotated-on-timeout"}}');
      });
      setInterval(() => {}, 1000);
    `,
    );
    // Long enough for the fake to start and report usage under load, so the
    // tiny run budget is spent and only one attempt runs.
    const attempts = await runTasks([task], adapter(), {
      ...config,
      attemptTimeoutMs: 3000,
      runBudget: 0.000001,
    });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ reason: "timeout", inputTokens: 1000 });
    if (process.platform !== "win32") {
      expect(
        Date.now() - Number(await readFile(term, "utf8")),
      ).toBeGreaterThanOrEqual(1800);
    } else {
      // Windows termination is immediate; there is no graceful SIGTERM delivery.
      await expect(access(term)).rejects.toThrow();
    }
    await waitForExit(JSON.parse(await readFile(state, "utf8")) as number[]);
    expect(
      await readFile(join(env.CODEX_HOME!, "auth.json"), "utf8"),
    ).toContain(
      process.platform === "win32" ? "offline-login" : "rotated-on-timeout",
    );
  }, 15_000);

  it("runs isolated checks at turn boundaries and stops on pass", async () => {
    await fake(solve + completed() + `setInterval(()=>{},1000);`);
    const attempts = await runTasks([task], adapter(), {
      ...config,
      stopOnPass: true,
      // This tests early success, not the deadline; leave time for isolated copies on CI.
      attemptTimeoutMs: 10_000,
    });
    expect(attempts.every((a) => a.passed && a.turns === 1)).toBe(true);
  }, 15_000);

  it("does not stop on a failing check", async () => {
    await fake(
      completed() + `setTimeout(() => { ${solve + completed()} }, 100);`,
    );
    const attempts = await runTasks([task], adapter(), {
      ...config,
      stopOnPass: true,
    });
    expect(attempts.every((a) => a.passed && a.turns === 2)).toBe(true);
  });

  it.each([
    { repeats: CODEX_MAX_ATTEMPTS },
    { maxAttempts: 1 },
    { maxAttempts: 101 },
    { maxAttempts: Infinity },
    { attemptTimeoutMs: 0 },
    { attemptTimeoutMs: Infinity },
    { attemptTimeoutMs: 600001 },
    { effort: "" },
    { effort: "typo" },
    { effort: "MEDIUM" },
    { effort: "medium-high" },
  ])("rejects unsafe limits before spawning: %j", async (patch) => {
    await expect(
      runTasks([task], adapter(), { ...config, ...patch }),
    ).rejects.toThrow();
    await expect(access(binary)).rejects.toThrow();
  });

  it.each([undefined, 600_000])(
    "keeps the native default and accepts the 600-second ceiling: %s",
    async (attemptTimeoutMs) => {
      await fake(solve + completed());
      const cfg = { ...config, attemptTimeoutMs };
      const attempts = await runTasks([task], adapter(), cfg);
      expect(attempts).toHaveLength(2);
      expect(attempts.every((attempt) => attempt.passed)).toBe(true);
      expect(buildReport(cfg, attempts).config.attemptTimeoutMs).toBe(
        attemptTimeoutMs ?? 300_000,
      );
      await expect(
        runTasks([task], adapter(), { ...config, attemptTimeoutMs: 600_001 }),
      ).rejects.toThrow(
        "Codex attempt timeout must be positive and at most 600 seconds",
      );
    },
  );

  it.each([
    "none",
    "minimal",
    "low",
    "medium",
    "high",
    "xhigh",
    "max",
    "ultra",
    "persistent",
  ])("accepts Codex 0.166 effort %s", async (effort) => {
    await fake(solve + completed());
    const attempts = await runTasks([task], adapter(), { ...config, effort });
    expect(attempts.every((attempt) => attempt.passed)).toBe(true);
  });

  it("honors an explicit acceptance threshold and stops new attempts at the estimated run cap", async () => {
    await fake(solve + completed());
    const rejected = await runTasks([task], adapter(), {
      ...config,
      budget: 0,
    });
    expect(
      rejected.every((attempt) => !attempt.passed && attempt.cost > 0),
    ).toBe(true);
    const capped = await runTasks([task], adapter(), {
      ...config,
      budget: Infinity,
      runBudget: 0.000001,
    });
    expect(capped).toHaveLength(1);
    expect(capped[0]!.passed).toBe(true);
    const zero = await runTasks([task], adapter(), { ...config, runBudget: 0 });
    expect(zero).toHaveLength(0);
  });

  it("rejects project Codex configuration so baseline cannot inherit MCP servers", async () => {
    await mkdir(join(task.fixture!, ".codex"));
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.error).toContain("must not contain .codex");
  });

  it("supports read-only sandbox settings equally on both sides", async () => {
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        completed(),
    );
    await runTasks([task], adapter(), { ...config, permissions: "read-only" });
    for (const call of await recordings())
      expect(call.args[call.args.indexOf("-s") + 1]).toBe("read-only");
  });
});

it("dry-runs the actual CLI against the fake binary and produces an estimated side-by-side report", async () => {
  await fake(solve + completed({ ...eventUsage, input_tokens: 1_000_000 }));
  const pricing = join(root, "pricing.json");
  const out = join(root, "report.json");
  await writeFile(pricing, JSON.stringify({ "test-model": rates }));
  const { stdout } = await exec(
    process.execPath,
    [
      cli,
      "run",
      "--tasks",
      dirname(task.directory!),
      "--agent",
      "codex",
      "--model",
      "test-model",
      "--effort",
      "high",
      "--pricing",
      pricing,
      "--max-attempts",
      "2",
      "--attempt-timeout",
      "3",
      "--out",
      out,
    ],
    { env },
  );
  const report: Report = JSON.parse(await readFile(out, "utf8"));
  expect(report.costBasis).toBe("estimated");
  expect(report.config).toMatchObject({
    budget: null,
    effort: "high",
    attemptTimeoutMs: 3000,
    maxAttempts: 2,
  });
  expect(report.attempts).toHaveLength(2);
  expect(report.attempts.every((a) => a.passed)).toBe(true);
  expect(report.attempts.every((a) => a.cost > 1)).toBe(true);
  expect(stdout).toContain("baseline Estimated total cost (USD)");
  expect(stdout).toContain("agenthead Estimated total cost (USD)");
  expect(stdout).toContain("Subscription runs have no per-call bill");
});

it("accepts --budget-usd as a Codex estimate cap between attempts", async () => {
  await fake(solve + completed());
  const pricing = join(root, "pricing.json");
  const out = join(root, "capped.json");
  await writeFile(pricing, JSON.stringify({ "test-model": rates }));
  const { stderr } = await exec(
    process.execPath,
    [
      cli,
      "run",
      "--tasks",
      dirname(task.directory!),
      "--agent",
      "codex",
      "--model",
      "test-model",
      "--effort",
      "medium",
      "--pricing",
      pricing,
      "--budget-usd",
      "0.000001",
      "--out",
      out,
    ],
    { env },
  );
  const report: Report = JSON.parse(await readFile(out, "utf8"));
  expect(report.attempts).toHaveLength(1);
  expect(report.attempts[0]!.passed).toBe(true);
  expect(report.stopped).toMatchObject({ plannedAttempts: 2 });
  expect(stderr).toContain("stopped after 1 of 2 attempts");
});

it("kills an active Codex process and cleans the attempt on CLI SIGTERM", async () => {
  const marker = join(root, "ready");
  await fake(
    `fs.writeFileSync(process.env.CODEX_HOME + '/auth.json', '{"tokens":{"refresh_token":"rotated-on-interrupt"}}'); fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid: process.pid, cwd: process.cwd()})); setInterval(()=>{},1000);`,
  );
  const pricing = join(root, "pricing.json");
  await writeFile(pricing, JSON.stringify({ "test-model": rates }));
  const child = spawn(
    process.execPath,
    signalArgs(cli, [
      "run",
      "--tasks",
      dirname(task.directory!),
      "--agent",
      "codex",
      "--model",
      "test-model",
      "--effort",
      "low",
      "--pricing",
      pricing,
    ]),
    {
      env,
      stdio:
        process.platform === "win32"
          ? ["ignore", "ignore", "ignore", "ipc"]
          : "ignore",
    },
  );
  const closed = new Promise((done) => child.once("close", done));
  try {
    let state: { pid: number; cwd: string } | undefined;
    for (let i = 0; i < 100 && !state; i++) {
      await new Promise((done) => setTimeout(done, 25));
      state = await readFile(marker, "utf8").then(
        (s) => JSON.parse(s),
        () => undefined,
      );
    }
    expect(state).toBeDefined();
    if (process.platform === "win32") child.send("SIGTERM");
    else child.kill("SIGTERM");
    expect(await closed).toBe(143);
    await waitForExit([state!.pid]);
    expect(
      await readFile(join(env.CODEX_HOME!, "auth.json"), "utf8"),
    ).toContain("rotated-on-interrupt");
    await expect(access(state!.cwd)).rejects.toThrow();
  } finally {
    killProcessGroup(child);
    await closed;
  }
});

it.each([
  [[], "--model is required"],
  [["--model", "test-model"], "--effort is required"],
  [["--model", "test-model", "--effort", "medium"], "--pricing is required"],
  [
    [
      "--model",
      "test-model",
      "--effort",
      "medium",
      "--pricing",
      "missing.json",
      "--prefix-cache",
    ],
    "are not Codex options",
  ],
])(
  "rejects an incomplete or unsupported Codex CLI configuration: %j",
  async (args, message) => {
    const error = await exec(
      process.execPath,
      [cli, "run", "--agent", "codex", ...args],
      { env },
    ).catch((error: { code: number; stderr: string }) => error);
    expect(error).toMatchObject({
      code: 1,
      stderr: expect.stringContaining(message),
    });
    await expect(access(binary)).rejects.toThrow();
  },
);

it.each(["prepended", "tools"] as const)(
  "isolates the %s MCP context ablation",
  async (mcpMode) => {
    await fake(
      record.replace("RECORD", () => JSON.stringify(join(root, "record"))) +
        solve +
        completed(),
    );
    const attempts = await runTasks([task], adapter(), { ...config, mcpMode });
    const { baseline, agenthead } = await recordingsByArm();
    expect(baseline.args.join(" ")).not.toContain("mcp_servers");
    expect(baseline.stdin).toBe(task.prompt);
    if (mcpMode === "prepended") {
      expect(agenthead.args.join(" ")).not.toContain("mcp_servers");
      expect(agenthead.stdin).toContain("AgentHead selected");
    } else {
      expect(agenthead.args.join(" ")).toContain(
        "mcp_servers.agenthead.command",
      );
      expect(agenthead.stdin).toContain("Use AgentHead pack");
      expect(agenthead.stdin).not.toContain("<file path=");
      expect(attempts[1]?.packTokens).toBe(0);
      expect(attempts[1]?.pack).toBeUndefined();
      expect(attempts[1]?.noop).toBe(false);
    }
    expect(attempts.every((attempt) => attempt.passed)).toBe(true);
  },
);
