import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import { EvidenceStore } from "@agenthead/core";
import {
  Security,
  ApprovalRequired,
  audit,
  events,
  fixFinding,
  initScope,
  loadScope,
  severities,
  type ApprovalOptions,
  type Severity,
} from "@agenthead/security";
import { UsageError, emit, openStore, parse, type Context } from "./context.js";
import { loadAgents, nativeAgents } from "./run-command.js";

export async function security(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    tools: { type: "string" },
    severity: { type: "string" },
    approve: { type: "string" },
    agents: { type: "string" },
    path: { type: "string" },
    reason: { type: "string" },
    "max-rounds": { type: "string" },
    "fail-on": { type: "string" },
    open: { type: "boolean" },
    fixed: { type: "boolean" },
    all: { type: "boolean" },
  });
  const [command, argument, ...extra] = positionals;
  if (extra.length || !command)
    throw new UsageError(
      "agenthead security takes scope init|show, scan, findings, sbom or fix <finding-id>",
    );
  if (command === "scope") {
    if (!["init", "show"].includes(argument ?? ""))
      throw new UsageError("agenthead security scope init|show");
    const scope = argument === "init" ? initScope(ctx.cwd) : loadScope(ctx.cwd);
    // Viewing scope never changes its file. Audit records use the existing ledger.
    const store = new EvidenceStore(ctx.cwd);
    try {
      audit(store, argument === "init" ? "scope_initialized" : "scope_viewed");
    } finally {
      store.close();
    }
    emit(ctx, values.json, scope, JSON.stringify(scope, null, 2));
    return 0;
  }
  if (
    ![
      "scan",
      "findings",
      "sbom",
      "fix",
      "show",
      "ingest",
      "suppress",
      "audit",
      "deny",
      "approve",
    ].includes(command) ||
    (["fix", "show", "ingest", "suppress", "deny", "approve"].includes(command)
      ? !argument
      : argument !== undefined)
  )
    throw new UsageError(
      "agenthead security takes scan, findings, sbom or fix <finding-id>",
    );
  if (values.severity && !severities.includes(values.severity as Severity))
    throw new UsageError(`--severity must be ${severities.join("|")}`);
  const store = openStore(ctx);
  try {
    const service = new Security(ctx.cwd, store);
    const approval: ApprovalOptions = {
      approve: values.approve,
      isTTY: !!ctx.stdin.isTTY,
      onRequest: (request) =>
        ctx.stderr.write(
          `Security approval request: ${JSON.stringify(request)}\n`,
        ),
      prompt:
        ctx.stdin.isTTY && !values.json
          ? async (request) => {
              const terminal = createInterface({
                input: ctx.stdin as Readable,
                output: ctx.stderr as Writable,
              });
              try {
                return (
                  (
                    await terminal.question(
                      `Approve ${request.operation} (${request.id})? Type yes: `,
                    )
                  ).trim() === "yes"
                );
              } finally {
                terminal.close();
              }
            }
          : undefined,
    };
    if (command === "audit") {
      const log = events(store);
      emit(ctx, values.json, log, JSON.stringify(log, null, 2));
      return 0;
    }
    if (command === "approve") {
      const request = events(store).find(
        (e) => e.action === "approval_requested" && e.id === argument,
      );
      if (
        !ctx.stdin.isTTY ||
        !request ||
        Number(request.expiresAt) <= Date.now() ||
        request.scopeHash !== service.guard().scopeHash ||
        events(store).some(
          (e) =>
            ["approval_granted", "approval_revoked"].includes(e.action) &&
            e.id === argument,
        )
      )
        throw new ApprovalRequired({
          id: argument!,
          operation: "review security request",
          context: request?.context ?? null,
          binding: String(request?.binding ?? ""),
          createdAt: Number(request?.createdAt ?? 0),
          expiresAt: Number(request?.expiresAt ?? 0),
          scopeHash: String(request?.scopeHash ?? ""),
        });
      ctx.stderr.write(
        `Reviewed security request: ${JSON.stringify(request)}\n`,
      );
      audit(store, "approval_authorised", { id: argument });
      emit(
        ctx,
        values.json,
        { id: argument, expiresAt: request.expiresAt },
        `Repeat the exact operation with --approve ${argument}; single use, expires at ${new Date(Number(request.expiresAt)).toISOString()}`,
      );
      return 0;
    }
    if (command === "deny") {
      if (!ctx.stdin.isTTY) throw new UsageError("Deny requires a human TTY");
      if (
        !events(store).some(
          (e) => e.action === "approval_requested" && e.id === argument,
        )
      )
        throw new UsageError("Unknown approval request");
      audit(store, "approval_revoked", { id: argument });
      return 0;
    }
    if (command === "show") {
      const finding = service.show(argument!);
      if (!finding) throw new UsageError("Unknown security finding");
      emit(ctx, values.json, finding, JSON.stringify(finding, null, 2));
      return 0;
    }
    if (command === "ingest") {
      const findings = service.ingestSarif(argument!);
      emit(ctx, values.json, findings, JSON.stringify(findings, null, 2));
      return 0;
    }
    if (command === "suppress") {
      if (!values.reason) throw new UsageError("suppress requires --reason");
      const decision = service.suppress(argument!, values.reason);
      emit(
        ctx,
        values.json,
        decision,
        `Proposed suppression ${decision.id}; accept via project memory to apply`,
      );
      return 0;
    }
    if (command === "findings") {
      const findings = service
        .findings(values.severity as Severity | undefined)
        .filter(
          (f) =>
            values.all ||
            (!values.open && !values.fixed) ||
            f.state === (values.fixed ? "fixed" : "open"),
        );
      emit(
        ctx,
        values.json,
        findings,
        findings
          .map(
            (f) =>
              `${f.id} ${f.severity} ${f.tool}/${f.rule} ${f.file ?? "dependency"}:${f.startLine ?? "-"} ${f.message}`,
          )
          .join("\n") || "No recorded security findings.",
      );
      return 0;
    }
    if (command === "scan" || command === "sbom") {
      const report = await service.scan(
        {
          paths: values.path ? [values.path] : undefined,
          tools:
            command === "sbom"
              ? ["syft"]
              : values.tools?.split(/[\s,]+/).filter(Boolean),
        },
        approval,
      );
      emit(
        ctx,
        values.json,
        report,
        report.tools
          .map(
            (tool) =>
              `${tool.tool}: ${tool.status}${tool.reason ? ` (${tool.reason})` : `; ${tool.findings.length} findings; evidence ${tool.evidenceId}`}`,
          )
          .join("\n"),
      );
      if (
        report.tools.some(
          (t) => t.reason?.endsWith("is not installed") && t.status === "error",
        )
      )
        return 2;
      if (report.tools.some((t) => t.status === "error")) return 1;
      if (
        values["fail-on"] &&
        !severities.includes(values["fail-on"] as Severity)
      )
        throw new UsageError("Invalid --fail-on severity");
      return values["fail-on"] &&
        report.findings.some(
          (f) =>
            severities.indexOf(f.severity) <=
            severities.indexOf(values["fail-on"] as Severity),
        )
        ? 1
        : 0;
    }
    const module = values.agents ?? process.env.AGENTHEAD_AGENTS_MODULE;
    const modulePath = module
      ? service.guard().boundary.resolveSource(module).absolutePath
      : undefined;
    if (module) service.guard().path(module);
    const moduleHash = modulePath
      ? createHash("sha256")
          .update(service.guard().boundary.readSource(modulePath))
          .digest("hex")
      : undefined;
    const dependencies = modulePath
      ? async () => {
          if (
            createHash("sha256")
              .update(service.guard().boundary.readSource(modulePath))
              .digest("hex") !== moduleHash
          )
            throw new Error("Agent module changed while awaiting approval");
          return loadAgents(modulePath, ctx.cwd);
        }
      : await nativeAgents(ctx.cwd);
    const result = await fixFinding(service, argument!, dependencies, {
      ...approval,
      maxRounds:
        values["max-rounds"] === undefined
          ? undefined
          : Number(values["max-rounds"]),
      networkTargets: [],
      agentConfiguration: modulePath
        ? { module: modulePath, sha256: moduleHash }
        : undefined,
    });
    emit(
      ctx,
      values.json,
      result,
      `Applied verified security patch: ${result.files.join(", ")}`,
    );
    return 0;
  } finally {
    store.close();
  }
}
