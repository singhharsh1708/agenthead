import type { RunResult } from "./adapters.js";

/**
 * A verifier whose first this-many calls all report that it could not run any
 * command has a broken sandbox or shell, not a patch worth a BLOCK. A caller that
 * counts calls (the benchmarks do) stops there and records an infrastructure
 * failure instead of grading the rest of the run on verdicts nobody earned.
 */
export const VERIFIER_BLIND_LIMIT = 3;

/**
 * Signatures of a sandbox that cannot start a command: the helper's own error
 * lines, which a verifier quotes when it reports them, and the adapter's note
 * that it denied Bash. Only these. A verifier's own words ("I could not run the
 * tests") are no evidence about the environment: they also describe a missing
 * dependency or an unbuilt extension, and a review that discusses a shell.
 */
const blindText = [
  /apply-seccomp/i,
  /nested userns/i,
  /\bbwrap: /i,
  /sandbox could not be confirmed/i,
];

/**
 * True when a verify call ended without having run a command and its output
 * carries a sandbox failure signature. Requires no CHECK line: a verifier that
 * ran something and reported it is working, whatever its verdict. The Claude CLI
 * is run with --output-format json, which reports no tool results, so the
 * signature is the evidence there is.
 */
export function verifierCouldNotRunCommands(
  result: Pick<RunResult, "finalMessage" | "stderrTail">,
): boolean {
  if (/^CHECK: /m.test(result.finalMessage)) return false;
  const text = `${result.finalMessage}\n${result.stderrTail}`;
  return blindText.some((pattern) => pattern.test(text));
}
