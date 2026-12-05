/** Limits are identical for both configurations and cannot be raised past these ceilings. */
export const CODEX_MAX_ATTEMPTS = 100;
export const CODEX_DEFAULT_TIMEOUT_MS = 300_000;
export const CODEX_MAX_TIMEOUT_MS = 600_000;

export function validateCodexConfig(config: {
  effort?: string;
  attemptTimeoutMs?: number;
  maxAttempts?: number;
}): void {
  if (!config.effort || !/^[a-z][a-z0-9_-]*$/.test(config.effort))
    throw new Error(
      "Codex requires a non-empty reasoning effort (for example medium)",
    );
  const timeout = config.attemptTimeoutMs ?? CODEX_DEFAULT_TIMEOUT_MS;
  if (
    !Number.isFinite(timeout) ||
    timeout <= 0 ||
    timeout > CODEX_MAX_TIMEOUT_MS
  )
    throw new Error(
      `Codex attempt timeout must be positive and at most ${CODEX_MAX_TIMEOUT_MS / 1000} seconds`,
    );
  const cap = config.maxAttempts ?? CODEX_MAX_ATTEMPTS;
  if (!Number.isSafeInteger(cap) || cap < 1 || cap > CODEX_MAX_ATTEMPTS)
    throw new Error(
      `Codex max attempts must be an integer from 1 to ${CODEX_MAX_ATTEMPTS}`,
    );
}
