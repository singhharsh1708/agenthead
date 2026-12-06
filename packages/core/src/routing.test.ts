import { symlinkSync } from "../../../test/helpers.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { classifyTask, type TaskClass } from "./router.js";
import {
  DEFAULT_ROUTING_AGENTS,
  loadRoutingConfig,
  routeTask,
  validateRoutingConfig,
  type RoutingConfig,
  type RoutingInput,
} from "./routing.js";

const input = (
  task: string,
  hints: Partial<RoutingInput> = {},
): RoutingInput => ({
  task,
  taskClass: classifyTask(task).class,
  agents: DEFAULT_ROUTING_AGENTS,
  ...hints,
});

describe("routeTask", () => {
  it.each([
    ["What does the cache do?", "claude-haiku-5-5", "low"],
    ["Teach me about the cache", "claude-haiku-5-5", "low"],
    ["Fix a typo in the docs", "claude-haiku-5-5", "low"],
    ["Format the source", "claude-haiku-5-5", "low"],
    ["Implement CSV export", "claude-sonnet-5-5", "high"],
    ["Fix the broken parser", "claude-sonnet-5-5", "high"],
    ["Refactor the cache", "claude-sonnet-5-5", "high"],
    ["Design the cache architecture", "gpt-6.2-astra", "xhigh"],
    ["Review SQL injection security", "gpt-6.2-astra", "xhigh"],
  ])("routes %s with explained choices", (task, model, effort) => {
    const plan = routeTask(input(task));
    expect(plan.map((entry) => entry.role)).toEqual([
      "plan",
      "implement",
      "verify",
    ]);
    expect(plan[0]).toMatchObject({ model, effort });
    expect(plan[1]).toMatchObject({ model, effort });
    expect(plan[2]).toMatchObject({ effort: "high" });
    for (const entry of plan) {
      expect(entry.reason).toMatch(/profile|Verification/);
      for (const fallback of entry.fallbacks)
        expect(fallback.reason).toContain("Fallback");
    }
    expect(routeTask(input(task))).toEqual(plan);
  });

  it.each([
    [{ size: "tiny" }, "claude-haiku-5-5"],
    [{ size: "small" }, "claude-haiku-5-5"],
    [{ size: "medium" }, "claude-sonnet-5-5"],
    [{ size: "large" }, "gpt-6.2-astra"],
    [{ size: "tiny", risk: "medium" }, "claude-sonnet-5-5"],
    [{ size: "tiny", risk: "high" }, "gpt-6.2-astra"],
  ] as const)("uses size and risk hints %j", (hints, model) => {
    expect(routeTask(input("Implement export", hints))[1]?.model).toBe(model);
  });

  it.each(["architecture", "security_review"] as const)(
    "keeps %s strong even for tiny work",
    (taskClass) => {
      expect(
        routeTask(
          input("Tiny task", { taskClass, size: "tiny", risk: "low" }),
        )[1]?.model,
      ).toBe("gpt-6.2-astra");
    },
  );

  it("trusts the supplied router class and accepts surrounding task whitespace", () => {
    expect(
      routeTask(
        input("  Implement export  ", { taskClass: "security_review" }),
      )[0]?.model,
    ).toBe("gpt-6.2-astra");
    expect(
      routeTask(input("Implement a typo correction engine"))[1]?.model,
    ).toBe("claude-sonnet-5-5");
  });

  it.each(["unavailable", "rate_limited"] as const)(
    "falls back to the next agent when the preferred one is %s",
    (status) => {
      const plan = routeTask(
        input("Implement export", {
          agents: [{ agent: "claude-code", status }, { agent: "codex" }],
        }),
      );
      expect(plan[1]).toMatchObject({
        agent: "codex",
        model: "gpt-6.1-sol",
        effort: "high",
      });
      expect(plan[2]).toMatchObject({
        agent: "codex",
        model: "gpt-6.2-astra",
        effort: "high",
      });
      expect(plan[1]?.reason).toContain(`Skipped claude-code: ${status}`);
      expect(plan[2]?.reason).toContain(
        "same agent as implementer, different model",
      );
      expect(
        plan
          .flatMap((entry) => [entry, ...entry.fallbacks])
          .every((entry) => entry.agent === "codex"),
      ).toBe(true);
    },
  );

  it("falls back for unavailable models and permits one agent with independent models", () => {
    const plan = routeTask(
      input("Design the system", {
        agents: [
          {
            agent: "claude-code",
            models: ["claude-sonnet-5-5", "claude-opus-5-5"],
          },
        ],
      }),
    );
    expect(plan[1]?.model).toBe("claude-opus-5-5");
    expect(plan[2]).toMatchObject({
      model: "claude-sonnet-5-5",
      effort: "high",
    });
  });

  it("orders author and verifier fallbacks without sharing an identity", () => {
    const plan = routeTask(input("Implement export"));
    expect(plan[1]?.fallbacks.map(({ model }) => model)).toEqual([
      "gpt-6.1-sol",
      "claude-haiku-5-5",
    ]);
    expect(plan[2]?.model).toBe("gpt-6.2-astra");
    expect(plan[2]?.fallbacks.map(({ model }) => model)).toEqual([
      "claude-opus-5-5",
    ]);
  });

  it("applies project model IDs, priority and effort without inferring capabilities from names", () => {
    const config: RoutingConfig = {
      profiles: {
        coding: [{ agent: "local", model: "custom-coder", effort: "xhigh" }],
        strongest: [
          { agent: "local", model: "custom-reviewer", effort: "high" },
        ],
      },
      classes: {
        feature: {
          plan: [{ agent: "local", model: "custom-planner", effort: "medium" }],
        },
      },
    };
    const plan = routeTask(
      input("Implement export", { agents: [{ agent: "local" }] }),
      config,
    );
    expect(plan.map(({ model }) => model)).toEqual([
      "custom-planner",
      "custom-coder",
      "custom-reviewer",
    ]);
    expect(plan[1]?.effort).toBe("xhigh");
    expect(plan[0]?.reason).toContain("Project override for feature.plan");
    expect(plan[1]?.reason).toContain("Project coding profile");
    expect(plan[0]?.reason).toContain("plan preference group 0");
    expect(plan[1]?.reason).toContain("implement preference group 1");
    expect(plan[2]?.reason).toContain("verify preference group 1");
    expect(plan[2]?.reason).not.toMatch(/priority \d/);
  });

  it("skips an unsafe verifier override and falls back independently", () => {
    const config: RoutingConfig = {
      classes: {
        feature: {
          verify: [
            {
              agent: "claude-code",
              model: "claude-sonnet-5-5",
              effort: "medium",
            },
          ],
        },
      },
    };
    const verify = routeTask(input("Implement export"), config)[2]!;
    expect(verify.model).toBe("gpt-6.2-astra");
    expect(verify.reason).toContain(
      "Rejected project verifier override claude-code/claude-sonnet-5-5: same agent/model as implementer",
    );
  });

  it("allows a planner to verify when it is independent of implementation", () => {
    const plan = routeTask(input("Implement export"), {
      classes: {
        feature: {
          plan: [{ agent: "codex", model: "gpt-6.2-astra", effort: "high" }],
        },
      },
    });
    expect([plan[0]!.agent, plan[0]!.model]).toEqual([
      plan[2]!.agent,
      plan[2]!.model,
    ]);
    expect(plan[2]!.reason).toContain("The planner may also verify");
  });

  it("only mentions the planner for a matching verifier identity", () => {
    const plan = routeTask(input("Implement export"), {
      classes: {
        feature: {
          plan: [
            {
              agent: "claude-code",
              model: "claude-sonnet-5-5",
              effort: "high",
            },
          ],
        },
      },
    });
    expect([plan[0]!.agent, plan[0]!.model]).not.toEqual([
      plan[2]!.agent,
      plan[2]!.model,
    ]);
    expect(plan[2]!.reason).not.toContain("The planner may also verify");
    for (const choice of [plan[2]!, ...plan[2]!.fallbacks]) {
      expect(choice.reason.includes("The planner may also verify")).toBe(
        choice.agent.toLowerCase() === plan[0]!.agent.toLowerCase() &&
          choice.model.toLowerCase() === plan[0]!.model.toLowerCase(),
      );
    }
  });

  it("matches inventory and models without case, deduplicates identities and rejects unsafe overrides", () => {
    const config: RoutingConfig = {
      profiles: {
        coding: [
          { agent: "LOCAL", model: "Author", effort: "high" },
          { agent: "local", model: "AUTHOR", effort: "medium" },
        ],
        strongest: [{ agent: "Local", model: "Review", effort: "high" }],
      },
      classes: {
        feature: {
          verify: [{ agent: "local", model: "aUTHOR", effort: "high" }],
        },
      },
    };
    const request = input("Implement export", {
      agents: [{ agent: "local", models: ["author", "REVIEW"] }],
    });
    const [, implement, verify] = routeTask(request, config);
    expect(implement).toMatchObject({
      agent: "LOCAL",
      model: "Author",
      effort: "high",
      fallbacks: [],
    });
    expect(verify).toMatchObject({ agent: "Local", model: "Review" });
    expect(verify!.reason).toContain(
      "same agent as implementer, different model",
    );
    expect(verify!.reason).toContain(
      "Rejected project verifier override local/aUTHOR",
    );
    expect(() =>
      routeTask(
        { ...request, agents: [{ agent: "local", models: ["AUTHOR"] }] },
        config,
      ),
    ).toThrow(
      /No independent verifier available.*Rejected project verifier override local\/aUTHOR/,
    );
  });

  it("honors class-specific implementation and verification preferences", () => {
    const config: RoutingConfig = {
      classes: {
        feature: {
          implement: [
            { agent: "codex", model: "gpt-6.1-sol", effort: "xhigh" },
          ],
          verify: [
            {
              agent: "claude-code",
              model: "claude-sonnet-5-5",
              effort: "medium",
            },
          ],
        },
      },
    };
    const [, implement, verify] = routeTask(input("Implement export"), config);
    expect(implement).toMatchObject({
      agent: "codex",
      model: "gpt-6.1-sol",
      effort: "xhigh",
    });
    expect(verify).toMatchObject({
      agent: "claude-code",
      model: "claude-sonnet-5-5",
      effort: "medium",
    });
    expect(
      implement?.fallbacks.some((entry) => entry.model === verify?.model),
    ).toBe(false);
  });

  it("uses Codex at low effort for small work when Claude is unavailable", () => {
    expect(
      routeTask(input("What is this?", { agents: [{ agent: "codex" }] }))[1],
    ).toMatchObject({
      agent: "codex",
      model: "gpt-6.1-sol",
      effort: "low",
    });
  });

  it("can verify with another agent running the same model, and raises low effort to medium", () => {
    const config: RoutingConfig = {
      profiles: {
        small: [
          { agent: "a", model: "shared", effort: "low" },
          { agent: "b", model: "shared", effort: "low" },
        ],
      },
    };
    const plan = routeTask(
      input("What is this?", { agents: [{ agent: "a" }, { agent: "b" }] }),
      config,
    );
    expect(plan[1]).toMatchObject({ agent: "a", model: "shared" });
    expect(plan[2]).toMatchObject({
      agent: "b",
      model: "shared",
      effort: "medium",
    });
  });

  it("never lets a primary or fallback verifier equal any primary or fallback implementer", () => {
    const classes: TaskClass[] = [
      "question",
      "bug_fix",
      "feature",
      "architecture",
      "security_review",
      "learning",
      "refactor",
    ];
    const inventories = [
      DEFAULT_ROUTING_AGENTS,
      [{ agent: "codex" }],
      [{ agent: "claude-code" }],
    ];
    for (const taskClass of classes)
      for (const size of ["tiny", "small", "medium", "large"] as const)
        for (const risk of ["low", "medium", "high"] as const)
          for (const agents of inventories) {
            const [, implement, verify] = routeTask(
              input("Task", { taskClass, size, risk, agents }),
            );
            for (const author of [implement!, ...implement!.fallbacks]) {
              for (const reviewer of [verify!, ...verify!.fallbacks]) {
                expect([reviewer.agent, reviewer.model]).not.toEqual([
                  author.agent,
                  author.model,
                ]);
                expect(["medium", "high"]).toContain(reviewer.effort);
              }
            }
          }
  });

  it("fails explicitly when no implementer or independent verifier is available", () => {
    expect(() => routeTask(input("Implement export", { agents: [] }))).toThrow(
      "No available agent/model",
    );
    expect(() =>
      routeTask(
        input("Implement export", { agents: [{ agent: "codex", models: [] }] }),
      ),
    ).toThrow("No available agent/model");
    expect(() =>
      routeTask(
        input("Implement export", {
          agents: [{ agent: "codex", models: ["gpt-6.1-sol"] }],
        }),
      ),
    ).toThrow("No independent verifier available");
  });

  it("does not mutate frozen inputs or share results", () => {
    const request = Object.freeze(input("Implement export"));
    const config = Object.freeze({
      profiles: Object.freeze({
        coding: Object.freeze([
          Object.freeze({
            agent: "codex",
            model: "gpt-6.1-sol",
            effort: "high" as const,
          }),
        ]),
      }),
    });
    const expected = routeTask(request, config);
    const result = routeTask(request, config);
    result[1]!.model = "changed";
    result[2]!.fallbacks.length = 0;
    expect(routeTask(request, config)).toEqual(expected);
  });

  it.each([
    { task: " " },
    { taskClass: "unknown" },
    { size: "huge" },
    { risk: "none" },
    { agents: [{ agent: "codex", status: "busy" }] },
    { agents: [{ agent: "codex" }, { agent: "codex" }] },
    { agents: [{ agent: "codex" }, { agent: "CODEX" }] },
  ])("rejects invalid runtime input %j", (invalid) => {
    expect(() =>
      routeTask({ ...input("Task"), ...invalid } as RoutingInput),
    ).toThrow(TypeError);
  });
});

describe("routing configuration", () => {
  it.each([
    null,
    [],
    { extra: true },
    { profiles: null },
    { profiles: { typo: [] } },
    { profiles: { small: [] } },
    { profiles: { small: [{ agent: "a", model: "m", effort: "max" }] } },
    { profiles: { small: [{ agent: "a", model: " ", effort: "low" }] } },
    { classes: { unknown: {} } },
    { classes: { feature: { author: [] } } },
    {
      classes: {
        feature: { verify: [{ agent: "a", model: "m", effort: "low" }] },
      },
    },
    {
      classes: {
        feature: { verify: [{ agent: "a", model: "m", effort: "xhigh" }] },
      },
    },
    { agents: [{ agent: "a", models: "m" }] },
    { agents: [{ agent: "a", status: null }] },
    JSON.parse('{"classes":{"__proto__":{}}}'),
  ])("validates all settings, even unused ones: %j", (config) => {
    expect(() =>
      routeTask(input("What is this?"), config as RoutingConfig),
    ).toThrow(TypeError);
  });

  it("accepts empty config and null-prototype objects", () => {
    expect(() => validateRoutingConfig({})).not.toThrow();
    expect(() => validateRoutingConfig(Object.create(null))).not.toThrow();
  });
});

const projects: string[] = [];
afterEach(() =>
  projects
    .splice(0)
    .forEach((path) =>
      rmSync(path, { recursive: true, force: true, maxRetries: 10 }),
    ),
);
function project(): string {
  const path = mkdtempSync(join(tmpdir(), "agenthead-routing-"));
  projects.push(path);
  return path;
}
function configFile(root: string, name: string, content: string): void {
  mkdirSync(join(root, ".agenthead"), { recursive: true });
  writeFileSync(join(root, ".agenthead", name), content);
}

describe("loadRoutingConfig", () => {
  it("needs no initialized store and writes nothing", () => {
    const root = project();
    expect(loadRoutingConfig(root)).toEqual({});
    expect(existsSync(join(root, ".agenthead"))).toBe(false);
  });

  it("loads and validates JSON, preferring it over unsupported YAML", () => {
    const root = project();
    const config = { agents: [{ agent: "codex", status: "rate_limited" }] };
    configFile(root, "routing.json", JSON.stringify(config));
    configFile(root, "routing.yaml", "agents: []");
    expect(loadRoutingConfig(root)).toEqual(config);
    configFile(root, "routing.json", "{");
    expect(() => loadRoutingConfig(root)).toThrow("must contain valid JSON");
    configFile(root, "routing.json", '{"profiles":{"wrong":[]}}');
    expect(() => loadRoutingConfig(root)).toThrow("routing.profiles.wrong");
  });

  it.each(["routing.yaml", "routing.yml"])(
    "explains unsupported %s instead of ignoring it",
    (name) => {
      const root = project();
      configFile(root, name, "profiles: {}");
      expect(() => loadRoutingConfig(root)).toThrow(
        "use .agenthead/routing.json",
      );
    },
  );

  it("rejects redirected configuration and propagates other I/O failures", () => {
    const root = project();
    const outside = project();
    configFile(outside, "routing.json", "{}");
    symlinkSync(join(outside, ".agenthead"), join(root, ".agenthead"));
    expect(() => loadRoutingConfig(root)).toThrow(/symbolic link/i);
    const other = project();
    mkdirSync(join(other, ".agenthead", "routing.json"), { recursive: true });
    expect(() => loadRoutingConfig(other)).toThrow();
  });
});

it("accepts per-role timeouts and rejects invalid or unknown role deadlines", () => {
  expect(() =>
    validateRoutingConfig({
      roleTimeoutsMs: { plan: 300_000, implement: 400_000, verify: 900_000 },
    }),
  ).not.toThrow();
  for (const roleTimeoutsMs of [
    null,
    [],
    { review: 1 },
    { verify: 0 },
    { plan: -1 },
    { implement: 1.5 },
    { verify: 2 ** 31 },
    { verify: "900" },
    { verify: Infinity },
  ])
    expect(() => validateRoutingConfig({ roleTimeoutsMs })).toThrow();
});

it("enforces inventory role restrictions and never routes Devin for verification", () => {
  const config: RoutingConfig = {
    classes: {
      feature: {
        plan: [{ agent: "devin", model: "devin", effort: "high" }],
        implement: [{ agent: "devin", model: "devin", effort: "high" }],
        verify: [{ agent: "devin", model: "other", effort: "high" }],
      },
    },
  };
  const plan = routeTask(
    input("Add export", {
      agents: [{ agent: "devin", roles: ["plan"] }, ...DEFAULT_ROUTING_AGENTS],
    }),
    config,
  );
  expect(plan[0]?.agent).toBe("devin");
  expect(
    [plan[1]!, ...plan[1]!.fallbacks, plan[2]!, ...plan[2]!.fallbacks].some(
      (step) => step.agent === "devin",
    ),
  ).toBe(false);
  expect(() =>
    validateRoutingConfig({ agents: [{ agent: "devin", roles: ["review"] }] }),
  ).toThrow(/roles/);
});
