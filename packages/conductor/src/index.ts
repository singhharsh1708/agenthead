export {
  ClaudeAgentAdapter,
  UNSANDBOXED_BASH_DENY,
  localClaudeEnv,
  CodexAgentAdapter,
  CursorAgentAdapter,
  CommandAgentAdapter,
  DEFAULT_TIMEOUT_MS,
  type AgentAdapter,
  type AgentProcessEvent,
  type AdapterOptions,
  type CommandAdapterOptions,
  type RunOptions,
  type RunResult,
  type UsageMetadata,
  type SessionHandle,
  type VerifierSandbox,
} from "./adapters.js";
export {
  agentRegistry,
  discoverAgents,
  findBinary,
  type AgentStatus,
  type DiscoveryOptions,
} from "./discovery.js";
export {
  renderLocalization,
  renderPack,
  renderPackSummary,
  sentPack,
  renderTaskPrompt,
  type AgentContext,
} from "./agent-context.js";
export {
  activeAgents,
  killActiveAgents,
  killProcessGroup,
  startAgentProcess,
  executable,
} from "./processes.js";
export { copyCodexAuth, credentials, preserveAuth } from "./codex-auth.js";
export {
  differenceUsage,
  fingerprintPrompt,
  type PromptFingerprint,
  object,
  parseCodexUsage,
  parseClaudeUsage,
  type DifferencedUsage,
  type SessionReport,
  type TokenUsage,
} from "./usage.js";
export { scrubOutputTail } from "./output.js";
export const packageName = "@agenthead/conductor";
export {
  runTask,
  DEFAULT_BUDGET_TOKENS,
  DEFAULT_MAX_ROUNDS,
  DEFAULT_IMPLEMENT_RESERVE,
  BENCH_IMPLEMENT_RESERVE,
  DEFAULT_VERIFY_TIMEOUT_MS,
  SHORT_TASK_DIFF_BYTES,
  TASK_CALLS,
  type TaskCall,
  type PromptOrder,
  type RunTaskOptions,
  type SessionReuse,
  type RunDependencies,
  type RunSummary,
  type AgentCooldown,
  type RunAttempt,
} from "./run.js";

export {
  runCheckCommand,
  checkEnvironment,
  checkTreeDigest,
  requiredCheckFailure,
  type CheckCommandOptions,
  type CheckCommandResult,
} from "./check-command.js";
export {
  DEFAULT_PROTECTED_GLOBS,
  MAX_REPRO_REGENERATIONS,
  type ReproOptions,
  type ReproOutcome,
  type ReproSummary,
} from "./repro.js";

export { runParallel } from "./parallel.js";
export type {
  ParallelPart,
  ParallelOptions,
  ParallelPartResult,
  ParallelReport,
} from "./parallel.js";
export { validateOwnership } from "./ownership.js";
// Shared worktree capture and storage audit for defensive remediation callers.
export {
  snapshot,
  changes,
  snapshotStorage,
  storageChanges,
} from "./changes.js";
export type { Snapshot } from "./changes.js";

export { quotaFailure, type QuotaFailure } from "./quota.js";
export {
  VERIFIER_BLIND_LIMIT,
  verifierCouldNotRunCommands,
} from "./verifier-health.js";

export {
  DevinAgentAdapter,
  type DevinAdapterOptions,
  type DevinSession,
} from "./devin.js";
export { agentLaunch } from "./windows-launch.js";
export {
  DEVIN_CLI_DEFAULT_MODEL,
  DEVIN_LOGIN_MESSAGE,
  DEVIN_LOGIN_UNCONFIRMED_MESSAGE,
  DevinCliAdapter,
  devinAuthStatus,
  parseAtif,
  type AtifSummary,
  type DevinCliOptions,
  type DevinCliSandbox,
} from "./devin-cli.js";

export {
  CONTEXT_FIX,
  DEFAULT_LOCAL_CONCURRENCY,
  DEFAULT_LOCAL_CONTEXT_TOKENS,
  DEFAULT_LOCAL_KEEP_ALIVE,
  GIB,
  LocalModelError,
  LocalModelManager,
  checkFit,
  classifyLocalFailure,
  defaultMarginBytes,
  kvBytesPerToken,
  localEndpoint,
  pullCommand,
  resetLocalGates,
  sameModelName,
  startCommand,
  summarizeLocal,
  type InstalledModel,
  type LoadedModel,
  type LocalCallMetrics,
  type LocalCheck,
  type LocalEndpoint,
  type LocalFailureKind,
  type LocalLease,
  type LocalModelManagerOptions,
  type LocalSummary,
  type LocalTarget,
  type MemoryFit,
  type WarmResult,
} from "./local-models.js";

export type { ProtectionSummary } from "./protection.js";
