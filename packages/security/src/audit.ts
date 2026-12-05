import { randomUUID } from "node:crypto";
import { SecretFilter, type EvidenceStore } from "@agenthead/core";
import { digest } from "./findings.js";
import { scopeHash, type ScopeGuard } from "./scope.js";

export const auditTask = "security";
export interface AuditEvent {
  action: string;
  [key: string]: unknown;
}
export function audit(
  store: EvidenceStore,
  action: string,
  data: Record<string, unknown> = {},
): void {
  data = { ...data, at: new Date().toISOString() };
  store.securityAuditAppend({ ...data, action });
  store.ledgerAdd({
    task_id: auditTask,
    kind: "fact",
    provenance: "observed",
    produced_by: "@agenthead/security",
    text: JSON.stringify({ ...data, action }),
  });
}
export function events(store: EvidenceStore): AuditEvent[] {
  return store.securityAuditEntries().map((value) => value as AuditEvent);
}
export interface ApprovalRequest {
  id: string;
  operation: string;
  context: unknown;
  binding: string;
  createdAt: number;
  expiresAt: number;
  scopeHash: string;
}
export interface ApprovalOptions {
  approve?: string;
  onRequest?: (request: ApprovalRequest) => void;
}
export class ApprovalRequired extends Error {
  override name = "ApprovalRequired";
  constructor(readonly request: ApprovalRequest) {
    super(
      `Human approval required for ${request.operation}. Run 'agenthead security approve ${request.id}' in your own terminal to review and authorise this request (stdin and stdout must both be interactive TTYs; enter the confirmation code shown on /dev/tty within 60 seconds; unknown, unauthorised, stale, mismatched, expired or consumed IDs are refused)`,
    );
  }
}
/** One-shot approval bound to the exact operation, scope, workspace and inputs. */
export async function requireApproval(
  store: EvidenceStore,
  guard: ScopeGuard,
  operation: string,
  context: unknown,
  options: ApprovalOptions = {},
): Promise<ApprovalRequest> {
  if (scopeHash(guard.root) !== guard.scopeHash)
    throw new ApprovalRequired({
      id: "stale-scope",
      operation,
      context: null,
      binding: "",
      createdAt: 0,
      expiresAt: 0,
      scopeHash: guard.scopeHash,
    });
  const binding = digest(
    JSON.stringify({
      root: guard.boundary.root,
      scope: guard.scope,
      scopeHash: guard.scopeHash,
      operation,
      context,
    }),
  );
  const safeContext: unknown = JSON.parse(
    new SecretFilter().redact(JSON.stringify(context ?? null)),
  );
  let request: ApprovalRequest;
  if (options.approve) {
    const history = events(store);
    const requestedIndex = history.findIndex(
      (event) =>
        event.action === "approval_requested" && event.id === options.approve,
    );
    const old = history[requestedIndex];
    // Audit rows are ordered by their database sequence, not wall-clock time.
    // A request ID alone is never authority to execute an operation.
    const authorised = history
      .slice(requestedIndex + 1)
      .some(
        (event) =>
          event.action === "approval_authorised" &&
          event.id === options.approve &&
          event.binding === binding &&
          event.command === "agenthead security approve",
      );
    if (
      !old ||
      !authorised ||
      old.binding !== binding ||
      typeof old.expiresAt !== "number" ||
      !Number.isFinite(old.expiresAt) ||
      Date.now() >= old.expiresAt ||
      history.some(
        (event) =>
          event.action === "approval_revoked" && event.id === options.approve,
      ) ||
      history.some(
        (event) =>
          event.action === "approval_granted" && event.id === options.approve,
      )
    ) {
      audit(store, "approval_denied", {
        id: options.approve,
        operation,
        reason:
          "unknown, unauthorised, stale, mismatched, expired or consumed operation",
      });
      throw new ApprovalRequired({
        id: options.approve,
        operation,
        context: safeContext,
        binding,
        createdAt: 0,
        expiresAt: 0,
        scopeHash: guard.scopeHash,
      });
    }
    request = {
      id: options.approve,
      operation,
      context: safeContext,
      binding,
      createdAt: Number(old.createdAt),
      expiresAt: Number(old.expiresAt),
      scopeHash: guard.scopeHash,
    };
  } else {
    request = {
      id: `security-${randomUUID()}`,
      operation,
      context: safeContext,
      binding,
      createdAt: Date.now(),
      expiresAt: Date.now() + 15 * 60_000,
      scopeHash: guard.scopeHash,
    };
    audit(store, "approval_requested", { ...request });
    options.onRequest?.(request);
    audit(store, "approval_denied", {
      id: request.id,
      operation,
      reason: "awaiting human terminal authorisation",
    });
    throw new ApprovalRequired(request);
  }
  if (
    Date.now() >= request.expiresAt ||
    scopeHash(guard.root) !== guard.scopeHash
  )
    throw new ApprovalRequired(request);
  // Unique database index makes concurrent/reentrant consumption fail closed.
  audit(store, "approval_granted", {
    id: request.id,
    operation,
    binding,
    expiresAt: request.expiresAt,
    provenance: "TTY-authorised operation-id flag",
  });
  return request;
}
