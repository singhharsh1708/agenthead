import type { EvidenceKind } from "./evidence-store.js";

export type TaskClass =
  | "question"
  | "bug_fix"
  | "feature"
  | "architecture"
  | "security_review"
  | "learning"
  | "refactor";

export interface TaskSignals {
  failingTests?: boolean;
  filesNamed?: readonly string[];
  /** Caller-identified security concerns; nonblank entries force a review. */
  securityTerms?: readonly string[];
}

export interface TaskClassification {
  class: TaskClass;
  /** A heuristic in [0, 1], not a calibrated probability. */
  confidence: number;
  reasons: string[];
}

interface Rule {
  pattern: RegExp;
  weight: number;
  reason: string;
}

// Ties favor corrective work, then design, implementation, learning and questions.
const precedence = [
  "bug_fix",
  "refactor",
  "architecture",
  "feature",
  "learning",
  "question",
] as const;

const rules: Record<(typeof precedence)[number], readonly Rule[]> = {
  bug_fix: [
    {
      pattern: /^(?:fix|repair|debug|resolve|diagnose)\b/,
      weight: 8,
      reason: "The task requests a fix or diagnosis.",
    },
    {
      pattern: /\bfix(?:es|ed|ing)?\b/,
      weight: 4,
      reason: "The text requests or describes a fix.",
    },
    {
      pattern:
        /\b(?:bugs?|bug[ -]fix|regressions?|crash(?:es|ing)?|broken|fails?|failing|exceptions?|incorrect|errors?|throw(?:s|ing)?|wrong|hang(?:s|ing)?|freezes?|doesn['’]t work|not working)\b/,
      weight: 4,
      reason: "The text describes a failure or incorrect behavior.",
    },
  ],
  refactor: [
    {
      pattern:
        /^(?:refactor|restructure|reorganize|simplify|rename|extract|deduplicate|clean up)\b/,
      weight: 8,
      reason: "The task requests code restructuring.",
    },
    {
      pattern:
        /\b(?:refactor(?:ing)?|restructur(?:e|ing)|reorganiz(?:e|ing)|simplify|rename|deduplicate|clean up|technical debt)\b/,
      weight: 4,
      reason: "The text mentions refactoring or maintainability.",
    },
  ],
  architecture: [
    {
      pattern: /^(?:design|architect|plan|compare|evaluate)\b/,
      weight: 8,
      reason: "The task requests design or a comparison of approaches.",
    },
    {
      pattern:
        /\b(?:architecture|system design|trade[ -]?offs?|scalability|boundaries|data model|design|monolith|microservices?|should we split|service decomposition)\b/,
      weight: 4,
      reason: "The text concerns architecture or design tradeoffs.",
    },
  ],
  feature: [
    {
      pattern:
        /^(?:add|implement|create|build|introduce|enable|support|extend)\b/,
      weight: 8,
      reason: "The task requests new functionality.",
    },
    {
      pattern:
        /\b(?:add|implement|create|build|introduce|enable|feature|support|extend)\b/,
      weight: 4,
      reason: "The text mentions implementing functionality.",
    },
  ],
  learning: [
    {
      pattern:
        /^(?:teach|learn|help me (?:learn|understand)|walk me through)\b/,
      weight: 8,
      reason: "The task explicitly requests learning assistance.",
    },
    {
      pattern:
        /\b(?:teach|learn(?:ing)?|tutorial|walkthrough|walk me through|step[ -]by[ -]step)\b/,
      weight: 4,
      reason: "The text asks for instruction or a walkthrough.",
    },
  ],
  question: [
    {
      pattern: /^(?:what|why|how|where|when|which|who|explain)\b/,
      weight: 6,
      reason: "The task asks for an explanation or information.",
    },
    {
      pattern: /^(?:can|could|is|are|does|do)\b|\?$/,
      weight: 2,
      reason: "The text is phrased as a question.",
    },
  ],
};

// Authentication alone is a topic, whereas these terms indicate review concerns.
const securityConcern =
  /\b(?:security[ -](?:review|audit|assessment)|vulnerabilit(?:y|ies)|exploits?|sql injection|xss|csrf|cross[ -]site scripting|path traversal|threat model(?:ing)?|privilege escalation|(?:secret|credential|data)[ -]leaks?)\b/;

// A leak or exposure must be within 80 characters of sensitive material in the
// same sentence. The fixed bound keeps either ordering linear in input length.
const sensitiveExposure =
  /\b(?:(?:credentials?|secrets?|tokens?|passwords?)\b[^.!?]{0,80}\b(?:leak(?:s|ed|ing)?|expos(?:e[sd]?|ing))|(?:leak(?:s|ed|ing)?|expos(?:e[sd]?|ing))\b[^.!?]{0,80}\b(?:credentials?|secrets?|tokens?|passwords?))\b/;

function hasSecurityConcern(text: string): boolean {
  if (securityConcern.test(text) || sensitiveExposure.test(text)) {
    return true;
  }
  // Consume each review's remaining sentence once, rather than retrying an
  // unbounded lookahead from every review verb in the sentence.
  for (const [request] of text.matchAll(
    /\b(?:review|audit|assess|scan|check)\b[^.!?]*/g,
  )) {
    if (
      /\b(?:security|authentication|authorization|permissions|cryptography)\b/.test(
        request,
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Security concerns outrank failing tests; failing tests outrank textual intent.
 * Otherwise the strongest rule wins, with stable ties and a weak file fallback.
 * Each rule counts once, so repeating a keyword cannot inflate confidence.
 */
export function classifyTask(
  text: string,
  signals: TaskSignals = {},
): TaskClassification {
  const normalized = text.trim().toLowerCase().replace(/\s+/g, " ");
  const intent = normalized.replace(
    /^(?:(?:please|can you|could you|would you)\s+)+/,
    "",
  );
  const hasSecuritySignal = signals.securityTerms?.some((term) => term.trim());
  if (hasSecuritySignal || hasSecurityConcern(normalized)) {
    return {
      class: "security_review",
      confidence: hasSecuritySignal ? 0.99 : 0.95,
      reasons: [
        hasSecuritySignal
          ? "The securityTerms signal identifies a security concern."
          : "The text identifies a security review or vulnerability concern.",
        ...(signals.failingTests
          ? ["Security concerns take precedence over failingTests."]
          : []),
      ],
    };
  }
  if (signals.failingTests) {
    return {
      class: "bug_fix",
      confidence: 0.95,
      reasons: [
        "The failingTests signal takes precedence over textual intent.",
      ],
    };
  }

  const candidates = precedence.map((taskClass) => {
    const matches = rules[taskClass].filter(({ pattern }) =>
      pattern.test(taskClass === "question" ? normalized : intent),
    );
    const reasons = matches.map(({ reason }) => reason);
    let score = Math.max(0, ...matches.map(({ weight }) => weight));
    if (
      taskClass === "feature" &&
      signals.filesNamed?.some((file) => file.trim())
    ) {
      score = Math.max(score, 1);
      reasons.push("The filesNamed signal supplies implementation context.");
    }
    return { class: taskClass, score, reasons };
  });
  // ECMAScript's stable sort preserves the declared precedence for ties.
  candidates.sort((a, b) => b.score - a.score);
  const [best, runnerUp] = candidates;
  if (!best?.score) {
    return {
      class: "feature",
      confidence: normalized ? 0.2 : 0,
      reasons: ["no rule matched"],
    };
  }
  const margin = best.score - (runnerUp?.score ?? 0);
  if (margin === 0) {
    best.reasons.push(
      "Equal rule scores were resolved by the fixed precedence.",
    );
  }
  return {
    class: best.class,
    confidence: Math.min(
      0.95,
      0.5 + best.score * 0.04 + Math.min(margin, 4) * 0.04,
    ),
    reasons: best.reasons,
  };
}

export type VerificationDepth = "none" | "light" | "strict";
export type OutputStyle = "concise" | "normal" | "detailed";

export interface TaskPolicy {
  retention: Record<EvidenceKind, number>;
  verification: VerificationDepth;
  outputStyle: OutputStyle;
}

export interface TaskPolicyOverride {
  retention?: Partial<Record<EvidenceKind, number>>;
  verification?: VerificationDepth;
  outputStyle?: OutputStyle;
}

/** Configuration keyed by task class; unspecified fields retain their defaults. */
export type PolicyOverrides = Partial<Record<TaskClass, TaskPolicyOverride>>;

// Record<EvidenceKind, number> keeps policies exhaustive as store kinds evolve.
const defaultPolicies: Record<TaskClass, TaskPolicy> = {
  question: {
    retention: {
      source: 0.4,
      tool_output: 0.1,
      test_result: 0.2,
      doc: 0.6,
      decision: 0.3,
      error: 0.2,
      inference: 0.2,
    },
    verification: "none",
    outputStyle: "concise",
  },
  bug_fix: {
    retention: {
      source: 0.9,
      tool_output: 0.8,
      test_result: 1,
      doc: 0.4,
      decision: 0.7,
      error: 1,
      inference: 0.5,
    },
    verification: "strict",
    outputStyle: "concise",
  },
  feature: {
    retention: {
      source: 0.8,
      tool_output: 0.5,
      test_result: 0.9,
      doc: 0.6,
      decision: 0.8,
      error: 0.6,
      inference: 0.5,
    },
    verification: "light",
    outputStyle: "concise",
  },
  architecture: {
    retention: {
      source: 0.7,
      tool_output: 0.3,
      test_result: 0.4,
      doc: 0.9,
      decision: 1,
      error: 0.5,
      inference: 0.8,
    },
    verification: "light",
    outputStyle: "detailed",
  },
  security_review: {
    retention: {
      source: 1,
      tool_output: 1,
      test_result: 1,
      doc: 1,
      decision: 1,
      error: 1,
      inference: 1,
    },
    verification: "strict",
    outputStyle: "detailed",
  },
  learning: {
    retention: {
      source: 0.5,
      tool_output: 0.2,
      test_result: 0.3,
      doc: 0.9,
      decision: 0.5,
      error: 0.3,
      inference: 0.6,
    },
    verification: "none",
    outputStyle: "detailed",
  },
  refactor: {
    retention: {
      source: 0.9,
      tool_output: 0.6,
      test_result: 1,
      doc: 0.4,
      decision: 0.7,
      error: 0.8,
      inference: 0.4,
    },
    verification: "strict",
    outputStyle: "concise",
  },
};

function configRecord(value: unknown, path: string): Record<string, unknown> {
  if (
    typeof value !== "object" ||
    value === null ||
    (Object.getPrototypeOf(value) !== Object.prototype &&
      Object.getPrototypeOf(value) !== null)
  ) {
    throw new TypeError(`${path} must be a plain object`);
  }
  return value as Record<string, unknown>;
}

function validateOverrides(overrides: PolicyOverrides): void {
  for (const [taskClass, value] of Object.entries(
    configRecord(overrides, "overrides"),
  )) {
    if (value === undefined) {
      continue;
    }
    const path = `overrides.${taskClass}`;
    if (!Object.hasOwn(defaultPolicies, taskClass)) {
      throw new TypeError(`${path}: unknown task class`);
    }
    const defaults = defaultPolicies[taskClass as TaskClass];
    for (const [field, setting] of Object.entries(configRecord(value, path))) {
      if (setting === undefined) {
        continue;
      }
      const fieldPath = `${path}.${field}`;
      if (field === "retention") {
        for (const [kind, level] of Object.entries(
          configRecord(setting, fieldPath),
        )) {
          if (level === undefined) {
            continue;
          }
          const kindPath = `${fieldPath}.${kind}`;
          if (!Object.hasOwn(defaults.retention, kind)) {
            throw new TypeError(`${kindPath}: unknown evidence kind`);
          }
          if (
            typeof level !== "number" ||
            !Number.isFinite(level) ||
            level < 0 ||
            level > 1
          ) {
            throw new TypeError(
              `${kindPath} must be a finite number between 0 and 1`,
            );
          }
          if (taskClass === "security_review" && level !== 1) {
            throw new TypeError(
              `${kindPath} must remain 1 for security reviews`,
            );
          }
        }
      } else if (field === "verification") {
        if (
          typeof setting !== "string" ||
          !["none", "light", "strict"].includes(setting)
        ) {
          throw new TypeError(`${fieldPath} must be none, light or strict`);
        }
        if (taskClass === "security_review" && setting !== "strict") {
          throw new TypeError(
            `${fieldPath} must remain strict for security reviews`,
          );
        }
      } else if (field === "outputStyle") {
        if (
          setting !== "concise" &&
          setting !== "normal" &&
          setting !== "detailed"
        ) {
          throw new TypeError(
            `${fieldPath} must be concise, normal or detailed`,
          );
        }
        if (taskClass === "security_review" && setting !== "detailed") {
          throw new TypeError(
            `${fieldPath} must remain detailed for security reviews`,
          );
        }
      } else {
        throw new TypeError(`${fieldPath}: unknown policy field`);
      }
    }
  }
}

/**
 * Deep-merge a class's overrides into a fresh policy. Validate the entire config,
 * including unused classes, so invalid settings cannot remain silently dormant.
 * Security reviews always retain all evidence with strict, detailed verification.
 */
export function policyFor(
  taskClass: TaskClass,
  overrides: PolicyOverrides = {},
): TaskPolicy {
  if (!Object.hasOwn(defaultPolicies, taskClass)) {
    throw new TypeError(`Unknown task class: ${String(taskClass)}`);
  }
  validateOverrides(overrides);
  const defaults = defaultPolicies[taskClass];
  const override = Object.hasOwn(overrides, taskClass)
    ? overrides[taskClass]
    : undefined;
  const retention = { ...defaults.retention };
  for (const [kind, level] of Object.entries(override?.retention ?? {})) {
    if (level !== undefined) {
      retention[kind as EvidenceKind] = level;
    }
  }
  return {
    retention,
    verification: override?.verification ?? defaults.verification,
    outputStyle: override?.outputStyle ?? defaults.outputStyle,
  };
}
