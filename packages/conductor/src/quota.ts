import type { RunResult } from "./adapters.js";

export type QuotaFailure = "rate-limit" | "quota";

/** CLI exit 1 is shared by ordinary failures: require provider diagnostics. */
export function quotaFailure(
  result: Pick<
    RunResult,
    "exitCode" | "timedOut" | "stdoutTail" | "stderrTail" | "finalMessage"
  >,
): QuotaFailure | undefined {
  if (result.timedOut || result.exitCode === 0) return undefined;
  const text = `${result.stderrTail}\n${result.stdoutTail}\n${result.finalMessage}`;
  if (
    result.exitCode === 402 ||
    /(?:you (?:have )?(?:reached|exceeded) your (?:usage|request|monthly|spending) limit|exceeded your (?:current )?quota|insufficient[_ -]quota|quota[_ -](?:exceeded|exhausted)|usage[_ -]limit[_ -]reached|hit your (?:usage|spending) limit|out of (?:credits|usage)|no (?:remaining )?credits|credit balance.*(?:low|exhausted)|resource_exhausted|monthly.*limit.*reached)/i.test(
      text,
    )
  )
    return "quota";
  if (
    result.exitCode === 429 ||
    /(?:rate[_ -]?limit(?:ed|ing|_error|_exceeded)?|too many requests|http\s*429|you(?:'|’)ve hit your limit|limit reached.*(?:reset|try again))/i.test(
      text,
    )
  )
    return "rate-limit";
  return undefined;
}
