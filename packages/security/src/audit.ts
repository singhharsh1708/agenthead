import { randomUUID } from "node:crypto";
import { SecretFilter, type EvidenceStore } from "@agenthead/core";
import { digest, record } from "./findings.js";
import type { ScopeGuard } from "./scope.js";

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
  store.ledgerAdd({
    task_id: auditTask,
    kind: "fact",
    provenance: "observed",
    produced_by: "@agenthead/security",
    text: JSON.stringify({ ...data, action }),
  });
}
export function events(store: EvidenceStore): AuditEvent[] {
  return store
    .ledgerEntries(auditTask)
    .filter(
      (entry) =>
        entry.kind === "fact" && entry.produced_by === "@agenthead/security",
    )
    .flatMap((entry) => {
      try {
        const value = record(JSON.parse(entry.text ?? "{}"));
        return typeof value.action === "string" ? [value as AuditEvent] : [];
      } catch {
        return [];
      }
    });
}
export interface ApprovalRequest {
  id: string;
  operation: string;
  context: unknown;
  binding: string;
}
export interface ApprovalOptions {
  approve?: string;
  /** Only a human-facing TTY callback belongs here; MCP never supplies one. */
  prompt?: (request: ApprovalRequest) => Promise<boolean>;
  onRequest?: (request: ApprovalRequest) => void;
}
export class ApprovalRequired extends Error {
  override name = "ApprovalRequired";
  constructor(readonly request: ApprovalRequest) {
    super(
      `Human approval required for ${request.operation}. Operation ${request.id}; review its ledger request, then repeat with --approve ${request.id}`,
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
  const binding = digest(
    JSON.stringify({
      root: guard.boundary.root,
      scope: guard.scope,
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
    const old = history.find(
      (event) =>
        event.action === "approval_requested" && event.id === options.approve,
    );
    if (
      !old ||
      old.binding !== binding ||
      history.some(
        (event) =>
          event.action === "approval_granted" && event.id === options.approve,
      )
    ) {
      audit(store, "approval_denied", {
        id: options.approve,
        operation,
        reason: "unknown, stale, mismatched or consumed operation",
      });
      throw new Error(
        "Approval refused: unknown, stale, mismatched or consumed operation ID",
      );
    }
    request = { id: options.approve, operation, context: safeContext, binding };
  } else {
    request = {
      id: `security-${randomUUID()}`,
      operation,
      context: safeContext,
      binding,
    };
    audit(store, "approval_requested", { ...request });
    options.onRequest?.(request);
    if (!options.prompt || !(await options.prompt(request))) {
      audit(store, "approval_denied", {
        id: request.id,
        operation,
        reason: options.prompt
          ? "human denied"
          : "non-interactive default deny",
      });
      throw new ApprovalRequired(request);
    }
  }
  audit(store, "approval_granted", {
    id: request.id,
    operation,
    binding,
    provenance: options.approve ? "explicit operation-id flag" : "human TTY",
  });
  return request;
}
