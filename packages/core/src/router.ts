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
      pattern:
        /\b(?:bugs?|bug[ -]fix|regressions?|crash(?:es|ing)?|broken|fails?|failing|exceptions?|incorrect|errors?)\b/,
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
        /\b(?:architecture|system design|trade[ -]?offs?|scalability|service boundaries|data model|design)\b/,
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
      pattern: /^(?:what|why|how|where|when|which|who|explain|describe)\b/,
      weight: 6,
      reason: "The task asks for an explanation or information.",
    },
    {
      pattern: /^(?:can|could|would|is|are|does|do)\b|\?$/,
      weight: 2,
      reason: "The text is phrased as a question.",
    },
  ],
};

// Authentication alone is a topic, whereas these terms indicate review concerns.
const securityConcern =
  /\b(?:security[ -](?:review|audit|assessment)|(?:review|audit|assess|scan|check)\b[^.!?\n]*\b(?:security|authentication|authorization|permissions|cryptography)|vulnerabilit(?:y|ies)|exploits?|sql injection|xss|csrf|cross[ -]site scripting|path traversal|threat model(?:ing)?|privilege escalation|(?:secret|credential|data)[ -]leaks?)\b/;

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
  if (hasSecuritySignal || securityConcern.test(normalized)) {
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
      pattern.test(intent),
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
      class: "question",
      confidence: 0.2,
      reasons: ["No routing rules matched; defaulting to question."],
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
