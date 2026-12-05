import { execFile, spawn } from "node:child_process";
import {
  access,
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { EvidenceStore } from "@atelyohq/cortex-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { renderTaskPrompt } from "./agent-context.js";
import { CodexAgentAdapter, CODEX_MAX_ATTEMPTS } from "./codex.js";
import { calculateCost } from "./pricing.js";
import { buildReport, renderMarkdown, type Report } from "./report.js";
import { runTasks, type AgentAdapter, type RunConfig } from "./runner.js";
import { loadTasks, type Task } from "./tasks.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../bin/cortex-bench.js", import.meta.url));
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
  root = await mkdtemp(join(tmpdir(), "bench-codex-"));
  binary = join(root, "fake codex");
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
    PATH: `${dirname(process.execPath)}:/usr/bin:/bin`,
    CODEX_HOME: login,
    CORTEX_BENCH_CODEX_BIN: binary,
    CORTEX_BENCH_MCP_BIN: join(root, "cortex mcp"),
    OPENAI_API_KEY: "must-not-reach-child",
    ANTHROPIC_API_KEY: "must-not-reach-child",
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
  await rm(root, { recursive: true, force: true });
});

async function fake(body: string) {
  await writeFile(
    binary,
    `#!${process.execPath}\nconst fs = require('node:fs');\n${body}`,
  );
  await chmod(binary, 0o755);
}
const solve = `fs.copyFileSync('input.txt', 'answer.txt');\n`;
const record = `fs.appendFileSync(${JSON.stringify("RECORD")}, JSON.stringify({args: process.argv.slice(2), cwd: process.cwd(), stdin: fs.readFileSync(0, 'utf8'), home: process.env.CODEX_HOME, files: fs.readdirSync(process.env.CODEX_HOME), auth: fs.readFileSync(process.env.CODEX_HOME + '/auth.json', 'utf8'), key: process.env.OPENAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY}) + '\\n');\n`;
async function recordings() {
  return (await readFile(join(root, "record"), "utf8"))
    .trim()
    .split("\n")
    .map(
      (line) =>
        JSON.parse(line) as {
          args: string[];
          cwd: string;
          stdin: string;
          home: string;
          files: string[];
          auth: string;
          key?: string;
          anthropic?: string;
        },
    );
}
function adapter(): CodexAgentAdapter {
  return new CodexAgentAdapter({ env });
}

describe("Codex CLI adapter (only a mocked executable)", () => {
  it("uses identical model, effort, sandbox, prompt and limits apart from Cortex MCP flags and pack", async () => {
    await fake(
      record.replace("RECORD", join(root, "record")) +
        solve +
        emit({ type: "turn.started" }) +
        completed() +
        completed(),
    );
    const contexts: string[] = [];
    const workspaces: string[] = [];
    const native = adapter();
    const observed: AgentAdapter = {
      name: "codex",
      async run(t, c) {
        contexts.push(renderTaskPrompt(t.prompt, c));
        workspaces.push(c.workspace);
        expect(c.config).toMatchObject({
          model: "test-model",
          effort: "medium",
          permissions: "workspace-write",
          attemptTimeoutMs: 3000,
          maxAttempts: 100,
        });
        const result = await native.run(t, c);
        expect(await readdir(c.workspace)).not.toContain("check-leak.txt");
        if (c.configuration === "cortex") {
          // MCP's workspace store really holds the pack's original evidence.
          const store = new EvidenceStore(c.workspace);
          try {
            expect(store.get("input.txt")?.content).toBe("hello\n");
          } finally {
            store.close();
          }
        }
        return result;
      },
    };
    const attempts = await runTasks([task], observed, config);
    const [baseline, cortex] = await recordings();
    expect(baseline!.args.slice(0, -1)).toEqual([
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
    expect(baseline!.args.join(" ")).not.toContain("mcp_servers");
    const common = cortex!.args
      .slice(0, -1)
      .filter(
        (arg, index, args) =>
          !arg.startsWith("mcp_servers.") &&
          !(arg === "-c" && args[index + 1]?.startsWith("mcp_servers.")),
      );
    expect(common).toEqual(baseline!.args.slice(0, -1));
    expect(cortex!.args).toContain(
      `mcp_servers.cortex.command=${JSON.stringify(env.CORTEX_BENCH_MCP_BIN)}`,
    );
    expect(cortex!.args).toContain(
      `mcp_servers.cortex.args=${JSON.stringify([workspaces[1]])}`,
    );
    expect(baseline!.args.at(-1)).toBe(task.prompt);
    expect(cortex!.args.at(-1)).toBe(contexts[1]);
    expect(contexts[1]).toMatch(
      /^Copy input.txt into answer.txt.\n\nCortex selected/,
    );
    for (const call of [baseline!, cortex!]) {
      expect(call.stdin).toBe("");
      expect(call.files).toEqual(["auth.json"]);
      expect(call.auth).toBe('{"fake":"offline-login"}');
      expect(call.key).toBeUndefined();
      expect(call.anthropic).toBeUndefined();
      expect(call.cwd).toMatch(/cortex-bench-.*\/workspace$/);
      await expect(access(call.cwd)).rejects.toThrow();
      await expect(access(call.home)).rejects.toThrow();
    }
    expect(baseline!.home).not.toBe(cortex!.home);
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
    expect(markdown).toContain("cortex Reasoning output tokens");
    expect(markdown).toContain("Subscription runs have no per-call bill");
    await expect(
      access(join(task.directory!, "check-marker")),
    ).rejects.toThrow();
  });

  it("shares baseline prompt for a Cortex noop and gives every cold attempt its own nonce", async () => {
    await fake(
      record.replace("RECORD", join(root, "record")) + solve + completed(),
    );
    const attempts = await runTasks([task], adapter(), {
      ...config,
      contextBudget: "adaptive",
      coldCache: true,
      repeats: 2,
    });
    const calls = await recordings();
    const prompts = calls.map((c) => c.args.at(-1)!);
    expect(new Set(prompts).size).toBe(4);
    for (const prompt of prompts)
      expect(prompt.replace(/^Attempt nonce: [^\n]+\n\n/, "")).toBe(
        task.prompt,
      );
    expect(attempts.filter((a) => a.noop)).toHaveLength(2);
    expect(
      calls.filter((c) =>
        c.args.some((a) => a.startsWith("mcp_servers.cortex.command=")),
      ),
    ).toHaveLength(2);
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

  it("counts recoveries performed through the MCP workspace store", async () => {
    const core = new URL("../../core/dist/index.js", import.meta.url).href;
    await fake(`(async () => {
      ${solve}
      if (process.argv.some((arg) => arg.startsWith('mcp_servers.cortex.command='))) {
        const { EvidenceStore } = await import(${JSON.stringify(core)});
        const store = new EvidenceStore(process.cwd());
        store.recover(store.getOriginal('input.txt').handle);
        store.close();
      }
      ${completed()}
    })().catch(() => process.exit(1));`);
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts.map((a) => a.recoveries)).toEqual([0, 1]);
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
        env: { ...env, CORTEX_BENCH_CODEX_BIN: join(root, "missing") },
      }),
      config,
    );
    expect(missing).toHaveLength(1);
    expect(missing[0]!.error).toContain("Cannot start the Codex binary");
  });

  it("kills the process group on timeout and preserves completed usage", async () => {
    const pidFile = join(root, "pids");
    await fake(
      completed() +
        `const {spawn} = require('node:child_process'); const descendant = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], {stdio:'inherit'}); fs.appendFileSync(${JSON.stringify(pidFile)}, JSON.stringify([process.pid, descendant.pid]) + '\\n'); setInterval(()=>{},1000);`,
    );
    const attempts = await runTasks([task], adapter(), {
      ...config,
      attemptTimeoutMs: 1500,
    });
    for (const attempt of attempts)
      expect(attempt).toMatchObject({
        passed: false,
        reason: "timeout",
        inputTokens: 1000,
        turns: 1,
        error: "Codex attempt exceeded 1500 ms wall-time limit",
      });
    const pids = (await readFile(pidFile, "utf8"))
      .trim()
      .split("\n")
      .flatMap((s) => JSON.parse(s) as number[]);
    for (const pid of pids) expect(() => process.kill(pid, 0)).toThrow();
  }, 10_000);

  it("runs isolated checks at turn boundaries and stops on pass", async () => {
    await fake(solve + completed() + `setInterval(()=>{},1000);`);
    const attempts = await runTasks([task], adapter(), {
      ...config,
      stopOnPass: true,
      attemptTimeoutMs: 2000,
    });
    expect(attempts.every((a) => a.passed && a.turns === 1)).toBe(true);
  });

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
  ])("rejects unsafe limits before spawning: %j", async (patch) => {
    await expect(
      runTasks([task], adapter(), { ...config, ...patch }),
    ).rejects.toThrow();
    await expect(access(binary)).rejects.toThrow();
  });

  it("rejects project Codex configuration so baseline cannot inherit MCP servers", async () => {
    await mkdir(join(task.fixture, ".codex"));
    const attempts = await runTasks([task], adapter(), config);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]!.error).toContain("must not contain .codex");
  });

  it("supports read-only sandbox settings equally on both sides", async () => {
    await fake(record.replace("RECORD", join(root, "record")) + completed());
    await runTasks([task], adapter(), { ...config, permissions: "read-only" });
    for (const call of await recordings())
      expect(call.args[call.args.indexOf("-s") + 1]).toBe("read-only");
  });
});

it("dry-runs the actual CLI against the fake binary and produces an estimated side-by-side report", async () => {
  await fake(solve + completed());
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
    effort: "high",
    attemptTimeoutMs: 3000,
    maxAttempts: 2,
  });
  expect(report.attempts).toHaveLength(2);
  expect(report.attempts.every((a) => a.passed)).toBe(true);
  expect(stdout).toContain("baseline Estimated total cost (USD)");
  expect(stdout).toContain("cortex Estimated total cost (USD)");
  expect(stdout).toContain("Subscription runs have no per-call bill");
});

it("kills an active Codex process and cleans the attempt on CLI SIGTERM", async () => {
  const marker = join(root, "ready");
  await fake(
    `fs.writeFileSync(${JSON.stringify(marker)}, JSON.stringify({pid: process.pid, cwd: process.cwd()})); setInterval(()=>{},1000);`,
  );
  const pricing = join(root, "pricing.json");
  await writeFile(pricing, JSON.stringify({ "test-model": rates }));
  const child = spawn(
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
      "low",
      "--pricing",
      pricing,
    ],
    { env, stdio: "ignore" },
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
    child.kill("SIGTERM");
    expect(await closed).toBe(143);
    expect(() => process.kill(state!.pid, 0)).toThrow();
    await expect(access(state!.cwd)).rejects.toThrow();
  } finally {
    child.kill("SIGKILL");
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
      "--budget-usd",
      "1",
    ],
    "Codex cannot enforce --budget-usd",
  ],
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
