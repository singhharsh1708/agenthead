import type { RunResult } from "./adapters.js";

export type QuotaFailure = "rate-limit" | "quota";

// Only diagnostic-shaped stderr lines count. Agent reports and command/test
// output often discuss these same terms without being provider failures.
const diagnostic =
  /^(?:(?:\S+\s+)?(?:ERROR|WARN)\b[\s:.-]*|(?:Error|APIError|RateLimitError|HTTPError|ResourceExhausted)(?:\s*\[[^\]]+\])?\s*:\s*|(?:Devin|Codex|Claude|Cursor|OpenAI|Anthropic)\s+(?:HTTP\s+|(?:API\s+)?error\s*:\s*)|HTTP\s+(?:402|429)\b|(?:402|429)\s+|\{.*"(?:error|type|code)"\s*:|you(?:'|’)ve hit your limit\b|you (?:have )?(?:reached|exceeded|hit) your (?:usage|request|monthly|spending) limit\b|credit balance (?:is )?(?:too low|exhausted)\b|(?:RESOURCE_EXHAUSTED|insufficient_quota|quota_exceeded|quota_exhausted|usage_limit_reached|rate_limit_error|rate_limit_exceeded)\b|(?:rate limit|quota) (?:exceeded|exhausted|reached)\b|too many requests\s*$)/i;
const quota =
  /(?:\b402\b|you (?:have )?(?:reached|exceeded) your (?:usage|request|monthly|spending) limit|exceeded your (?:current )?quota|insufficient[_ -]quota|quota[_ -](?:exceeded|exhausted)|usage[_ -]limit[_ -]reached|hit your (?:usage|spending) limit|out of (?:credits|usage)|no (?:remaining )?credits|credit balance.*(?:low|exhausted)|resource_exhausted|monthly.*limit.*reached)/i;
const rateLimit =
  /(?:\brate[_ -]?limit(?:ed|ing|_error|_exceeded)?\b|too many requests|http\s*429|\b429\b|you(?:'|’)ve hit your limit|limit reached.*(?:reset|try again))/i;

/** Exit codes alone and agent-written stdout/final messages are not evidence. */
export function quotaFailure(
  result: Pick<
    RunResult,
    "exitCode" | "timedOut" | "stdoutTail" | "stderrTail" | "finalMessage"
  >,
): QuotaFailure | undefined {
  if (result.timedOut || result.exitCode === 0) return undefined;
  const lines = result.stderrTail
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => diagnostic.test(line));
  if (lines.some((line) => quota.test(line))) return "quota";
  if (lines.some((line) => rateLimit.test(line))) return "rate-limit";
  return undefined;
}
