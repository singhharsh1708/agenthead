import { describe, expect, it } from "vitest";
import {
  classifyTask,
  policyFor,
  type EvidenceKind,
  type PolicyOverrides,
  type TaskClass,
  type TaskSignals,
} from "./index.js";

const examples: Record<TaskClass, readonly string[]> = {
  question: [
    "What does the evidence store retain?",
    "Why does this command exit early?",
    "How does authentication work?",
    "Where is the configuration loaded?",
    "Explain the architecture of the cache.",
  ],
  bug_fix: [
    "Fix the parser crash on empty input.",
    "Debug the intermittent timeout.",
    "Repair the incorrect total in the invoice.",
    "The latest release has a regression in pagination.",
    "Resolve the failing checkout tests.",
    "The token validation function throws on expired tokens, fix it",
    "Users report the checkout total is wrong after applying a coupon",
  ],
  feature: [
    "Add pagination to the results page.",
    "Implement CSV export.",
    "Create a settings screen.",
    "Build a command to list archived evidence.",
    "Could you enable dark mode?",
  ],
  architecture: [
    "Design a scalable event ingestion pipeline.",
    "Compare a queue with direct synchronous calls.",
    "Plan the service boundaries for billing.",
    "Evaluate storage tradeoffs for the data model.",
    "We need an architecture for multi-region replication.",
    "Should we split the monolith into microservices for the billing domain?",
  ],
  security_review: [
    "Perform a security review of the API.",
    "Audit authorization and permissions.",
    "Check the query builder for SQL injection.",
    "Review the credential leak in the logs.",
    "Threat modeling for the upload endpoint.",
    "The handler leaks the user's credential",
  ],
  learning: [
    "Teach me how the event loop works.",
    "Help me learn TypeScript generics.",
    "Walk me through the test runner step by step.",
    "I need a tutorial on database indexes.",
    "Help me understand dependency injection.",
  ],
  refactor: [
    "Refactor the parser without changing behavior.",
    "Simplify the nested conditionals.",
    "Rename the cache helpers for clarity.",
    "Extract the repeated validation into a helper.",
    "Clean up technical debt in the CLI.",
  ],
};

describe("classifyTask", () => {
  for (const taskClass of Object.keys(examples) as TaskClass[]) {
    describe(taskClass, () => {
      it.each(examples[taskClass])("classifies %s", (text) => {
        const result = classifyTask(text);
        expect(result.class).toBe(taskClass);
        expect(result.confidence).toBeGreaterThan(0.5);
        expect(result.confidence).toBeLessThanOrEqual(1);
        expect(result.reasons.length).toBeGreaterThan(0);
        expect(classifyTask(text)).toEqual(result);
      });
    });
  }

  it.each(["fix", "fixes", "fixed", "fixing"])(
    "recognizes %s away from the start of the text",
    (word) => {
      expect(classifyTask(`The parser needs ${word}`).class).toBe("bug_fix");
    },
  );

  it.each([
    "monolith",
    "microservice",
    "microservices",
    "should we split",
    "boundaries",
    "service decomposition",
  ])("recognizes architecture vocabulary: %s", (topic) => {
    expect(classifyTask(`We need to discuss ${topic}`).class).toBe(
      "architecture",
    );
  });

  it.each([
    "throw",
    "throws",
    "throwing",
    "wrong",
    "incorrect",
    "hang",
    "hangs",
    "hanging",
    "freeze",
    "freezes",
    "doesn't work",
    "doesn’t work",
    "not working",
    "broken",
    "regression",
  ])("recognizes failure vocabulary: %s", (failure) => {
    expect(classifyTask(`The cache: ${failure}`).class).toBe("bug_fix");
  });

  it.each([
    "credential",
    "credentials",
    "secret",
    "secrets",
    "token",
    "tokens",
    "password",
    "passwords",
  ])("detects leaked or exposed %s in either order", (material) => {
    expect(classifyTask(`The handler leaks the user's ${material}`).class).toBe(
      "security_review",
    );
    expect(
      classifyTask(`The user's ${material} was exposed in logs`).class,
    ).toBe("security_review");
  });

  it.each([
    "leak",
    "leaks",
    "leaked",
    "leaking",
    "expose",
    "exposes",
    "exposed",
    "exposing",
  ])("detects sensitive exposure with %s in either order", (action) => {
    for (const text of [
      `The handler may ${action} the user's credential`,
      `The credentials may ${action} in logs`,
    ]) {
      const result = classifyTask(text, { failingTests: true });
      expect(result.class).toBe("security_review");
      expect(classifyTask(text, { failingTests: true })).toEqual(result);
    }
  });

  it.each([
    "The token validation function throws on expired tokens",
    "The cache leaks memory. The password prompt is ready.",
    "The secret is cached. The connection leaks memory.",
    `The token ${"remains in the cache ".repeat(10)}while memory leaks`,
  ])("requires sensitive material near the exposure: %s", (text) => {
    expect(classifyTask(text).class).not.toBe("security_review");
  });

  it("keeps review requests within their sentence", () => {
    expect(
      classifyTask("Review the cache. Authentication is supported.").class,
    ).not.toBe("security_review");
    expect(classifyTask("Review the cache. Check authentication.").class).toBe(
      "security_review",
    );
  });

  it.each([
    ["review ", "", "feature"],
    ["review ", "authentication", "security_review"],
    ["token ", "leaks", "security_review"],
    ["exposes ", "passwords", "security_review"],
  ] as const)(
    "classifies 1 MB of %j with suffix %j within a generous regression bound",
    (word, suffix, expected) => {
      const size = 1024 * 1024;
      const text =
        word
          .repeat(Math.ceil(size / word.length))
          .slice(0, size - suffix.length - 1) +
        " " +
        suffix;
      expect(Buffer.byteLength(text)).toBe(size);
      const start = performance.now();
      const result = classifyTask(text);
      const elapsed = performance.now() - start;
      expect(result.class).toBe(expected);
      // Catch catastrophic regex backtracking while allowing loaded CI workers.
      expect(elapsed).toBeLessThan(2_000);
      expect(classifyTask(text)).toEqual(result);
    },
  );

  it.each<[string, TaskClass]>([
    ["How do I add a new feature?", "question"],
    ["Teach me to refactor the architecture.", "learning"],
    ["Add a tutorial page.", "feature"],
    ["Refactor the broken parser.", "refactor"],
    ["Fix the regression after the refactor.", "bug_fix"],
    ["Design a feature for the new API.", "architecture"],
    ["Can you implement the architecture?", "feature"],
    ["Fix the SQL injection vulnerability.", "security_review"],
    ["Explain cross-site scripting.", "security_review"],
  ])("resolves mixed intent in %s", (text, expected) => {
    expect(classifyTask(text).class).toBe(expected);
  });

  it("resolves equal scores deterministically with lower confidence", () => {
    const result = classifyTask("A feature with a bug and technical debt");
    expect(result.class).toBe("bug_fix");
    expect(result.reasons).toContain(
      "Equal rule scores were resolved by the fixed precedence.",
    );
    expect(result.confidence).toBeLessThan(
      classifyTask("Fix the bug").confidence,
    );
  });

  it.each<[string, TaskSignals, TaskClass]>([
    ["Implement export", { failingTests: true }, "bug_fix"],
    ["Explain the cache", { failingTests: true }, "bug_fix"],
    ["Refactor the cache", { failingTests: true }, "bug_fix"],
    ["Design the cache", { failingTests: true }, "bug_fix"],
    ["Teach me caching", { failingTests: true }, "bug_fix"],
    ["Fix a bug", { securityTerms: ["token exposure"] }, "security_review"],
    [
      "Add an endpoint",
      {
        failingTests: true,
        filesNamed: ["api.ts"],
        securityTerms: ["authorization"],
      },
      "security_review",
    ],
    ["Security audit", { failingTests: true }, "security_review"],
    ["The next task", { filesNamed: ["router.ts"] }, "feature"],
    ["What is this?", { filesNamed: ["router.ts"] }, "question"],
    ["Refactor this", { filesNamed: ["router.test.ts"] }, "refactor"],
    ["Add export", { failingTests: false }, "feature"],
    ["Fix a bug", { securityTerms: ["", "   "] }, "bug_fix"],
    ["Anything", { filesNamed: ["", "   "] }, "feature"],
  ])("applies signal precedence to %s with %j", (text, signals, expected) => {
    const result = classifyTask(text, signals);
    expect(result.class).toBe(expected);
    expect(classifyTask(text, signals)).toEqual(result);
  });

  it("explains the decisive signals", () => {
    expect(classifyTask("Anything", { failingTests: true }).reasons).toEqual([
      "The failingTests signal takes precedence over textual intent.",
    ]);
    expect(
      classifyTask("Anything", { filesNamed: ["router.ts"] }).reasons,
    ).toContain("The filesNamed signal supplies implementation context.");
    expect(
      classifyTask("Anything", {
        failingTests: true,
        securityTerms: ["risk"],
      }).reasons,
    ).toEqual([
      "The securityTerms signal identifies a security concern.",
      "Security concerns take precedence over failingTests.",
    ]);
  });

  it.each([
    "",
    "   \n\t",
    "Proceed",
    "A featureless reconfiguration",
    "Update the README",
    "Make the API faster",
    "更新文档",
    "Actualiza el archivo de configuración",
    "Describe the cache",
    "Would the cache persist",
  ])("defaults to a feature with light verification for %j", (text) => {
    expect(classifyTask(text)).toEqual({
      class: "feature",
      confidence: text.trim() ? 0.2 : 0,
      reasons: ["no rule matched"],
    });
    expect(policyFor(classifyTask(text).class).verification).toBe("light");
  });

  it.each([
    "How does the cache work?",
    "What does the cache retain",
    "Why does the cache expire",
    "Where is the cache stored",
    "When does the cache expire",
    "Which cache is used",
    "Who owns the cache",
    "Can you summarize the cache",
    "Could you summarize the cache",
    "Does the cache persist",
    "Do cache entries expire",
    "Is the cache persistent",
    "Are cache entries persistent",
    "Explain the cache",
    "The cache persists?",
  ])("recognizes question phrasing: %s", (text) => {
    expect(classifyTask(text).class).toBe("question");
  });

  it("normalizes case, whitespace and polite prefixes", () => {
    expect(classifyTask("  PLEASE\n Could You\tADD export?  ")).toEqual(
      classifyTask("Add export?"),
    );
  });

  it("does not inflate confidence for repeated keywords", () => {
    expect(classifyTask("A bug bug bug")).toEqual(classifyTask("A bug"));
  });

  it("does not mutate supplied signals", () => {
    const signals = Object.freeze({
      filesNamed: Object.freeze(["router.ts"]),
      securityTerms: Object.freeze([]),
      failingTests: false,
    });
    expect(classifyTask("Anything", signals).class).toBe("feature");
  });
});

// Exhaustive against the store's EvidenceKind, including its singular `doc` kind.
const retentionOrder: Record<EvidenceKind, number> = {
  source: 0,
  tool_output: 1,
  test_result: 2,
  doc: 3,
  decision: 4,
  error: 5,
  inference: 6,
};

describe("policyFor", () => {
  it.each([
    ["question", [0.4, 0.1, 0.2, 0.6, 0.3, 0.2, 0.2], "none", "concise"],
    ["bug_fix", [0.9, 0.8, 1, 0.4, 0.7, 1, 0.5], "strict", "concise"],
    ["feature", [0.8, 0.5, 0.9, 0.6, 0.8, 0.6, 0.5], "light", "concise"],
    ["architecture", [0.7, 0.3, 0.4, 0.9, 1, 0.5, 0.8], "light", "detailed"],
    ["security_review", [1, 1, 1, 1, 1, 1, 1], "strict", "detailed"],
    ["learning", [0.5, 0.2, 0.3, 0.9, 0.5, 0.3, 0.6], "none", "detailed"],
    ["refactor", [0.9, 0.6, 1, 0.4, 0.7, 0.8, 0.4], "strict", "concise"],
  ] as const)(
    "returns the complete default policy for %s",
    (taskClass, levels, verification, outputStyle) => {
      const policy = policyFor(taskClass);
      expect(policy).toEqual({
        retention: Object.fromEntries(
          Object.entries(retentionOrder).map(([kind, index]) => [
            kind,
            levels[index],
          ]),
        ),
        verification,
        outputStyle,
      });
      for (const level of Object.values(policy.retention)) {
        expect(Number.isFinite(level)).toBe(true);
        expect(level).toBeGreaterThanOrEqual(0);
        expect(level).toBeLessThanOrEqual(1);
      }
    },
  );

  it("merges multiple class overrides and preserves unspecified evidence kinds", () => {
    const config: PolicyOverrides = {
      feature: {
        retention: { source: 0, doc: 1 },
        verification: "strict",
        outputStyle: "detailed",
      },
      question: { retention: { inference: 0.75 }, verification: "light" },
    };
    expect(policyFor("feature", config)).toEqual({
      ...policyFor("feature"),
      retention: { ...policyFor("feature").retention, source: 0, doc: 1 },
      verification: "strict",
      outputStyle: "detailed",
    });
    expect(policyFor("question", config)).toEqual({
      ...policyFor("question"),
      retention: { ...policyFor("question").retention, inference: 0.75 },
      verification: "light",
    });
    expect(policyFor("refactor", config)).toEqual(policyFor("refactor"));
  });

  it("accepts empty partial overrides", () => {
    expect(policyFor("feature", { feature: {} })).toEqual(policyFor("feature"));
    expect(policyFor("feature", { feature: { retention: {} } })).toEqual(
      policyFor("feature"),
    );
  });

  it.each([
    "question",
    "bug_fix",
    "feature",
    "refactor",
    "architecture",
    "learning",
  ] as const)(
    "accepts normal output for %s without changing other policy fields",
    (taskClass) => {
      expect(
        policyFor(taskClass, { [taskClass]: { outputStyle: "normal" } }),
      ).toEqual({
        ...policyFor(taskClass),
        outputStyle: "normal",
      });
    },
  );

  it.each(Object.keys(examples) as TaskClass[])(
    "treats undefined overrides as absent for %s",
    (taskClass) => {
      const defaults = policyFor(taskClass);
      expect(policyFor(taskClass, { [taskClass]: undefined })).toEqual(
        defaults,
      );
      expect(
        policyFor(taskClass, {
          [taskClass]: {
            retention: undefined,
            verification: undefined,
            outputStyle: undefined,
          },
        }),
      ).toEqual(defaults);
      expect(
        policyFor(taskClass, {
          [taskClass]: {
            retention: Object.fromEntries(
              Object.keys(retentionOrder).map((kind) => [kind, undefined]),
            ),
          },
        }),
      ).toEqual(defaults);
    },
  );

  it("merges defined overrides while ignoring undefined entries", () => {
    const config: PolicyOverrides = {
      question: undefined,
      feature: {
        retention: { source: undefined, doc: 1 },
        verification: "strict",
        outputStyle: undefined,
      },
      security_review: { retention: { source: undefined } },
    };
    expect(policyFor("feature", config)).toEqual({
      ...policyFor("feature"),
      retention: { ...policyFor("feature").retention, doc: 1 },
      verification: "strict",
    });
    expect(config.feature?.retention).toEqual({ source: undefined, doc: 1 });
    expect(policyFor("security_review", config)).toEqual(
      policyFor("security_review"),
    );
  });

  it("accepts JSON config and objects with a null prototype", () => {
    const config = JSON.parse(
      '{"learning":{"retention":{"doc":1},"verification":"light"}}',
    ) as PolicyOverrides;
    expect(policyFor("learning", config).retention.doc).toBe(1);
    expect(policyFor("learning", config).verification).toBe("light");
    expect(
      policyFor("learning", Object.assign(Object.create(null), config)),
    ).toEqual(policyFor("learning", config));
  });

  it("returns independent policies without mutating defaults or frozen config", () => {
    const config = Object.freeze({
      feature: Object.freeze({ retention: Object.freeze({ source: 0.25 }) }),
    });
    const expected = policyFor("feature", config);
    const policy = policyFor("feature", config);
    policy.retention.source = 0;
    policy.retention.doc = 0;
    policy.verification = "none";
    policy.outputStyle = "detailed";
    expect(policyFor("feature", config)).toEqual(expected);
    expect(policyFor("feature").retention.source).toBe(0.8);
    expect(config.feature.retention.source).toBe(0.25);
  });

  it("permits explicit security settings that preserve full detail", () => {
    expect(
      policyFor("security_review", {
        security_review: {
          retention: { source: 1, inference: 1 },
          verification: "strict",
          outputStyle: "detailed",
        },
      }),
    ).toEqual(policyFor("security_review"));
  });

  it.each(Object.keys(retentionOrder) as EvidenceKind[])(
    "rejects a security retention reduction for %s",
    (kind) => {
      expect(() =>
        policyFor("security_review", {
          security_review: { retention: { [kind]: 0.99 } },
        }),
      ).toThrow(`overrides.security_review.retention.${kind} must remain 1`);
    },
  );

  it.each([
    [{ security_review: { verification: "none" } }, "verification"],
    [{ security_review: { verification: "light" } }, "verification"],
    [{ security_review: { outputStyle: "concise" } }, "outputStyle"],
    [{ security_review: { outputStyle: "normal" } }, "outputStyle"],
  ] as const)("rejects weakening security settings: %j", (config, field) => {
    expect(() => policyFor("security_review", config)).toThrow(
      `overrides.security_review.${field} must remain`,
    );
    // The whole config is validated even when selecting a different class.
    expect(() => policyFor("question", config)).toThrow(TypeError);
  });

  it.each<[unknown, string]>([
    [null, "overrides must be a plain object"],
    [[], "overrides must be a plain object"],
    ["feature", "overrides must be a plain object"],
    [42, "overrides must be a plain object"],
    [new Date(), "overrides must be a plain object"],
    [Object.create({ feature: {} }), "overrides must be a plain object"],
    [{ typo: {} }, "overrides.typo: unknown task class"],
    [{ toString: {} }, "overrides.toString: unknown task class"],
    [JSON.parse('{"__proto__":{}}'), "overrides.__proto__: unknown task class"],
    [{ feature: null }, "overrides.feature must be a plain object"],
    [{ feature: [] }, "overrides.feature must be a plain object"],
    [{ feature: false }, "overrides.feature must be a plain object"],
    [{ feature: { verbosity: "detailed" } }, "overrides.feature.verbosity"],
    [{ feature: { verification: "deep" } }, "overrides.feature.verification"],
    [{ feature: { verification: null } }, "overrides.feature.verification"],
    [{ feature: { outputStyle: "verbose" } }, "overrides.feature.outputStyle"],
    [{ feature: { outputStyle: false } }, "overrides.feature.outputStyle"],
    [{ feature: { retention: null } }, "overrides.feature.retention"],
    [{ feature: { retention: [] } }, "overrides.feature.retention"],
    [{ feature: { retention: 1 } }, "overrides.feature.retention"],
    [{ feature: { retention: { docs: 1 } } }, "unknown evidence kind"],
    [{ feature: { retention: { toString: 1 } } }, "unknown evidence kind"],
    [{ feature: { retention: { source: -0.1 } } }, "between 0 and 1"],
    [{ feature: { retention: { source: 1.1 } } }, "between 0 and 1"],
    [{ feature: { retention: { source: NaN } } }, "finite number"],
    [{ feature: { retention: { source: Infinity } } }, "finite number"],
    [{ feature: { retention: { source: -Infinity } } }, "finite number"],
    [{ feature: { retention: { source: "0.5" } } }, "finite number"],
    [{ feature: { retention: { source: null } } }, "finite number"],
    [{ feature: { retention: { source: true } } }, "finite number"],
  ])("rejects invalid configuration %j", (config, message) => {
    const run = () => policyFor("question", config as PolicyOverrides);
    expect(run).toThrow(TypeError);
    expect(run).toThrow(message);
  });

  it.each(["unknown", "toString", "__proto__"])(
    "rejects unknown runtime task class %s",
    (taskClass) => {
      expect(() => policyFor(taskClass as TaskClass)).toThrow(
        `Unknown task class: ${taskClass}`,
      );
    },
  );
});
