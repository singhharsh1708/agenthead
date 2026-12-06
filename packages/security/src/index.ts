export const packageName = "@agenthead/security";
export { Security } from "./security.js";
export type {
  ScanOptions,
  ScanReport,
  ToolReport,
  SecurityDependencies,
} from "./security.js";
export {
  defaultScope,
  initScope,
  loadScope,
  validateScope,
  ScopeGuard,
  ScopeError,
  scannerTools,
  scopeFile,
} from "./scope.js";
export type { SecurityScope, ScannerTool } from "./scope.js";
export {
  parseSarif,
  parseGitleaks,
  parseOsv,
  parseSbom,
  parseTrivy,
  parseBandit,
  severities,
} from "./findings.js";
export type { Finding, Severity } from "./findings.js";
export {
  audit,
  events,
  auditTask,
  requireApproval,
  ApprovalRequired,
} from "./audit.js";
export type { ApprovalOptions, ApprovalRequest } from "./audit.js";
export { fixFinding } from "./fix.js";
export type { FixOptions, FixResult } from "./fix.js";
export { installed, runProcess } from "./runner.js";
export type { ProcessRequest, ProcessResult, ProcessRunner } from "./runner.js";

export { loadTools, toolsFile } from "./tools.js";
export { scopeHash } from "./scope.js";
export type {
  VerifyArtifactOptions,
  ArtifactVerification,
  VerificationCheck,
} from "./verification.js";
