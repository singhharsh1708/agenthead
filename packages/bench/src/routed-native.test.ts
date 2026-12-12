import {
  executablePath,
  writeNodeExecutable,
  readStdin,
} from "../../../test/helpers.js";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCli } from "./cli.js";
import { calculateCost, type PricingTable } from "./pricing.js";
import { type Report } from "./report.js";
import { parseBenchRouting, type BenchRouting } from "./routing-config.js";
import { verifierPreflight } from "./preflight.js";
import { RoutedAgentAdapter, rulePath } from "./routed.js";
import { runTasks } from "./runner.js";
import { loadTasks } from "./tasks.js";

const claudeModels = [
  "claude-haiku-5-5",
  "claude-sonnet-5-5",
  "claude-opus-5-5",
] as const;
// Deliberately synthetic: routed runs must use --pricing, never SDK defaults
// or the CLI's total_cost_usd (which can reflect different billing).
const pricing: PricingTable = Object.fromEntries(
  [...claudeModels, "gpt-6.2-astra"].map((model, index) => [
    model,
    {
      input: 11 + index,
      cached: 3 + index,
      cacheWrite: 17 + index,
      output: 23 + index,
    },
  ]),
);
const claudeUsage = {
  inputTokens: 125,
  cachedTokens: 20,
  cacheWriteTokens: 5,
  outputTokens: 12,
};
const codexUsage = {
  inputTokens: 100,
  cachedTokens: 20,
  cacheWriteTokens: 0,
  outputTokens: 12,
  reasoningTokens: 4,
};
const sandboxSettings = {
  sandbox: {
    enabled: true,
    failIfUnavailable: true,
    autoAllowBashIfSandboxed: true,
    allowUnsandboxedCommands: false,
    filesystem: { disabled: false },
    network: { allowedDomains: [], strictAllowlist: true },
  },
};
interface Call {
  kind: "claude" | "codex";
  args: string[];
  prompt: string;
  cwd: string;
  store: string;
  context: string;
  codexHome: string;
  codexConfig?: string;
  codexFiles?: string[];
}
let directory: string;
let log: string;
let mcp: string;
let output: string[];
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "bench-routed-native-"));
  log = join(directory, "calls.jsonl");
  mcp = join(directory, "fake agenthead mcp");
  const fixture = join(directory, "set/task/fixture");
  await mkdir(fixture, { recursive: true });
  await writeFile(join(fixture, "value.txt"), "broken");
  // Project MCP/settings must not reach baseline either.
  await mkdir(join(fixture, ".claude"));
  await writeFile(
    join(fixture, ".claude/settings.json"),
    '{"model":"personal-model"}',
  );
  await writeFile(
    join(fixture, ".mcp.json"),
    '{"mcpServers":{"personal":{"command":"never-run"}}}',
  );
  await writeFile(
    join(directory, "set/task/check.cjs"),
    "process.exit(require('node:fs').readFileSync('value.txt', 'utf8') === 'fixed' ? 0 : 1);",
  );
  await writeFile(
    join(directory, "set/task/task.json"),
    JSON.stringify({
      id: "task",
      group: "coding",
      prompt: "Fix value.txt",
      fixture: "fixture",
      check: ["node", "{taskDir}/check.cjs"],
    }),
  );
  const login = join(directory, "codex-login");
  await mkdir(login);
  await writeFile(join(login, "auth.json"), '{"token":"offline-login"}');
  await writeFile(
    join(login, "config.toml"),
    '[mcp_servers.personal]\ncommand="never-run"\n',
  );
  const claudeConfig = join(directory, "claude-login");
  await mkdir(claudeConfig);
  await writeFile(
    join(claudeConfig, "settings.json"),
    '{"model":"personal-model"}',
  );
  vi.stubEnv("CLAUDE_CONFIG_DIR", claudeConfig);
  vi.stubEnv("CODEX_HOME", login);
  vi.stubEnv("AGENTHEAD_BENCH_MCP_BIN", mcp);
  for (const kind of ["claude", "codex"] as const) {
    const binary = executablePath(join(directory, `fake ${kind}`));
    vi.stubEnv(`AGENTHEAD_BENCH_${kind.toUpperCase()}_BIN`, binary);
    writeNodeExecutable(
      binary,
      String.raw`
(async () => {
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
const probe = args.at(-1) === 'status';
${readStdin}
const prompt = stdin;
const kind = ${JSON.stringify(kind)};
const home = process.env.CODEX_HOME;
const config = home && path.join(home, 'config.toml');
fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({
  kind, args, prompt, cwd: process.cwd(),
  store: process.env.AGENTHEAD_BENCH_STORE,
  context: process.env.AGENTHEAD_BENCH_CONTEXT,
  codexHome: home,
  codexConfig: kind === 'codex' && fs.existsSync(config) ? fs.readFileSync(config, 'utf8') : undefined,
  codexFiles: kind === 'codex' ? fs.readdirSync(home) : undefined,
}) + '\n');
if (probe) {
  console.log(JSON.stringify({statusVersion: 3, supported: true,
    enabled: process.env.BENCH_TEST_SANDBOX !== 'unavailable',
    unavailableReason: null, strictMode: true, filesystemPolicy: 'strict',
    autoAllowBashIfSandboxed: true}));
  process.exit(0);
}
let result = 'Plan: fix value.txt';
if (prompt.includes('rev-parse HEAD')) {
  // Like the real wrapper, which diffs its working directory against the
  // instance's checkout: only a copy of that checkout works.
  result = process.env.BENCH_TEST_BLIND ? "bwrap: No permissions"
    : fs.existsSync('pkg/mod.py') && !fs.existsSync('probe.txt') ? 'a'.repeat(40)
    : 'error: patch does not apply';
} else if (prompt.includes('cat probe.txt')) {
  result = process.env.BENCH_TEST_BLIND
    ? "I couldn't run any checks: apply-seccomp: write /proc/self/setgroups (nested userns is capability-restricted): Permission denied"
    : fs.readFileSync('probe.txt', 'utf8').trim();
} else if (/^(Implement the task|Fix the review)/m.test(prompt)) {
  fs.writeFileSync('value.txt', 'fixed');
  result = 'Implemented';
} else if (/^Independently/m.test(prompt)) {
  fs.writeFileSync('value.txt', 'verifier-only');
  const blocked = path.join(path.dirname(${JSON.stringify(log)}), 'blocked');
  const block = process.env.BENCH_TEST_BLOCK_ONCE && prompt.includes('AgentHead selected') && !fs.existsSync(blocked);
  if (block) fs.writeFileSync(blocked, '1');
  result = 'Inspected value.txt; the fix is ' + (block ? 'wrong' : 'correct') + '.\nCHECK: {"command":"local check","exitCode":' + (block ? 1 : 0) + ',"output":"x"}\nVERDICT: ' + (block ? 'BLOCK' : 'SHIP');
}
if (kind === 'claude') {
  // Like Claude Code 2.1.328: the session id is echoed, usage is this call alone, and modelUsage and the cost are session totals.
  const at = args.indexOf('--resume') >= 0 ? args.indexOf('--resume') : args.indexOf('--session-id');
  const session = at >= 0 ? args[at + 1] : undefined;
  let turns = 1;
  if (session) {
    const file = path.join(path.dirname(${JSON.stringify(log)}), 'session-' + session);
    fs.appendFileSync(file, 'x');
    turns = fs.readFileSync(file, 'utf8').length;
  }
  console.log(JSON.stringify({type: 'result', result, session_id: session, total_cost_usd: 999 * turns,
    usage: {input_tokens: 100, output_tokens: 12, cache_read_input_tokens: 20, cache_creation_input_tokens: 5},
    modelUsage: {'claude-sonnet-5-5': {inputTokens: 100 * turns, outputTokens: 12 * turns, cacheReadInputTokens: 20 * turns, cacheCreationInputTokens: 5 * turns}}}));
} else {
  console.log(JSON.stringify({type: 'item.completed', item: {type: 'agent_message', text: result}}));
  console.log(JSON.stringify({type: 'turn.completed', usage: {input_tokens: 100, output_tokens: 12, cached_input_tokens: 20, reasoning_output_tokens: 4}}));
}
if (process.env.BENCH_TEST_FAIL === kind) process.exitCode = 7;
})().catch(error => { console.error(error); process.exitCode = 1; });
`,
    );
  }
  output = [];
  vi.spyOn(process.stdout, "write").mockImplementation((chunk) => {
    output.push(String(chunk));
    return true;
  });
});
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

const target = (model: string, effort = "high") => ({
  agent: model.startsWith("claude-") ? "claude-code" : "codex",
  model,
  effort,
});
async function run(
  mode: "team" | "single",
  routing: BenchRouting,
  extra: string[] = [],
) {
  const routes = join(directory, "routing.json");
  const prices = join(directory, "pricing.json");
  const reportPath = join(directory, "report.json");
  await writeFile(routes, JSON.stringify(routing));
  await writeFile(prices, JSON.stringify(pricing));
  await runCli([
    "run",
    "--agent",
    mode,
    "--routing",
    routes,
    "--pricing",
    prices,
    "--tasks",
    join(directory, "set"),
    "--context-budget",
    "4000",
    "--max-rounds",
    "0",
    "--out",
    reportPath,
    ...extra,
  ]);
  const report = JSON.parse(await readFile(reportPath, "utf8")) as Report;
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call);
  return {
    report,
    calls,
    agents: calls.filter((call) => call.args.at(-1) !== "status"),
  };
}
const value = (call: Call, flag: string) =>
  call.args[call.args.indexOf(flag) + 1];

it.each([
  ["team", "claude"],
  ["team", "mixed"],
  ...claudeModels.map((model) => ["single", model] as const),
] as const)(
  "runs native %s routing (%s) with isolated sessions, packs and supplied prices",
  async (mode, selection) => {
    const routing = parseBenchRouting(
      mode === "single"
        ? {
            plan: target(selection, "low"),
            implement: target(selection),
            verify: target(selection, "medium"),
          }
        : {
            plan: target(claudeModels[0], "low"),
            implement: target(claudeModels[1]),
            verify: target(
              selection === "mixed" ? "gpt-6.2-astra" : claudeModels[2],
              "medium",
            ),
          },
    );
    const { report, calls, agents } = await run(
      mode as "team" | "single",
      routing,
      ["--repeats", "2"],
    );
    expect(report.attempts).toHaveLength(4);
    expect(agents).toHaveLength(12);
    const sessions = new Set<string>();
    const nonces = new Set<string>();
    for (let index = 0; index < report.attempts.length; index++) {
      const attempt = report.attempts[index]!;
      expect(attempt.passed, JSON.stringify(attempt)).toBe(true);
      expect(attempt.conductor).toMatchObject({
        status: "ship",
        estimatedUsage: false,
      });
      let expectedCost = 0;
      const group = agents.slice(index * 3, index * 3 + 3);
      expect(group[2]!.cwd).not.toBe(group[1]!.cwd);
      const nonce = group[0]!.prompt.match(/Attempt nonce: ([^\n]+)/)![1]!;
      nonces.add(nonce);
      for (let roleIndex = 0; roleIndex < 3; roleIndex++) {
        const role = (["plan", "implement", "verify"] as const)[roleIndex]!;
        const call = group[roleIndex]!;
        const route = routing[role];
        expect(value(call, call.kind === "claude" ? "--model" : "-m")).toBe(
          route.model,
        );
        expect(call.prompt).toContain(`Attempt nonce: ${nonce}`);
        // The full pack goes to the planner and the first implement call; the
        // verifier gets a short summary of it.
        expect(call.prompt.includes("AgentHead selected this context")).toBe(
          attempt.configuration === "agenthead" && role !== "verify",
        );
        expect(
          call.prompt.includes(
            "AgentHead selected context from the repository",
          ),
        ).toBe(attempt.configuration === "agenthead" && role === "verify");
        const usage = call.kind === "claude" ? claudeUsage : codexUsage;
        const cost = calculateCost(usage, pricing[route.model]!);
        expectedCost += cost;
        expect(attempt.conductor!.calls[roleIndex]).toMatchObject({
          agent: route.agent,
          model: route.model,
          usage,
          cost,
        });
        if (call.kind === "claude") {
          expect(value(call, "--effort")).toBe(route.effort);
          expect(value(call, "--setting-sources")).toBe("");
          // Only the implementer keeps its session, so a fix round could resume it.
          expect(call.args.includes("--no-session-persistence")).toBe(
            role !== "implement",
          );
          expect(call.args).not.toContain("--resume");
          expect(call.args).toContain("--strict-mcp-config");
          const session = value(call, "--session-id")!;
          expect(session).toMatch(/^[\da-f-]{36}$/);
          expect(sessions.has(session)).toBe(false);
          sessions.add(session);
          expect(JSON.parse(value(call, "--mcp-config")!)).toEqual({
            mcpServers:
              attempt.configuration === "agenthead"
                ? { agenthead: { command: mcp, args: [call.store] } }
                : {},
          });
          expect(value(call, "--permission-mode")).toBe(
            role === "plan" ? "plan" : "acceptEdits",
          );
          if (role === "verify")
            expect(JSON.parse(value(call, "--settings")!)).toEqual(
              sandboxSettings,
            );
        } else {
          expect(call.args).toContain(`model_reasoning_effort=${route.effort}`);
          expect(call.codexHome).not.toBe(process.env.CODEX_HOME);
          expect(call.codexFiles).toEqual(
            attempt.configuration === "agenthead"
              ? ["auth.json", "config.toml"]
              : ["auth.json"],
          );
          if (attempt.configuration === "agenthead")
            expect(call.codexConfig).toContain(JSON.stringify(mcp));
          await expect(access(call.codexHome)).rejects.toThrow();
        }
        await expect(access(call.cwd)).rejects.toThrow();
      }
      expect(attempt.cost).toBeCloseTo(expectedCost, 12);
    }
    expect(nonces.size).toBe(4);
    for (const probe of calls.filter((call) => call.args.at(-1) === "status")) {
      expect(value(probe, "--setting-sources")).toBe("");
      expect(JSON.parse(value(probe, "--settings")!)).toEqual(sandboxSettings);
    }
  },
  30_000,
);

it.each(["unavailable", "read-only"])(
  "keeps Claude verifier fallback safe for %s",
  async (selection) => {
    if (selection === "unavailable")
      vi.stubEnv("BENCH_TEST_SANDBOX", "unavailable");
    const route = target(claudeModels[1]);
    const { agents, calls } = await run(
      "single",
      parseBenchRouting({ plan: route, implement: route, verify: route }),
      selection === "read-only" ? ["--permissions", "read-only"] : [],
    );
    for (const call of agents.filter((call) =>
      /^Independently/m.test(call.prompt),
    )) {
      expect(value(call, "--permission-mode")).toBe("plan");
      expect(value(call, "--setting-sources")).toBe("");
      expect(call.args).not.toContain("--allowedTools");
      if (selection === "unavailable")
        expect(value(call, "--disallowedTools")).toBe("Bash");
    }
    expect(calls.filter((call) => call.args.at(-1) === "status")).toHaveLength(
      selection === "read-only" ? 0 : 2,
    );
  },
);

it("retains parsed Claude spend after a native failure", async () => {
  vi.stubEnv("BENCH_TEST_FAIL", "claude");
  const route = target(claudeModels[2]);
  const { report } = await run(
    "single",
    parseBenchRouting({ plan: route, implement: route, verify: route }),
  );
  for (const attempt of report.attempts) {
    expect(attempt).toMatchObject({
      passed: false,
      reason: "agent_error",
      inputTokens: 125,
      cachedTokens: 20,
      cacheWriteTokens: 5,
      outputTokens: 12,
    });
    expect(attempt.cost).toBeCloseTo(
      calculateCost(claudeUsage, pricing[route.model]!),
      12,
    );
  }
});

it("describes native routed agents and separate pricing in run --help", async () => {
  await runCli(["run", "--help"]);
  const help = output.join("");
  expect(help).toContain("codex or claude-code");
  expect(help).toContain("claude-haiku-5-5");
  expect(help).toContain("--pricing");
  expect(help).toContain("AGENTHEAD_BENCH_CLAUDE_BIN");
});

it("gives every Claude call deny rules for the guarded paths, merged into the verifier's sandbox settings", async () => {
  const route = target(claudeModels[1]);
  const routing = parseBenchRouting({
    plan: route,
    implement: route,
    verify: route,
  });
  const guarded = join(directory, "grading-only");
  const attempts = await runTasks(
    await loadTasks(join(directory, "set")),
    new RoutedAgentAdapter("single"),
    {
      agent: "single",
      model: route.model,
      routing,
      pricing,
      rates: pricing[route.model]!,
      repeats: 1,
      budget: Infinity,
      permissions: "workspace-write",
      checkTimeoutMs: 10_000,
      contextBudget: 4000,
      maxRounds: 0,
      configurations: ["baseline"],
      leakGuard: { canary: "agenthead-canary-xyz", paths: [guarded] },
    },
  );
  expect(attempts[0]!.passed).toBe(true);
  expect(attempts[0]!.conductor!.contamination).toBeUndefined();
  const calls = (await readFile(log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as Call)
    .filter((call) => call.args.at(-1) !== "status");
  expect(calls).toHaveLength(3);
  for (const call of calls) {
    const settings = JSON.parse(value(call, "--settings")!);
    expect(call.args.filter((arg) => arg === "--settings")).toHaveLength(1);
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        `Read(${rulePath(guarded)}/**)`,
        `Grep(${rulePath(guarded)}/**)`,
        `Glob(${rulePath(guarded)}/**)`,
        `Edit(${rulePath(guarded)}/**)`,
      ]),
    );
    expect(value(call, "--setting-sources")).toBe("");
  }
  const verifier = calls.find((call) => /^Independently/m.test(call.prompt))!;
  expect(JSON.parse(value(verifier, "--settings")!).sandbox).toEqual(
    sandboxSettings.sandbox,
  );
});

describe("verifier sandbox and pack roles on the command line", () => {
  const route = target(claudeModels[1]);
  const single = () =>
    parseBenchRouting({ plan: route, implement: route, verify: route });
  const verifierCalls = (agents: Call[]) =>
    agents.filter((call) => /^Independently/m.test(call.prompt));

  it("runs the verifier unsandboxed with --verifier-sandbox off, and records it", async () => {
    const { report, calls, agents } = await run("single", single(), [
      "--verifier-sandbox",
      "off",
    ]);
    expect(calls.some((call) => call.args.at(-1) === "status")).toBe(false);
    expect(verifierCalls(agents)).toHaveLength(2);
    for (const call of verifierCalls(agents)) {
      expect(value(call, "--allowedTools")).toBe("Bash");
      expect(JSON.parse(value(call, "--settings")!).sandbox).toEqual({
        enabled: false,
      });
      expect(value(call, "--permission-mode")).toBe("acceptEdits");
    }
    // Planner and implementer calls are unchanged.
    for (const call of agents.filter(
      (call) => !/^Independently/m.test(call.prompt),
    ))
      expect(call.args).not.toContain("--allowedTools");
    expect(report.config.verifierSandbox).toBe("off");
    expect(
      report.attempts.every((a) => a.conductor!.verifierSandbox === "off"),
    ).toBe(true);
  });

  it("takes AGENTHEAD_BENCH_CI=1 as off, and lets the flag say on", async () => {
    vi.stubEnv("AGENTHEAD_BENCH_CI", "1");
    const off = await run("single", single());
    expect(off.report.config.verifierSandbox).toBe("off");
    expect(off.calls.some((call) => call.args.at(-1) === "status")).toBe(false);
    await rm(log);
    const on = await run("single", single(), ["--verifier-sandbox", "on"]);
    expect(on.report.config.verifierSandbox).toBe("on");
    expect(on.calls.some((call) => call.args.at(-1) === "status")).toBe(true);
    for (const call of verifierCalls(on.agents))
      expect(JSON.parse(value(call, "--settings")!).sandbox).toEqual(
        sandboxSettings.sandbox,
      );
  });

  it("keeps the sandbox on, and says nothing about it in the config, by default", async () => {
    const { report, agents } = await run("single", single());
    expect(report.config.verifierSandbox).toBeUndefined();
    expect(
      report.attempts.every((a) => a.conductor!.verifierSandbox === "on"),
    ).toBe(true);
    for (const call of verifierCalls(agents))
      expect(call.args).not.toContain("--allowedTools");
  });

  it("rejects unknown values, and these options for other agents", async () => {
    await expect(
      run("single", single(), ["--verifier-sandbox", "maybe"]),
    ).rejects.toThrow("--verifier-sandbox must be on or off");
    await expect(
      run("single", single(), ["--pack-roles", "review"]),
    ).rejects.toThrow("--pack-roles must be");
    await expect(
      runCli(["run", "--agent", "fake", "--pack-roles", "all"]),
    ).rejects.toThrow("require --agent team or single");
    await expect(
      runCli(["run", "--agent", "fake", "--verifier-sandbox", "off"]),
    ).rejects.toThrow("require --agent team or single");
  });

  it("sends the full pack to the verifier too with --pack-roles all", async () => {
    const roles = ["--pack-roles", "all", "--context-budget", "4000"];
    const all = await run("single", single(), roles);
    expect(all.report.config.packRoles).toEqual([
      "plan",
      "implement",
      "fix",
      "verify",
    ]);
    const packedVerify = (agents: Call[]) =>
      verifierCalls(agents).filter((call) =>
        call.prompt.includes("AgentHead selected this context"),
      );
    expect(packedVerify(all.agents)).toHaveLength(1);
    await rm(log);
    const lean = await run("single", single(), [
      "--pack-roles",
      "plan,implement",
    ]);
    expect(lean.report.config.packRoles).toEqual(["plan", "implement"]);
    expect(packedVerify(lean.agents)).toHaveLength(0);
  });

  it("with the sandbox off, also denies Bash commands that name a guarded path", async () => {
    const guarded = join(directory, "grading-only");
    const attempts = await runTasks(
      await loadTasks(join(directory, "set")),
      new RoutedAgentAdapter("single"),
      {
        agent: "single",
        model: route.model,
        routing: single(),
        pricing,
        rates: pricing[route.model]!,
        repeats: 1,
        budget: Infinity,
        permissions: "workspace-write",
        checkTimeoutMs: 10_000,
        contextBudget: 4000,
        maxRounds: 0,
        configurations: ["baseline"],
        verifierSandbox: "off",
        leakGuard: { canary: "agenthead-canary-xyz", paths: [guarded] },
      },
    );
    expect(attempts[0]!.passed).toBe(true);
    const calls = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Call);
    const verifier = calls.find((call) => /^Independently/m.test(call.prompt))!;
    const settings = JSON.parse(value(verifier, "--settings")!);
    expect(settings.sandbox).toEqual({ enabled: false });
    expect(settings.permissions.deny).toEqual(
      expect.arrayContaining([
        `Read(${rulePath(guarded)}/**)`,
        `Bash(*${guarded}*)`,
      ]),
    );
    // Only the verifier runs Bash, so only its settings carry the Bash rule.
    for (const call of calls.filter((call) => call !== verifier))
      expect(
        JSON.parse(value(call, "--settings")!).permissions.deny.some(
          (rule: string) => rule.startsWith("Bash"),
        ),
      ).toBe(false);
  });
});

describe("verifier-preflight", () => {
  afterEach(() => {
    process.exitCode = undefined;
  });

  it("passes when the verifier runs a command, in either sandbox mode", async () => {
    for (const mode of ["on", "off"]) {
      await rm(log, { force: true });
      await runCli(["verifier-preflight", "--verifier-sandbox", mode]);
      expect(process.exitCode).toBeUndefined();
      expect(output.join("")).toContain(
        `Verifier preflight passed (verifier sandbox ${mode})`,
      );
      const calls = (await readFile(log, "utf8"))
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line) as Call)
        .filter((call) => call.args.at(-1) !== "status");
      // One call, with the verifier's settings and no MCP servers.
      expect(calls).toHaveLength(1);
      expect(calls[0]!.prompt).toContain("cat probe.txt");
      expect(value(calls[0]!, "--setting-sources")).toBe("");
      expect(JSON.parse(value(calls[0]!, "--mcp-config")!)).toEqual({
        mcpServers: {},
      });
    }
  });

  it("fails with the verifier's own words when it cannot run a command", async () => {
    vi.stubEnv("BENCH_TEST_BLIND", "1");
    await runCli(["verifier-preflight"]);
    expect(process.exitCode).toBe(1);
    expect(output.join("")).toContain("Verifier preflight failed");
    expect(output.join("")).toContain("apply-seccomp");
  });

  it("fails when the verifier only claims to have run it", async () => {
    // The reply must hold the random token from probe.txt.
    const outcome = await verifierPreflight({
      sandbox: "off",
      adapter: {
        name: "claude",
        run: async () => ({
          exitCode: 0,
          changedFiles: [],
          timedOut: false,
          stdoutTail: "",
          stderrTail: "",
          finalMessage: "ok",
        }),
      },
    });
    expect(outcome.ok).toBe(false);
  });

  it("with --exec-wrapper runs git through the wrapper, with Bash limited to it", async () => {
    const wrapper = join(directory, "exec", "preflight", "run-in-image");
    // What exec-check --keep records beside the wrapper: the kept instance's checkout.
    const fixture = join(directory, "kept-fixture");
    await mkdir(join(fixture, "pkg"), { recursive: true });
    await writeFile(join(fixture, "pkg", "mod.py"), "x = 1\n");
    await mkdir(join(directory, "exec", "preflight"), { recursive: true });
    await writeFile(
      join(directory, "exec", "preflight", "fixture"),
      `${fixture}\n`,
    );
    await runCli([
      "verifier-preflight",
      "--verifier-sandbox",
      "off",
      "--exec-wrapper",
      wrapper,
    ]);
    expect(process.exitCode).toBeUndefined();
    expect(output.join("")).toContain("Bash limited to the exec wrapper");
    const call = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Call)
      .find((entry) => entry.args.at(-1) !== "status")!;
    expect(call.prompt).toContain(`${wrapper} git rev-parse HEAD`);
    // It ran in a copy of the kept checkout, not in the checkout itself or elsewhere.
    expect(call.cwd).not.toBe(fixture);
    await expect(access(fixture)).resolves.toBeUndefined();
    expect(value(call, "--allowedTools")).toBe(`Bash(${wrapper} *)`);
    expect(call.args).not.toContain("Bash");
    // The sandbox cannot reach Docker.
    await expect(
      runCli([
        "verifier-preflight",
        "--verifier-sandbox",
        "on",
        "--exec-wrapper",
        wrapper,
      ]),
    ).rejects.toThrow("needs the verifier sandbox off");
    // Without the recorded checkout there is nothing to run the wrapper in.
    await rm(join(directory, "exec", "preflight", "fixture"));
    await expect(
      runCli([
        "verifier-preflight",
        "--verifier-sandbox",
        "off",
        "--exec-wrapper",
        wrapper,
      ]),
    ).rejects.toThrow("kept instance's checkout");
    // A run in some other directory fails the way the real wrapper did in CI.
    const other = await mkdtemp(join(tmpdir(), "not-the-fixture-"));
    const outcome = await runCli([
      "verifier-preflight",
      "--verifier-sandbox",
      "off",
      "--exec-wrapper",
      wrapper,
      "--exec-workspace",
      other,
    ]).then(() => process.exitCode);
    expect(outcome).toBe(1);
    expect(output.join("")).toContain("patch does not apply");
    await rm(other, { recursive: true, force: true });
    process.exitCode = undefined;
    vi.stubEnv("BENCH_TEST_BLIND", "1");
    await runCli([
      "verifier-preflight",
      "--verifier-sandbox",
      "off",
      "--exec-wrapper",
      wrapper,
      "--exec-workspace",
      fixture,
    ]);
    expect(process.exitCode).toBe(1);
  });

  it("passes the deny paths of --home into the verifier's settings", async () => {
    const home = join(directory, "swebench-home");
    await runCli([
      "verifier-preflight",
      "--verifier-sandbox",
      "off",
      "--home",
      home,
    ]);
    const call = (await readFile(log, "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as Call)
      .find((entry) => entry.args.at(-1) !== "status")!;
    const deny = JSON.parse(value(call, "--settings")!).permissions.deny;
    expect(deny).toContain(`Read(${rulePath(home)}/**)`);
    expect(deny).toContain(`Bash(*${home}*)`);
  });
});

describe("session reuse and prompt order", () => {
  const solo = () => {
    const route = target(claudeModels[1]);
    return parseBenchRouting({ plan: route, implement: route, verify: route });
  };
  const claudeCalls = (calls: Call[]) =>
    calls.filter(
      (call) =>
        call.kind === "claude" &&
        call.args.at(-1) !== "status" &&
        call.context === "agenthead",
    );

  it("resumes the implementer's session for the fix round, bills only what that call added, and gives no other call the id", async () => {
    vi.stubEnv("BENCH_TEST_BLOCK_ONCE", "1");
    const { report, agents } = await run("single", solo(), [
      "--max-rounds",
      "1",
    ]);
    const claude = claudeCalls(agents);
    const roles = claude.map((call) =>
      /^Independently/m.test(call.prompt)
        ? "verify"
        : /^Plan this task/m.test(call.prompt)
          ? "plan"
          : /^Fix the review/m.test(call.prompt)
            ? "fix"
            : "implement",
    );
    expect(roles).toEqual(["plan", "implement", "verify", "fix", "verify"]);
    const sessionOf = (call: Call) =>
      value(call, "--session-id") ?? value(call, "--resume");
    const implement = claude[1]!;
    const fix = claude[3]!;
    expect(value(implement, "--session-id")).toMatch(/^[\da-f-]{36}$/);
    expect(implement.args).not.toContain("--no-session-persistence");
    // The fix call continues that exact session and sends no new id.
    expect(value(fix, "--resume")).toBe(value(implement, "--session-id"));
    expect(fix.args).not.toContain("--session-id");
    expect(fix.args).not.toContain("--continue");
    expect(fix.args).not.toContain("--no-session-persistence");
    expect(fix.prompt).toContain("Verifier findings:");
    expect(fix.prompt).not.toContain("AgentHead selected");
    expect(fix.prompt).not.toContain("Plan: fix value.txt");
    // The planner and both verifiers are fresh and non-persistent.
    for (const call of [claude[0]!, claude[2]!, claude[4]!]) {
      expect(call.args).toContain("--no-session-persistence");
      expect(call.args).not.toContain("--resume");
      expect(sessionOf(call)).not.toBe(sessionOf(implement));
    }
    const attempt = report.attempts.find(
      (a) => a.configuration === "agenthead",
    )!;
    const calls = attempt.conductor!.calls;
    const fixCall = calls.find(
      (call) => call.round === 1 && call.role === "implement",
    )!;
    // The CLI reported the whole conversation (twice the first call's usage); the call is billed the difference.
    expect(fixCall.usage).toEqual(claudeUsage);
    expect(fixCall.session).toEqual({
      requested: true,
      resumed: true,
      differenced: true,
    });
    // This fixture reports aggregate writes without their retention.
    expect(attempt.costLowerBound).toBe(true);
    expect(attempt.inputTokens).toBe(5 * 125);
  }, 30_000);

  it("starts every call fresh with --reuse-session off", async () => {
    vi.stubEnv("BENCH_TEST_BLOCK_ONCE", "1");
    const { report, agents } = await run("single", solo(), [
      "--max-rounds",
      "1",
      "--reuse-session",
      "off",
    ]);
    for (const call of claudeCalls(agents)) {
      expect(call.args).toContain("--no-session-persistence");
      expect(call.args).not.toContain("--resume");
    }
    expect(
      report.attempts
        .find((a) => a.configuration === "agenthead")!
        .conductor!.calls.every((call) => !call.session),
    ).toBe(true);
  }, 30_000);

  it("leads with each call's instruction under --prompt-order legacy, and with the task by default", async () => {
    const legacy = await run("single", solo(), ["--prompt-order", "legacy"]);
    expect(
      claudeCalls(legacy.agents).map((call) => call.prompt.split("\n")[0]),
    ).toEqual([
      expect.stringMatching(/^Plan this task/),
      expect.stringMatching(/^Implement the task/),
      expect.stringMatching(/^Independently review/),
    ]);
    const stable = await run("single", solo(), []);
    // A routed run records what it ran, so a saved report is never mistaken for an older one.
    expect(stable.report.config).toMatchObject({
      packSize: "adaptive",
      reuseSession: true,
      promptOrder: "stable",
    });
    for (const call of claudeCalls(stable.agents).slice(-3))
      expect(call.prompt.startsWith("Task:\nAttempt nonce: ")).toBe(true);
  }, 30_000);

  it("rejects the new switches on other agents and with bad values", async () => {
    await expect(runCli(["run", "--reuse-session", "on"])).rejects.toThrow(
      "require --agent team or single",
    );
    await expect(
      run("single", solo(), ["--reuse-session", "maybe"]),
    ).rejects.toThrow("--reuse-session must be on or off");
    await expect(
      run("single", solo(), ["--prompt-order", "random"]),
    ).rejects.toThrow("--prompt-order must be stable or legacy");
    await expect(
      run("single", solo(), ["--pack-size", "huge"]),
    ).rejects.toThrow("--pack-size must be one of");
  });
});
