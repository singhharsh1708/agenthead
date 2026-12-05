import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";
import type { Readable, Writable } from "node:stream";
import { EvidenceStore } from "@agenthead/core";
import {
  Security,
  audit,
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
    !["scan", "findings", "sbom", "fix"].includes(command) ||
    (command === "fix" ? !argument : argument !== undefined)
  )
    throw new UsageError(
      "agenthead security takes scan, findings, sbom or fix <finding-id>",
    );
  if (values.severity && !severities.includes(values.severity as Severity))
    throw new UsageError(`--severity must be ${severities.join("|")}`);
  const store = openStore(ctx);
  try {
    const service = new Security(ctx.cwd, store);
    if (command === "findings") {
      const findings = service.findings(
        values.severity as Severity | undefined,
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
      return report.tools.some((tool) => tool.status === "error") ? 1 : 0;
    }
    const approval: ApprovalOptions = {
      approve: values.approve,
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
    // Native model agents need explicitly scoped network destinations. Trusted custom modules
    // can run local/offline agents; they are still covered by the execution approval.
    const scope = service.guard().scope;
    if (!module) service.guard().network(scope.networkTargets);
    const result = await fixFinding(service, argument!, dependencies, {
      ...approval,
      networkTargets: module ? [] : scope.networkTargets,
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
