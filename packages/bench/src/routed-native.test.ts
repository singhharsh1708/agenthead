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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { runCli } from "./cli.js";
import { calculateCost, type PricingTable } from "./pricing.js";
import { type Report } from "./report.js";
import { parseBenchRouting, type BenchRouting } from "./routing-config.js";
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
if (/^(Implement|Fix the review)/.test(prompt)) {
  fs.writeFileSync('value.txt', 'fixed');
  result = 'Implemented';
} else if (prompt.startsWith('Independently')) {
  fs.writeFileSync('value.txt', 'verifier-only');
  result = 'Inspected value.txt; the fix is correct.\nCHECK: {"command":"local check","exitCode":0,"output":"passed"}\nVERDICT: SHIP';
}
if (kind === 'claude') {
  console.log(JSON.stringify({type: 'result', result, total_cost_usd: 999,
    usage: {input_tokens: 100, output_tokens: 12, cache_read_input_tokens: 20, cache_creation_input_tokens: 5}}));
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
        expect(call.prompt.includes("AgentHead selected this context")).toBe(
          attempt.configuration === "agenthead",
        );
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
          expect(call.args).toContain("--no-session-persistence");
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
      call.prompt.startsWith("Independently"),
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
  const verifier = calls.find((call) =>
    call.prompt.startsWith("Independently"),
  )!;
  expect(JSON.parse(value(verifier, "--settings")!).sandbox).toEqual(
    sandboxSettings.sandbox,
  );
});
