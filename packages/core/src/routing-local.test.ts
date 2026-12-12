import { describe, expect, it } from "vitest";
import { equivalentCost, localRates, parsePricingTable } from "./pricing.js";
import { benchObservations, learnRouting } from "./routing-learning.js";
import {
  independenceKey,
  localModelsFor,
  localOrigin,
  localTargetsOf,
  routeTask,
  routingCandidates,
  routingTargets,
  validateRoutingConfig,
  type RoutingConfig,
} from "./routing.js";

const target = (extra: Record<string, unknown> = {}) => ({
  agent: "codex",
  model: "qwen3:1.7b",
  effort: "high",
  provider: "ollama",
  ...extra,
});
const config = (t: Record<string, unknown>): RoutingConfig =>
  ({ profiles: { coding: [t] } }) as unknown as RoutingConfig;

describe("validating local targets", () => {
  it.each([
    ["ollama with codex", target()],
    [
      "lmstudio with claude-code",
      target({ agent: "claude-code", provider: "lmstudio" }),
    ],
    ["a loopback base URL", target({ baseUrl: "http://127.0.0.1:11434" })],
    ["localhost with a path", target({ baseUrl: "http://localhost:1234/" })],
    ["an IPv6 loopback", target({ baseUrl: "http://[::1]:11434" })],
    [
      "a model with slashes and a tag",
      target({ model: "hf.co/org/Model-GGUF:Q4_K_M" }),
    ],
    ["the planned example model", target({ model: "qwen3.8:27b-mlx" })],
  ])("accepts %s", (_name, t) => {
    expect(() => validateRoutingConfig(config(t))).not.toThrow();
  });

  it.each([
    [
      "an unknown provider",
      target({ provider: "openai" }),
      /provider must be one of ollama, lmstudio/,
    ],
    [
      "a provider on cursor",
      target({ agent: "cursor" }),
      /agent \(with a local provider\) must be one of codex, claude-code/,
    ],
    [
      "a provider on devin-cli",
      target({ agent: "devin-cli" }),
      /must be one of codex, claude-code/,
    ],
    [
      "baseUrl without provider",
      {
        agent: "codex",
        model: "m",
        effort: "high",
        baseUrl: "http://localhost:1",
      },
      /baseUrl needs .*provider/,
    ],
    [
      "a remote base URL",
      target({ baseUrl: "http://192.168.1.20:11434" }),
      /must point at this machine/,
    ],
    [
      "a hostname that only looks local",
      target({ baseUrl: "http://localhost.evil.example:11434" }),
      /must point at this machine/,
    ],
    [
      "a non-http URL",
      target({ baseUrl: "file:///etc/passwd" }),
      /http\(s\) URL/,
    ],
    [
      "credentials in the URL",
      target({ baseUrl: "http://user:pw@localhost:11434" }),
      /credentials/,
    ],
    [
      "a query in the URL",
      target({ baseUrl: "http://localhost:11434/?x=1" }),
      /credentials, a query or a fragment/,
    ],
    [
      "a model that starts with a dash",
      target({ model: "--oss" }),
      /local model name/,
    ],
    ["a model with spaces", target({ model: "my model" }), /local model name/],
    [
      "a model with shell characters",
      target({ model: "m;rm -rf" }),
      /local model name/,
    ],
    ["an unknown field", target({ gpu: true }), /unknown field/],
  ])("rejects %s", (_name, t, message) => {
    expect(() => validateRoutingConfig(config(t))).toThrow(message);
  });

  it("applies the same checks to class preferences and keeps the verifier effort rule", () => {
    expect(() =>
      validateRoutingConfig({
        classes: { feature: { implement: [target({ provider: "x" })] } },
      } as never),
    ).toThrow(/provider/);
    expect(() =>
      validateRoutingConfig({
        classes: { feature: { verify: [target({ effort: "low" })] } },
      } as never),
    ).toThrow(/medium or high/);
  });

  it("validates the local settings strictly", () => {
    expect(() =>
      validateRoutingConfig({
        local: {
          concurrency: 2,
          contextTokens: 65536,
          memoryGb: 24,
          memoryMarginGb: 8,
          keepAlive: "30m",
          referenceModel: "claude-sonnet-5-5",
        },
      }),
    ).not.toThrow();
    for (const local of [
      { concurrency: 0 },
      { concurrency: 1.5 },
      { concurrency: 99 },
      { contextTokens: 10 },
      { memoryMarginGb: -1 },
      { memoryGb: 0 },
      { memoryGb: "16" },
      { keepAlive: "soon" },
      { referenceModel: " x" },
      { gpu: 1 },
    ])
      expect(
        () => validateRoutingConfig({ local } as never),
        JSON.stringify(local),
      ).toThrow();
    expect(() => validateRoutingConfig({ local: [] } as never)).toThrow(
      /plain object/,
    );
  });

  it("leaves existing cloud configs valid and unchanged", () => {
    const cloud = {
      profiles: {
        coding: [
          { agent: "claude-code", model: "claude-sonnet-5-5", effort: "high" },
        ],
      },
    };
    expect(() => validateRoutingConfig(cloud)).not.toThrow();
  });
});

describe("routing with local targets", () => {
  const agents = [{ agent: "codex" }, { agent: "claude-code" }];
  const cfg: RoutingConfig = {
    profiles: {
      small: [target() as never],
      coding: [
        target() as never,
        { agent: "claude-code", model: "claude-sonnet-5-5", effort: "high" },
      ],
      strongest: [
        { agent: "claude-code", model: "claude-opus-5-5", effort: "high" },
      ],
    },
  };

  it("carries provider and baseUrl through choices and fallbacks and explains them", () => {
    const withUrl: RoutingConfig = {
      ...cfg,
      profiles: {
        ...cfg.profiles,
        coding: [
          target({ baseUrl: "http://127.0.0.1:9999" }) as never,
          ...cfg.profiles!.coding!.slice(1),
        ],
      },
    };
    const plan = routeTask(
      { task: "Fix a parser", taskClass: "bug_fix", agents },
      withUrl,
    );
    const implement = plan.find((step) => step.role === "implement")!;
    expect(implement).toMatchObject({
      agent: "codex",
      model: "qwen3:1.7b",
      provider: "ollama",
      baseUrl: "http://127.0.0.1:9999",
    });
    expect(implement.reason).toContain(
      "Runs locally on ollama at http://127.0.0.1:9999",
    );
    expect(implement.reason).toContain("no API cost");
    expect(implement.fallbacks[0]).toMatchObject({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
    });
    expect(implement.fallbacks[0]!.provider).toBeUndefined();
    expect(
      routingCandidates({ task: "t", taskClass: "bug_fix", agents }, withUrl)
        .implement[0],
    ).toMatchObject({ provider: "ollama" });
  });

  it("treats the same model on a local server and in the cloud as different targets", () => {
    const same: RoutingConfig = {
      profiles: {
        small: [target({ agent: "claude-code" }) as never],
        coding: [target({ agent: "claude-code" }) as never],
        strongest: [
          { agent: "claude-code", model: "qwen3:1.7b", effort: "high" },
        ],
      },
    };
    const plan = routeTask(
      { task: "Fix a parser", taskClass: "bug_fix", agents },
      same,
    );
    expect(plan.find((s) => s.role === "implement")).toMatchObject({
      provider: "ollama",
    });
    // A cloud model of the same name is a different identity, so it may verify.
    const verify = plan.find((s) => s.role === "verify")!;
    expect(verify.provider).toBeUndefined();
  });

  describe("independence of local models", () => {
    const local = (agent: string, provider: string, model = "qwen3:1.7b") =>
      target({ agent, provider, model }) as never;
    const route = (implement: unknown, verify: unknown) =>
      routeTask({ task: "Fix a parser", taskClass: "bug_fix", agents }, {
        profiles: {
          small: [implement],
          coding: [implement],
          strongest: [verify],
        },
      } as never);

    it("rejects the same weights on another server", () => {
      expect(() =>
        route(local("codex", "ollama"), local("codex", "lmstudio")),
      ).toThrow(/No independent verifier available/);
    });

    it("rejects the same weights through another agent", () => {
      expect(() =>
        route(local("codex", "ollama"), local("claude-code", "ollama")),
      ).toThrow(/a local model counts by model name alone/);
    });

    it("rejects the same weights through another agent on another server", () => {
      expect(() =>
        route(local("codex", "ollama"), local("claude-code", "lmstudio")),
      ).toThrow(/No independent verifier/);
    });

    it("accepts a different local model, or a cloud model with the same name", () => {
      const plan = route(
        local("codex", "ollama", "qwen3:1.7b"),
        local("claude-code", "ollama", "qwen3:4b"),
      );
      expect(plan.map((s) => `${s.role}:${s.agent}/${s.model}`)).toEqual([
        "plan:codex/qwen3:1.7b",
        "implement:codex/qwen3:1.7b",
        "verify:claude-code/qwen3:4b",
      ]);
      expect(
        route(local("codex", "ollama"), {
          agent: "claude-code",
          model: "qwen3:1.7b",
          effort: "high",
        }).find((s) => s.role === "verify")!.provider,
      ).toBeUndefined();
    });

    it("keeps cloud independence exactly as before", () => {
      const cloud = (agent: string, model: string) => ({
        agent,
        model,
        effort: "high",
      });
      expect(() =>
        route(cloud("claude-code", "m"), cloud("claude-code", "m")),
      ).toThrow(/No independent verifier/);
      expect(
        route(cloud("claude-code", "a"), cloud("claude-code", "b")).length,
      ).toBe(3);
      expect(route(cloud("codex", "m"), cloud("claude-code", "m")).length).toBe(
        3,
      );
    });

    it("builds the key from the model alone for a local target", () => {
      expect(independenceKey(local("codex", "ollama"))).toBe(
        independenceKey(local("claude-code", "lmstudio")),
      );
      expect(independenceKey(local("codex", "ollama", "A:1B"))).toBe(
        independenceKey(local("codex", "ollama", "a:1b")),
      );
      expect(independenceKey(local("codex", "ollama"))).not.toBe(
        independenceKey({ agent: "codex", model: "qwen3:1.7b" }),
      );
    });

    it("treats a missing tag as :latest, so qwen3 and qwen3:latest are one reviewer", () => {
      const key = (model: string, provider: "ollama" | "lmstudio" = "ollama") =>
        independenceKey(local("codex", provider, model));
      expect(key("qwen3")).toBe(key("qwen3:latest"));
      expect(key("QWEN3")).toBe(key("qwen3:Latest"));
      expect(key("qwen3", "lmstudio")).toBe(key("qwen3:latest", "ollama"));
      // A registry port is not a tag.
      expect(key("localhost:5000/lib/qwen3")).toBe(
        key("localhost:5000/lib/qwen3:latest"),
      );
      // A different tag is different weights.
      expect(key("qwen3:8b")).not.toBe(key("qwen3"));
      expect(key("qwen3:8b")).not.toBe(key("qwen3:latest"));
      expect(key("qwen3:8b")).toBe(key("qwen3:8B"));
      expect(key("localhost:5000/lib/qwen3")).not.toBe(key("qwen3"));
    });

    it("leaves a cloud target's key alone", () => {
      expect(independenceKey({ agent: "codex", model: "qwen3" })).not.toBe(
        independenceKey({ agent: "codex", model: "qwen3:latest" }),
      );
    });
  });

  it("finds local targets and the models an agent needs", () => {
    expect(routingTargets(cfg)).toHaveLength(4);
    expect(localTargetsOf(cfg).map((t) => t.model)).toEqual(["qwen3:1.7b"]);
    expect(localModelsFor(cfg, "codex")).toEqual(["qwen3:1.7b"]);
    expect(localModelsFor(cfg, "claude-code")).toEqual([]);
  });
});

describe("pricing with a reference rate", () => {
  const table = parsePricingTable({
    "qwen3:1.7b": {
      input: 0,
      output: 0,
      cached: 0,
      reference: { input: 2, output: 10, cached: 0.1, cacheWrite: 2.5 },
    },
  });
  it("keeps the model free and prices the same tokens at the reference", () => {
    const usage = {
      inputTokens: 1_000_000,
      outputTokens: 100_000,
      cachedTokens: 200_000,
    };
    expect(equivalentCost(usage, table["qwen3:1.7b"]!)).toBeCloseTo(
      0.8 * 2 + 0.2 * 0.1 + 0.1 * 10,
    );
    expect(
      equivalentCost(usage, { input: 1, output: 1, cached: 1 }),
    ).toBeUndefined();
    expect(
      localRates({ input: 1, output: 2, cached: 0 }).reference?.output,
    ).toBe(2);
  });
  it("rejects a bad or nested reference", () => {
    expect(() =>
      parsePricingTable({
        m: {
          input: 0,
          output: 0,
          cached: 0,
          reference: { input: -1, output: 0, cached: 0 },
        },
      }),
    ).toThrow();
    expect(() =>
      parsePricingTable({
        m: {
          input: 0,
          output: 0,
          cached: 0,
          reference: {
            input: 1,
            output: 1,
            cached: 1,
            reference: { input: 1, output: 1, cached: 1 },
          },
        },
      }),
    ).toThrow(/own reference/);
  });
});

describe("learning with local models", () => {
  const call = (extra: Record<string, unknown>, passed = true) => ({
    role: "implement",
    round: 0,
    agent: "codex",
    model: "qwen3:1.7b",
    effort: "high",
    exitCode: 0,
    cost: 0,
    ...extra,
    _passed: passed,
  });
  const report = (calls: ReturnType<typeof call>[]) => ({
    config: { agent: "team", model: "routed-team" },
    attempts: calls.map((c, i) => ({
      taskId: `task-${i}`,
      taskClass: "feature",
      passed: c._passed,
      conductor: { calls: [c] },
    })),
  });

  it("learns a local model's success rate from logged outcomes, keeping provider apart from a cloud model of the same name", () => {
    const calls = [
      ...Array.from({ length: 4 }, () => call({ provider: "ollama" })),
      ...Array.from({ length: 4 }, () => call({ agent: "codex", cost: 0.5 })),
    ];
    const { observations } = benchObservations(report(calls), "report.json");
    expect(observations.filter((o) => o.provider === "ollama")).toHaveLength(4);
    const learned = learnRouting(observations, { minSamples: 3 });
    const rows = learned.rows.filter((r) => r.role === "implement");
    expect(rows).toHaveLength(2);
    expect(rows.find((r) => r.provider === "ollama")).toMatchObject({
      attempts: 4,
      successes: 4,
      totalCost: 0,
      selected: true,
    });
    // Free and as reliable as the cloud model: it comes first.
    expect(learned.config.classes?.feature?.implement?.[0]).toMatchObject({
      agent: "codex",
      model: "qwen3:1.7b",
      provider: "ollama",
    });
    expect(() => validateRoutingConfig(learned.config)).not.toThrow();
  });

  it("drops a local model that fails more often than the tolerance, however cheap", () => {
    const calls = [
      ...Array.from({ length: 4 }, (_, i) =>
        call({ provider: "ollama" }, i === 0),
      ),
      ...Array.from({ length: 4 }, () =>
        call({ cost: 0.5, model: "cloud-model" }),
      ),
    ];
    const learned = learnRouting(
      benchObservations(report(calls), "r.json").observations,
      { minSamples: 3, tolerance: 0.05 },
    );
    expect(
      learned.config.classes?.feature?.implement?.map((t) => t.model),
    ).toEqual(["cloud-model"]);
  });

  it("does not count calls that never reached the model against it", () => {
    const calls = [
      call(
        {
          provider: "ollama",
          exitCode: null,
          error: "down",
          localFailure: { kind: "server_down", environment: true },
        },
        false,
      ),
      call({ provider: "ollama" }),
    ];
    const { observations, warnings } = benchObservations(
      report(calls),
      "r.json",
    );
    expect(observations).toHaveLength(1);
    expect(observations[0]!.success).toBe(true);
    expect(warnings.join(" ")).toContain("failed before reaching the model");
  });

  it("counts a failure that did reach the model, such as no patch", () => {
    const calls = [
      call(
        {
          provider: "ollama",
          error: "no usable patch",
          localFailure: { kind: "no_patch", environment: false },
        },
        false,
      ),
    ];
    const { observations } = benchObservations(report(calls), "r.json");
    expect(observations).toHaveLength(1);
    expect(observations[0]!.success).toBe(false);
  });
});

describe("local origins", () => {
  it("reduces a base URL to its origin and keeps the default when none is given", () => {
    expect(localOrigin("ollama")).toBe("http://localhost:11434");
    expect(localOrigin("lmstudio")).toBe("http://localhost:1234");
    expect(localOrigin("ollama", "http://LOCALHOST:5555/a/b/")).toBe(
      "http://localhost:5555",
    );
    expect(localOrigin("ollama", "http://[::1]:11434/")).toBe(
      "http://[::1]:11434",
    );
    expect(() => localOrigin("ollama", "http://example.com")).toThrow(
      /this machine/,
    );
  });
});

describe("learning skips local self-reviews by weights", () => {
  it("does not learn a verifier success when the same local model implemented it", () => {
    const call = (role: string, agent: string, provider: string) => ({
      role,
      round: 0,
      agent,
      model: "qwen3:1.7b",
      provider,
      effort: "high",
      exitCode: 0,
      cost: 0,
      verdict: "SHIP",
    });
    const { observations } = benchObservations(
      {
        config: { agent: "team", model: "routed-team" },
        attempts: [
          {
            taskId: "t",
            taskClass: "feature",
            passed: true,
            conductor: {
              calls: [
                call("implement", "codex", "ollama"),
                call("verify", "claude-code", "lmstudio"),
              ],
            },
          },
        ],
      },
      "r.json",
    );
    expect(observations.map((o) => o.role)).toEqual(["implement"]);
  });
});
