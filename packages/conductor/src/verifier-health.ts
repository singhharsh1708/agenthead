import type { RunResult } from "./adapters.js";

/**
 * A verifier whose first this-many calls all report that it could not run any
 * command has a broken sandbox or shell, not a patch worth a BLOCK. A caller that
 * counts calls (the benchmarks do) stops there and records an infrastructure
 * failure instead of grading the rest of the run on verdicts nobody earned.
 */
export const VERIFIER_BLIND_LIMIT = 3;

/** What a verifier says, or what the sandbox prints, when no command can start. */
const blindText = [
  // The sandbox helper's own errors.
  /apply-seccomp/i,
  /nested userns/i,
  /\bbwrap:/i,
  /bubblewrap/i,
  /sandbox could not be confirmed/i,
  // The verifier's own words.
  /(?:could not|couldn'?t|can(?:no|')t|unable to|failed to) (?:run|execute|start|launch) (?:any|every|a|the|my)\b[^.\n]{0,40}\b(?:checks?|commands?|shell|tests?)/i,
  /(?:every|any|all|each)\s+(?:shell\s+|bash\s+)?commands?\s+(?:fails?|failed|errors?|is blocked|was blocked|are blocked)/i,
  /\b(?:no|without a|without any) (?:working )?(?:shell|bash)\b/i,
  /bash (?:tool )?(?:is|was) (?:denied|disabled|unavailable|blocked)/i,
];

/**
 * True when a verify call ended without having run a command, for a reason
 * about the environment. Requires no CHECK line: a verifier that ran something
 * and reported it is working, whatever its verdict.
 */
export function verifierCouldNotRunCommands(
  result: Pick<RunResult, "finalMessage" | "stderrTail">,
): boolean {
  if (/^CHECK: /m.test(result.finalMessage)) return false;
  const text = `${result.finalMessage}\n${result.stderrTail}`;
  return blindText.some((pattern) => pattern.test(text));
}
