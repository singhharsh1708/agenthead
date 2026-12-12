export const packageName = "@agenthead/core";
export {
  approximateTokenCounter,
  CompressorRegistry,
  tokenContentKind,
} from "./compressors.js";
export type {
  CompressionResult,
  CompressionSource,
  Compressor,
  TokenCounter,
  TokenContentKind,
} from "./compressors.js";
export {
  adaptiveBudget,
  buildPack,
  DEFAULT_MINIMAL_FILES,
  DEFAULT_MINIMAL_TOKENS,
  DEFAULT_NOOP_BELOW_TOKENS,
  DEFAULT_PACK_KNEE_GAP,
  DEFAULT_PACK_MIN_SCORE,
  DEFAULT_PACK_REL_CUTOFF,
} from "./pack.js";
export {
  DEFAULT_PACK_LAYOUT,
  PACK_LAYOUTS,
  parsePackLayout,
  RECITE_INSTRUCTION,
  taskLastLayout,
} from "./layout.js";
export type { PackLayout, PackPosition } from "./layout.js";
export type {
  BuildPackOptions,
  ContextPack,
  GraphSignals,
  NoopReason,
  OmittedPackItem,
  PackItem,
  PackLocalize,
  PackPolicy,
  PackSizeMode,
  PackSizeOptions,
  PackStop,
} from "./pack.js";
export {
  DEFAULT_LOCALIZE_FILES,
  DEFAULT_LOCALIZE_HOPS,
  DEFAULT_LOCALIZE_SYMBOLS,
} from "./localize.js";
export type {
  FileCandidate,
  LineCandidate,
  Localization,
  LocalizationFallback,
  LocalizeOptions,
  PackLocalization,
  SymbolCandidate,
} from "./localize.js";
export {
  BlobCorruptedError,
  BlobNotFoundError,
  ExcludedPathError,
  ForbiddenContentError,
  InvalidQueryError,
  OutsideProjectError,
  RecoveryNotFoundError,
  RecoveryStaleError,
  SourceNotFoundError,
  StorageSymlinkError,
  StoreSourceError,
  UnknownRecordError,
} from "./errors.js";
export { EvidenceStore } from "./evidence-store.js";
export { resolveProjectRoot } from "./project-root.js";
export { snapshotEvidenceRows } from "./evidence-audit.js";
export type { EvidenceRowsSnapshot } from "./evidence-audit.js";
export {
  decisionStatuses,
  memoryLimits,
  taskStates,
} from "./project-memory.js";
export type {
  Citations,
  Decision,
  DecisionInput,
  DecisionStatus,
  ProjectMemory,
  StaleLink,
  Task,
  TaskInput,
  TaskState,
  TaskUpdate,
} from "./project-memory.js";
export type {
  EvidenceInput,
  EvidenceKind,
  EvidenceRecord,
  EvidenceSource,
  EvidenceStoreOptions,
  Provenance,
  RecoveryHandle,
  RecoveryOptions,
  RecoveryStats,
} from "./evidence-store.js";
export { executionFailure } from "./verification-ledger.js";
export type {
  CheckExecution,
  LedgerEntry,
  LedgerInput,
  LedgerKind,
  LedgerProvenance,
  StatusOptions,
  TaskCheck,
  TaskStatus,
} from "./verification-ledger.js";
export { WorkspaceBoundary } from "./workspace-boundary.js";
export type { WorkspaceBoundaryOptions } from "./workspace-boundary.js";
export { SecretFilter } from "./secret-filter.js";
export type { SecretFilterOptions, SecretPattern } from "./secret-filter.js";
export { classifyTask, policyFor } from "./router.js";
export {
  DEFAULT_ROUTING_AGENTS,
  DEFAULT_ROUTING_PROFILES,
  LOCAL_AGENTS,
  LOCAL_PROVIDERS,
  LOCAL_PROVIDER_URLS,
  independenceKey,
  isLocalTarget,
  localModelsFor,
  localOrigin,
  localTargetsOf,
  loadRoutingConfig,
  routingTargets,
  validateLocalBaseUrl,
  routeTask,
  routingCandidates,
  validateRoutingConfig,
} from "./routing.js";
export type {
  AvailableAgent,
  ChangeRisk,
  ChangeSize,
  LocalProvider,
  LocalSettings,
  RoutingChoice,
  RoutingConfig,
  RoutingDecision,
  RoutingEffort,
  RoutingInput,
  RoutingProfile,
  RoutingRole,
  RoutingTarget,
} from "./routing.js";
export type {
  OutputStyle,
  PolicyOverrides,
  TaskClass,
  TaskClassification,
  TaskPolicy,
  TaskPolicyOverride,
  TaskSignals,
  VerificationDepth,
} from "./router.js";

export * from "./pricing.js";

export { benchObservations, learnRouting } from "./routing-learning.js";
export type {
  RoutingObservation,
  LearningRow,
  RoutingLearning,
} from "./routing-learning.js";
export { agentLaunch, quoteBatchArgument } from "./windows-launch.js";
export { binaryCandidates } from "./binary-candidates.js";

export { killProcessGroup } from "./process-tree.js";
export {
  recordToolCall,
  readToolCalls,
  summarizeToolCalls,
} from "./tool-telemetry.js";
export type { ToolCall } from "./tool-telemetry.js";

export * from "./repack.js";
