import { createHash } from "node:crypto";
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
import { confirmSecurityRequest } from "./security-confirmation.js";

export async function security(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    tools: { type: "string" },
    severity: { type: "string" },
    approve: { type: "string" },
    agents: { type: "string" },
    path: { type: "string" },
    reason: { type: "string" },
    bundle: { type: "string" },
    identity: { type: "string" },
    issuer: { type: "string" },
    attestation: { type: "string" },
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
      "verify-artifact",
    ].includes(command) ||
    ([
      "fix",
      "show",
      "ingest",
      "suppress",
      "deny",
      "approve",
      "verify-artifact",
    ].includes(command)
      ? !argument
      : argument !== undefined)
  )
    throw new UsageError(
      "agenthead security takes scan, findings, sbom or fix <finding-id>",
    );
  if (values.severity && !severities.includes(values.severity as Severity))
    throw new UsageError(`--severity must be ${severities.join("|")}`);
  if (
    command === "verify-artifact" &&
    (!values.bundle || !values.identity || !values.issuer)
  )
    throw new UsageError(
      "verify-artifact <file> requires --bundle <file> --identity <id> --issuer <iss> [--attestation <file>]",
    );
  const store = openStore(ctx);
  try {
    const service = new Security(ctx.cwd, store);
    if (command === "verify-artifact") {
      const report = await service.verifyArtifact(argument!, {
        bundle: values.bundle!,
        identity: values.identity!,
        issuer: values.issuer!,
        attestation: values.attestation,
      });
      emit(ctx, values.json, report, JSON.stringify(report, null, 2));
      return report.signature.status === "unavailable"
        ? 2
        : report.signature.status !== "passed" ||
            (report.provenance && report.provenance.status !== "passed")
          ? 1
          : 0;
    }
    const approval: ApprovalOptions = {
      approve: values.approve,
      onRequest: (request) =>
        ctx.stderr.write(
          `Security approval request: ${JSON.stringify(request)}\n`,
        ),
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
      const refused = new ApprovalRequired({
        id: argument!,
        operation: "review security request",
        context: request?.context ?? null,
        binding: String(request?.binding ?? ""),
        createdAt: Number(request?.createdAt ?? 0),
        expiresAt: Number(request?.expiresAt ?? 0),
        scopeHash: String(request?.scopeHash ?? ""),
      });
      const valid = () =>
        !!request &&
        typeof request.expiresAt === "number" &&
        Number.isFinite(request.expiresAt) &&
        request.expiresAt > Date.now() &&
        request.scopeHash === service.guard().scopeHash &&
        !events(store).some(
          (e) =>
            ["approval_granted", "approval_revoked"].includes(e.action) &&
            e.id === argument,
        );
      if (
        !ctx.stdin.isTTY ||
        !ctx.stdout.isTTY ||
        !request ||
        !valid() ||
        !(await confirmSecurityRequest("approve", request)) ||
        !valid()
      )
        throw refused;
      audit(store, "approval_authorised", {
        id: argument,
        binding: request.binding,
        command: "agenthead security approve",
      });
      emit(
        ctx,
        values.json,
        { id: argument, expiresAt: request.expiresAt },
        `Repeat the exact operation with --approve ${argument}; single use, expires at ${new Date(Number(request.expiresAt)).toISOString()}`,
      );
      return 0;
    }
    if (command === "deny") {
      if (!ctx.stdin.isTTY || !ctx.stdout.isTTY)
        throw new UsageError("Deny requires interactive stdin and stdout TTYs");
      const request = events(store).find(
        (e) => e.action === "approval_requested" && e.id === argument,
      );
      if (!request) throw new UsageError("Unknown approval request");
      if (!(await confirmSecurityRequest("deny", request)))
        throw new UsageError("Deny requires confirmation on /dev/tty");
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
      const report = await service.scan({
        paths: values.path ? [values.path] : undefined,
        tools:
          command === "sbom"
            ? ["syft"]
            : values.tools?.split(/[\s,]+/).filter(Boolean),
      });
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
