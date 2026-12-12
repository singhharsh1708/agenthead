/** Limits apply equally to baseline and AgentHead configurations. */
export const CODEX_MAX_ATTEMPTS = 100;
export const CODEX_DEFAULT_TIMEOUT_MS = 300_000;
export const CODEX_MAX_TIMEOUT_MS = 600_000;

// ReasoningEffort values in Codex CLI 0.166. Model support can be narrower.
export const CODEX_EFFORTS = [
  "none",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
  "ultra",
  "persistent",
] as const;

export function validateCodexConfig(config: {
  effort?: string;
  mcpMode?: string;
  attemptTimeoutMs?: number;
  maxAttempts?: number;
}): void {
  if (
    config.mcpMode !== undefined &&
    !["hybrid", "prepended", "tools"].includes(config.mcpMode)
  )
    throw new Error("Codex mcpMode must be hybrid, prepended or tools");
  if (!CODEX_EFFORTS.some((effort) => effort === config.effort))
    throw new Error(`Codex effort must be one of: ${CODEX_EFFORTS.join(", ")}`);
  validateAttemptLimits(config, CODEX_MAX_TIMEOUT_MS, "Codex");
}

export function validateAttemptLimits(
  config: { attemptTimeoutMs?: number; maxAttempts?: number },
  maxTimeoutMs: number,
  label: string,
): void {
  const timeout = config.attemptTimeoutMs;
  if (
    timeout !== undefined &&
    (!Number.isFinite(timeout) || timeout <= 0 || timeout > maxTimeoutMs)
  )
    throw new Error(
      `${label} attempt timeout must be positive and at most ${maxTimeoutMs / 1000} seconds`,
    );
  const cap = config.maxAttempts ?? CODEX_MAX_ATTEMPTS;
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > CODEX_MAX_ATTEMPTS)
    throw new Error(
      `${label} max attempts must be an integer from 1 to ${CODEX_MAX_ATTEMPTS}`,
    );
}
