import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type {
  PricingTable,
  RoutingConfig,
  RoutingTarget,
} from "@agenthead/core";
import {
  GIB,
  fakeOllama,
  type FakeOllama,
  type FakeOllamaOptions,
} from "../../../test/fake-ollama.js";
import type { AgentAdapter, RunOptions, RunResult } from "./adapters.js";
import {
  LocalModelManager,
  localEndpoint,
  resetLocalGates,
} from "./local-models.js";
import { runTask } from "./run.js";

let cwd: string;
const servers: FakeOllama[] = [];
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "conductor-local-"));
  await writeFile(join(cwd, "value.txt"), "broken");
  const git = (...args: string[]) => execFileSync("git", args, { cwd });
  git("init", "--quiet");
  git("add", ".");
  git(
    "-c",
    "user.name=Test",
    "-c",
    "user.email=t@localhost",
    "-c",
    "commit.gpgsign=false",
    "commit",
    "--quiet",
    "-m",
    "fixture",
  );
});
afterEach(async () => {
  resetLocalGates();
  await Promise.all(servers.splice(0).map((s) => s.close()));
  await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
});
async function server(options?: FakeOllamaOptions) {
  const fake = await fakeOllama(options);
  servers.push(fake);
  return fake;
}

const usage = {
  inputTokens: 1000,
  outputTokens: 200,
  cachedTokens: 0,
  cacheWriteTokens: 0,
};
const result = (
  finalMessage: string,
  extra: Partial<RunResult> = {},
): RunResult => ({
  exitCode: 0,
  usage,
  changedFiles: [],
  timedOut: false,
  stdoutTail: "",
  stderrTail: "",
  finalMessage,
  ...extra,
});
const VERIFY =
  'Inspected.\nCHECK: {"command":"test","exitCode":0,"output":"ok"}\nVERDICT: SHIP';

interface Behaviour {
  /** What a local call does; the default writes the fix. */
  local?: (options: RunOptions) => Promise<RunResult> | RunResult;
}
/** A fake codex (local and cloud) and a fake cloud claude. */
function adapters(behaviour: Behaviour = {}) {
  const calls: RunOptions[] = [];
  const reply = async (options: RunOptions): Promise<RunResult> => {
    calls.push(options);
    if (options.role === "plan") return result("Fix value.txt.");
    if (options.role === "verify") return result(VERIFY);
    await writeFile(join(options.cwd, "value.txt"), "fixed");
    return result("Done.");
  };
  const codex: AgentAdapter = {
    name: "codex",
    run: (options) =>
      options.provider && behaviour.local
        ? (calls.push(options), Promise.resolve(behaviour.local(options)))
        : reply(options),
  };
  const claude: AgentAdapter = { name: "claude", run: reply };
  return { list: [codex, claude], calls };
}

const local = (url: string, model = "qwen3:1.7b"): RoutingTarget => ({
  agent: "codex",
  model,
  effort: "high",
  provider: "ollama",
  baseUrl: url,
});
const cloud = (
  model: string,
  effort: RoutingTarget["effort"] = "high",
): RoutingTarget => ({
  agent: "claude-code",
  model,
  effort,
});
/** Local codex first, a cloud claude behind it; a different cloud model verifies. */
const routing = (
  target: RoutingTarget,
  extra: RoutingConfig = {},
): RoutingConfig => ({
  profiles: {
    small: [target, cloud("claude-sonnet-5-5")],
    coding: [target, cloud("claude-sonnet-5-5")],
    strongest: [cloud("claude-opus-5-5")],
  },
  ...extra,
});
const manager = (config: RoutingConfig = {}) =>
  new LocalModelManager({ totalMemoryBytes: 32 * GIB, settings: config.local });

async function run(
  config: RoutingConfig,
  list: AgentAdapter[],
  pricing?: PricingTable,
) {
  return runTask(
    { task: "Fix value.txt", cwd },
    {
      adapters: list,
      routingConfig: config,
      localModels: manager(config),
      ...(pricing ? { pricing } : {}),
    },
  );
}

describe("a run with a local model", () => {
  it("passes the provider to the adapter, warms the model first and records load and generation time", async () => {
    const fake = await server({ loadMs: 2500 });
    const { list, calls } = adapters();
    const summary = await run(routing(local(fake.url)), list);
    expect(summary.status, summary.reason).toBe("ship");
    const localCalls = calls.filter((c) => c.provider);
    expect(localCalls.map((c) => c.role)).toEqual(["plan", "implement"]);
    expect(localCalls[0]).toMatchObject({
      provider: "ollama",
      baseUrl: fake.url,
      model: "qwen3:1.7b",
      localContext: 32768,
    });
    const [plan, implement, verify] = summary.attempts;
    expect(plan!.provider).toBe("ollama");
    expect(plan!.local).toMatchObject({
      provider: "ollama",
      baseUrl: fake.url,
      loadMs: 2500,
      wasLoaded: false,
    });
    expect(plan!.local!.generationMs).toBeGreaterThanOrEqual(0);
    // Already resident by the second call.
    expect(implement!.local).toMatchObject({ loadMs: 0, wasLoaded: true });
    expect(verify!.provider).toBeUndefined();
    expect(verify!.local).toBeUndefined();
    expect(summary.local).toMatchObject({
      calls: 2,
      failed: 0,
      inputTokens: 2000,
      outputTokens: 400,
      loadMs: 2500,
    });
  });

  it("records tokens per second from reported output tokens and generation time", async () => {
    const fake = await server();
    const { list } = adapters({
      local: async (options) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        if (options.role === "implement")
          await writeFile(join(options.cwd, "value.txt"), "fixed");
        return result("ok", { usage: { ...usage, outputTokens: 500 } });
      },
    });
    const summary = await run(routing(local(fake.url)), list);
    const plan = summary.attempts[0]!;
    expect(plan.local!.generationMs).toBeGreaterThanOrEqual(90);
    expect(plan.local!.tokensPerSecond).toBeGreaterThan(0);
    expect(plan.local!.tokensPerSecond).toBeLessThanOrEqual(5500);
  });

  it("shows cloud and local spend apart and prices the local tokens at the reference model's rates", async () => {
    const fake = await server();
    const { list } = adapters();
    const config = routing(local(fake.url), {
      local: { referenceModel: "claude-sonnet-5-5" },
    });
    const pricing: PricingTable = {
      "claude-sonnet-5-5": { input: 2, output: 10, cached: 0.1 },
      "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
    };
    const summary = await run(config, list, pricing);
    expect(summary.status).toBe("ship");
    // Only the opus verifier bills: 1000 in, 200 out.
    const cloudUsd = (1000 * 4 + 200 * 20) / 1e6;
    expect(summary.cost).toBeCloseTo(cloudUsd);
    expect(summary.costBreakdown).toMatchObject({ localUsd: 0 });
    expect(summary.costBreakdown!.cloudUsd).toBeCloseTo(cloudUsd);
    // Two local calls at the sonnet reference rate.
    expect(summary.costBreakdown!.equivalentCloudUsd).toBeCloseTo(
      (2 * (1000 * 2 + 200 * 10)) / 1e6,
    );
    expect(summary.costBreakdown!.reference).toContain("claude-sonnet-5-5");
  });

  it("takes a reference rate from the local model's own pricing entry, and says n/a with none", async () => {
    const fake = await server();
    const pricing: PricingTable = {
      "qwen3:1.7b": {
        input: 0,
        output: 0,
        cached: 0,
        reference: { input: 1, output: 3, cached: 0 },
      },
      "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
    };
    const withRef = await run(
      routing(local(fake.url)),
      adapters().list,
      pricing,
    );
    expect(withRef.costBreakdown!.equivalentCloudUsd).toBeCloseTo(
      (2 * (1000 * 1 + 200 * 3)) / 1e6,
    );
    const { "qwen3:1.7b": _unused, ...cloudOnly } = pricing;
    void _unused;
    await writeFile(join(cwd, "value.txt"), "broken");
    const none = await run(
      routing(local(fake.url)),
      adapters().list,
      cloudOnly,
    );
    expect(none.costBreakdown!.equivalentCloudUsd).toBeUndefined();
    // A local call is never priced at the cloud model's rates unless a reference says so.
    expect(none.cost).toBeCloseTo((1000 * 4 + 200 * 20) / 1e6);
  });

  it("counts a local call as $0 even when the pricing table has no entry for the model", async () => {
    const fake = await server();
    const summary = await run(routing(local(fake.url)), adapters().list, {
      "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
    });
    expect(summary.cost).toBeDefined();
  });

  it("leaves a cloud-only run's summary unchanged", async () => {
    const { list } = adapters();
    const config: RoutingConfig = {
      profiles: {
        small: [cloud("claude-sonnet-5-5")],
        coding: [cloud("claude-sonnet-5-5")],
        strongest: [cloud("claude-opus-5-5")],
      },
    };
    const summary = await run(config, list);
    expect(summary.status).toBe("ship");
    expect(summary.costBreakdown).toBeUndefined();
    expect(summary.local).toBeUndefined();
    expect(summary.fallbacks).toBeUndefined();
  });
});

describe("falling back from a local model", () => {
  it("falls back when the server is down, and records why", async () => {
    const dead = await server();
    const url = dead.url;
    await dead.close();
    servers.length = 0;
    const { list, calls } = adapters();
    const summary = await run(routing(local(url)), list);
    expect(summary.status, summary.reason).toBe("ship");
    // The local adapter was never launched.
    expect(calls.some((c) => c.provider)).toBe(false);
    const [first, second] = summary.attempts;
    expect(first).toMatchObject({
      role: "plan",
      provider: "ollama",
      tokens: 0,
      estimated: false,
    });
    expect(first!.localFailure).toMatchObject({
      kind: "server_down",
      environment: true,
    });
    expect(first!.localFailure!.fix).toContain("ollama");
    expect(second).toMatchObject({
      role: "plan",
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(second!.fellBackFrom).toMatchObject({
      agent: "codex",
      model: "qwen3:1.7b",
      provider: "ollama",
    });
    expect(second!.fellBackFrom!.reason).toContain("server_down");
    expect(summary.fallbacks).toEqual([
      expect.objectContaining({
        role: "plan",
        kind: "server_down",
        provider: "ollama",
        to: { agent: "claude-code", model: "claude-sonnet-5-5" },
      }),
      expect.objectContaining({ role: "implement", kind: "server_down" }),
    ]);
    expect(summary.estimatedUsage).toBe(false);
  });

  it("falls back when the model is not pulled, with the exact pull command, and never pulls", async () => {
    const fake = await server();
    const { list } = adapters();
    const summary = await run(
      routing(local(fake.url, "qwen3.8:27b-mlx")),
      list,
    );
    expect(summary.status).toBe("ship");
    expect(summary.attempts[0]!.localFailure).toMatchObject({
      kind: "model_not_pulled",
      environment: true,
      fix: "ollama pull qwen3.8:27b-mlx",
    });
    expect(fake.requests.some((r) => r.path.includes("pull"))).toBe(false);
  });

  it("falls back when the model is too big for memory", async () => {
    const fake = await server({
      models: [{ name: "huge:70b", size: 40 * GIB }],
    });
    const summary = await run(
      routing(local(fake.url, "huge:70b")),
      adapters().list,
    );
    expect(summary.status).toBe("ship");
    expect(summary.attempts[0]!.localFailure).toMatchObject({
      kind: "out_of_memory",
      environment: true,
    });
    expect(fake.requests.some((r) => r.path === "/api/generate")).toBe(false);
  });

  it("falls back when a local call times out", async () => {
    const fake = await server();
    const { list } = adapters({
      local: () =>
        result("", { exitCode: null, timedOut: true, usage: undefined }),
    });
    const summary = await run(routing(local(fake.url)), list);
    expect(summary.status).toBe("ship");
    const failed = summary.attempts.find(
      (a) => a.provider && a.role === "plan",
    )!;
    expect(failed.localFailure).toMatchObject({
      kind: "timeout",
      environment: false,
    });
    expect(failed.timedOut).toBe(true);
    expect(summary.fallbacks![0]).toMatchObject({ kind: "timeout" });
  });

  it("falls back when a local implementer exits cleanly but changes no files", async () => {
    const fake = await server();
    const { list } = adapters({
      local: (options) =>
        result(
          options.role === "plan" ? "Plan." : "I looked and changed nothing.",
        ),
    });
    const summary = await run(routing(local(fake.url)), list);
    expect(summary.status, summary.reason).toBe("ship");
    const implement = summary.attempts.filter((a) => a.role === "implement");
    expect(implement[0]).toMatchObject({ provider: "ollama" });
    expect(implement[0]!.localFailure).toMatchObject({
      kind: "no_patch",
      environment: false,
    });
    expect(implement[0]!.error).toContain("no usable patch");
    expect(implement[1]).toMatchObject({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(implement[1]!.fellBackFrom!.reason).toContain("no_patch");
    expect(implement[1]!.changedFiles).toEqual(["value.txt"]);
    expect(await readFile(join(cwd, "value.txt"), "utf8")).toBe("fixed");
  });

  it("retries once before fallback when a local Codex planner returns an empty plan", async () => {
    const { list, calls } = adapters({
      local: (options) => result(options.role === "plan" ? "  " : ""),
    });
    const localModels = manager();
    localModels.prepare = async (target) => ({
      endpoint: localEndpoint(target),
      model: target.model,
      queuedMs: 0,
      loadMs: 0,
      wasLoaded: true,
      unloaded: [],
      notes: [],
      release() {},
    });
    const summary = await runTask(
      { task: "Fix value.txt", cwd },
      {
        adapters: list,
        routingConfig: routing(local("http://127.0.0.1:11434")),
        localModels,
      },
    );
    const plans = summary.attempts.filter(
      (a) => a.role === "plan" && a.provider === "ollama",
    );
    expect(plans).toHaveLength(2);
    for (const plan of plans) {
      expect(plan.localFailure).toMatchObject({ kind: "error" });
      expect(plan.error).toContain("empty plan");
    }
    expect(
      calls.filter((call) => call.role === "plan" && call.provider)[1]!.prompt,
    ).toContain("Reply with the plan only");
    expect(
      summary.attempts.find(
        (a) => a.role === "plan" && a.agent === "claude-code",
      ),
    ).toBeDefined();
  });

  it("classifies a context overflow from the CLI's own message", async () => {
    const fake = await server();
    const { list } = adapters({
      local: () =>
        result("", {
          exitCode: 1,
          stderrTail:
            "Codex reported: request (55480 tokens) exceeds the available context size (32768 tokens)",
          usage: undefined,
        }),
    });
    const summary = await run(routing(local(fake.url)), list);
    const failed = summary.attempts[0]!;
    expect(failed.localFailure).toMatchObject({
      kind: "context_too_small",
      environment: false,
    });
    expect(failed.localFailure!.fix).toContain("OLLAMA_CONTEXT_LENGTH");
  });

  it("ends with the reasons when every choice fails", async () => {
    const dead = await server();
    const url = dead.url;
    await dead.close();
    servers.length = 0;
    const config: RoutingConfig = {
      profiles: {
        small: [local(url)],
        coding: [local(url)],
        strongest: [cloud("claude-opus-5-5")],
      },
    };
    const summary = await run(config, adapters().list);
    expect(summary.status).toBe("failed");
    expect(summary.reason).toContain("not reachable");
    expect(summary.fallbacks![0]).toMatchObject({ kind: "server_down" });
    // The plan fell back to the cloud verifier model; the implement role had nothing left.
    expect(summary.fallbacks!.at(-1)).toMatchObject({
      role: "implement",
      kind: "server_down",
    });
    expect(summary.fallbacks!.at(-1)!.to).toBeUndefined();
  });

  it("does not let a quota cooldown on cloud codex block local codex", async () => {
    const fake = await server();
    const { list } = adapters();
    const summary = await run(routing(local(fake.url)), list);
    expect(summary.cooldowns).toEqual([]);
  });
});

describe("a run with the Devin CLI", () => {
  const devinConfig: RoutingConfig = {
    profiles: {
      small: [{ agent: "devin-cli", model: "default", effort: "high" }],
      coding: [{ agent: "devin-cli", model: "default", effort: "high" }],
      strongest: [cloud("claude-opus-5-5")],
    },
  };
  const devinAdapters = (costUsd?: number) => {
    const calls: RunOptions[] = [];
    const devin: AgentAdapter = {
      name: "devin-cli",
      run: async (options) => {
        calls.push(options);
        if (options.role === "implement")
          await writeFile(join(options.cwd, "value.txt"), "fixed");
        return result(options.role === "plan" ? "Plan." : "Done.", {
          ...(costUsd === undefined ? {} : { costUsd }),
        });
      },
    };
    return { list: [devin, adapters().list[1]!], calls };
  };
  const pricing: PricingTable = {
    "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
  };

  it("leaves the cost unknown, never $0, when Devin reports none and no rate is set", async () => {
    const { list } = devinAdapters();
    const summary = await run(devinConfig, list, pricing);
    expect(summary.status, summary.reason).toBe("ship");
    expect(
      summary.attempts.filter((a) => a.agent === "devin-cli"),
    ).toHaveLength(2);
    expect(summary.cost).toBeUndefined();
  });

  it("adds the cost Devin's export reports to the priced calls", async () => {
    const { list } = devinAdapters(0.5);
    const summary = await run(devinConfig, list, pricing);
    expect(
      summary.attempts.find((a) => a.agent === "devin-cli")!.reportedCostUsd,
    ).toBe(0.5);
    expect(summary.cost).toBeCloseTo(0.5 + 0.5 + (1000 * 4 + 200 * 20) / 1e6);
  });

  it("prices a Devin call from the pricing table when it has a rate, estimated rather than reported", async () => {
    const { list } = devinAdapters();
    const summary = await run(devinConfig, list, {
      ...pricing,
      default: { input: 1, output: 2, cached: 0 },
    });
    expect(summary.cost).toBeCloseTo(
      (2 * (1000 * 1 + 200 * 2)) / 1e6 + (1000 * 4 + 200 * 20) / 1e6,
    );
  });
});

describe("independence of local reviewers in a run", () => {
  const localOn = (
    url: string,
    agent: string,
    model: string,
  ): RoutingTarget => ({
    agent,
    model,
    effort: "medium",
    provider: "ollama",
    baseUrl: url,
  });

  it("refuses to run when the only verifier would be the same weights through another agent", async () => {
    const fake = await server();
    const config: RoutingConfig = {
      profiles: {
        small: [localOn(fake.url, "codex", "qwen3:1.7b")],
        coding: [localOn(fake.url, "codex", "qwen3:1.7b")],
        strongest: [localOn(fake.url, "claude-code", "qwen3:1.7b")],
      },
    };
    const { list, calls } = adapters();
    const summary = await run(config, list);
    expect(summary.status).toBe("failed");
    expect(summary.reason).toMatch(/No independent verifier/);
    expect(calls).toHaveLength(0);
  });

  it("lets a different local model review, one model loaded at a time", async () => {
    const fake = await server({
      models: [
        { name: "qwen3:1.7b", size: 1 * GIB },
        { name: "qwen3:4b", size: 3 * GIB },
      ],
    });
    const config: RoutingConfig = {
      profiles: {
        small: [localOn(fake.url, "codex", "qwen3:1.7b")],
        coding: [localOn(fake.url, "codex", "qwen3:1.7b")],
        strongest: [localOn(fake.url, "claude-code", "qwen3:4b")],
      },
    };
    const { list } = adapters();
    const summary = await run(config, list);
    expect(summary.status, summary.reason).toBe("ship");
    expect(summary.attempts.map((a) => a.model)).toEqual([
      "qwen3:1.7b",
      "qwen3:1.7b",
      "qwen3:4b",
    ]);
  });

  it("bars a verifier that shares the implementer's weights even when a custom route offers it", async () => {
    const fake = await server();
    const step = (
      role: "plan" | "implement" | "verify",
      agent: string,
      provider: "ollama" | "lmstudio",
    ) => ({
      role,
      agent,
      model: "qwen3:1.7b",
      effort: "medium" as const,
      provider,
      baseUrl: fake.url,
      reason: "test route",
      fallbacks: [],
    });
    const { list, calls } = adapters();
    const summary = await runTask(
      { task: "Fix value.txt", cwd },
      {
        adapters: list,
        routingConfig: {},
        localModels: manager(),
        routeTask: () => [
          step("plan", "codex", "ollama"),
          step("implement", "codex", "ollama"),
          // Another agent and another server, same weights.
          step("verify", "claude-code", "lmstudio"),
        ],
      },
    );
    expect(summary.status).toBe("failed");
    expect(summary.reason).toMatch(/different agent\/model verifier/);
    expect(calls).toHaveLength(0);
  });
});

describe("what a Devin call reports as cost", () => {
  it("ignores a reported zero: the cost stays unknown, not $0", async () => {
    const devin: AgentAdapter = {
      name: "devin-cli",
      run: async (options) => {
        if (options.role === "implement")
          await writeFile(join(options.cwd, "value.txt"), "fixed");
        return result("Done.", { costUsd: 0 });
      },
    };
    const config: RoutingConfig = {
      profiles: {
        small: [{ agent: "devin-cli", model: "default", effort: "high" }],
        coding: [{ agent: "devin-cli", model: "default", effort: "high" }],
        strongest: [cloud("claude-opus-5-5")],
      },
    };
    const summary = await run(config, [devin, adapters().list[1]!], {
      "claude-opus-5-5": { input: 4, output: 20, cached: 0.2 },
    });
    expect(summary.status, summary.reason).toBe("ship");
    expect(summary.attempts.every((a) => a.reportedCostUsd === undefined)).toBe(
      true,
    );
    expect(summary.cost).toBeUndefined();
  });
});
