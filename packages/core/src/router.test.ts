import { describe, expect, it } from "vitest";
import { classifyTask, type TaskClass, type TaskSignals } from "./index.js";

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
  ],
  security_review: [
    "Perform a security review of the API.",
    "Audit authorization and permissions.",
    "Check the query builder for SQL injection.",
    "Review the credential leak in the logs.",
    "Threat modeling for the upload endpoint.",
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
    ["Anything", { filesNamed: ["", "   "] }, "question"],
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

  it.each(["", "   \n\t", "Proceed", "A featureless reconfiguration"])(
    "defaults to a low-confidence question for %j",
    (text) => {
      expect(classifyTask(text)).toEqual({
        class: "question",
        confidence: 0.2,
        reasons: ["No routing rules matched; defaulting to question."],
      });
    },
  );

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
