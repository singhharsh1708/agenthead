import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  LocalModelManager,
  resetLocalGates,
  type AgentAdapter as NativeAdapter,
  type RunOptions,
} from "@agenthead/conductor";
import { fakeOllama, type FakeOllama } from "../../../test/fake-ollama.js";
import { parsePricingTable } from "@agenthead/core";
import { RoutedAgentAdapter } from "./routed.js";
import { parseBenchRouting } from "./routing-config.js";
import { renderMarkdown, buildReport } from "./report.js";
import { runTasks, type RunConfig } from "./runner.js";
import { loadTasks, type Task } from "./tasks.js";

const pricing = parsePricingTable({
  "qwen3:1.7b": {
    input: 0,
    output: 0,
    cached: 0,
    cacheWrite: 0,
    reference: { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 },
  },
  "claude-sonnet-5-5": { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 },
});
const usage = {
  inputTokens: 1000,
  outputTokens: 200,
  cachedTokens: 0,
  cacheWriteTokens: 0,
};

let directory: string;
let tasks: Task[];
let ollama: FakeOllama;
beforeEach(async () => {
  ollama = await fakeOllama({ loadMs: 900 });
  directory = await mkdtemp(join(tmpdir(), "bench-routed-local-"));
  const taskDir = join(directory, "set/task");
  await mkdir(join(taskDir, "fixture"), { recursive: true });
  await writeFile(join(taskDir, "fixture/value.txt"), "broken");
  await writeFile(
    join(taskDir, "check.mjs"),
    `import { readFileSync } from 'node:fs';\nprocess.exit(readFileSync('value.txt', 'utf8') === 'fixed' ? 0 : 1);`,
  );
  await writeFile(
    join(taskDir, "task.json"),
    JSON.stringify({
      id: "task",
      group: "coding",
      prompt: "Fix value.txt",
      fixture: "fixture",
      check: ["node", "{taskDir}/check.mjs"],
    }),
  );
  tasks = await loadTasks(join(directory, "set"));
});
afterEach(async () => {
  resetLocalGates();
  await ollama.close();
  await rm(directory, { recursive: true, force: true, maxRetries: 10 });
});

function adapters() {
  const seen: RunOptions[] = [];
  const handle = async (options: RunOptions) => {
    seen.push(options);
    expect(await readdir(options.cwd)).not.toContain("check.mjs");
    let finalMessage = "Plan: fix value.";
    if (options.role === "implement") {
      await writeFile(join(options.cwd, "value.txt"), "fixed");
      finalMessage = "Implemented.";
    } else if (options.role === "verify")
      finalMessage =
        'Inspected.\nCHECK: {"command":"check","exitCode":0,"output":"ok"}\nVERDICT: SHIP';
    return {
      exitCode: 0,
      usage,
      changedFiles: [],
      timedOut: false,
      finalMessage,
      stdoutTail: "",
      stderrTail: "",
    };
  };
  const codex: NativeAdapter = { name: "codex", run: handle };
  const claude: NativeAdapter = { name: "claude", run: handle };
  return { list: [codex, claude], seen };
}

describe("routed benchmark with a local model", () => {
  it("runs the local roles through the manager, records per-call local metrics and prices them at the reference rate", async () => {
    const routing = parseBenchRouting({
      plan: {
        agent: "codex",
        model: "qwen3:1.7b",
        effort: "high",
        provider: "ollama",
        baseUrl: ollama.url,
      },
      implement: {
        agent: "codex",
        model: "qwen3:1.7b",
        effort: "high",
        provider: "ollama",
        baseUrl: ollama.url,
      },
      verify: {
        agent: "claude-code",
        model: "claude-sonnet-5-5",
        effort: "high",
      },
    });
    const { list, seen } = adapters();
    const config: RunConfig = {
      agent: "team",
      model: "routed-team",
      routing,
      pricing,
      rates: pricing["claude-sonnet-5-5"]!,
      repeats: 1,
      budget: Infinity,
      permissions: "workspace-write",
      checkTimeoutMs: 10_000,
      contextBudget: "adaptive",
      maxRounds: 0,
    };
    const attempts = await runTasks(
      tasks,
      // Pinned RAM, so the memory check does not depend on the machine running the test.
      new RoutedAgentAdapter(
        "team",
        list,
        undefined,
        new LocalModelManager({ totalMemoryBytes: 32 * 1024 ** 3 }),
      ),
      config,
    );
    const agenthead = attempts.find((a) => a.configuration === "agenthead")!;
    expect(agenthead.passed).toBe(true);
    const calls = agenthead.conductor!.calls;
    expect(calls.map((c) => [c.role, c.provider ?? "cloud"])).toEqual([
      ["plan", "ollama"],
      ["implement", "ollama"],
      ["verify", "cloud"],
    ]);
    // Baseline and AgentHead arms each ran a local planner and implementer.
    const local = seen.filter((o) => o.provider === "ollama");
    expect(local).toHaveLength(4);
    expect(local.every((o) => o.baseUrl === ollama.url)).toBe(true);
    // Local calls bill nothing; the verifier does.
    expect(calls[0]!.cost).toBe(0);
    expect(calls[1]!.cost).toBe(0);
    expect(calls[2]!.cost).toBeCloseTo((1000 * 2 + 200 * 10) / 1e6);
    expect(calls[0]!.equivalentCost).toBeCloseTo((1000 * 2 + 200 * 10) / 1e6);
    expect(calls[2]!.equivalentCost).toBeUndefined();
    // The baseline arm ran first and paid the cold load; the model was resident after that.
    const cold = attempts.find((a) => a.configuration === "baseline")!
      .conductor!.calls;
    expect(cold[0]!.local).toMatchObject({ loadMs: 900, wasLoaded: false });
    expect(calls[0]!.local).toMatchObject({ loadMs: 0, wasLoaded: true });
    expect(calls[1]!.local).toMatchObject({ loadMs: 0, wasLoaded: true });
    expect(calls[2]!.local).toBeUndefined();
    const report = buildReport(config, attempts);
    expect(report.summary.agenthead.local).toMatchObject({
      calls: 2,
      loadMs: 0,
    });
    expect(report.summary.agenthead.local!.equivalentCloudCost).toBeCloseTo(
      (2 * (1000 * 2 + 200 * 10)) / 1e6,
    );
    expect(renderMarkdown(report)).toContain("local spend 0 USD");
  });
});
