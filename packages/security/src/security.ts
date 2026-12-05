import { lstatSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { SecretFilter, type EvidenceStore } from "@agenthead/core";
import { audit, events } from "./audit.js";
import { adapters, outputFilter } from "./adapters.js";
import { digest, parseSarif, type Finding, type Severity } from "./findings.js";
import {
  installed,
  invoke,
  cleanEnv,
  scanWorkspace,
  type ProcessRunner,
} from "./runner.js";
import { ScopeGuard, scannerTools, type ScannerTool } from "./scope.js";

export interface ScanOptions {
  tools?: readonly string[];
  paths?: readonly string[];
}
export interface ToolReport {
  tool: string;
  status: "completed" | "skipped" | "error";
  reason?: string;
  evidenceId?: string;
  findings: Finding[];
}
export interface ScanReport {
  id: string;
  tools: ToolReport[];
  findings: Finding[];
}
export interface SecurityDependencies {
  runner?: ProcessRunner;
  /** Trusted embedding/test hook. CLI and MCP always use installed binary detection. */
  findBinary?: (tool: string, guard: ScopeGuard) => Promise<string | undefined>;
}
export class Security {
  constructor(
    readonly root: string,
    readonly store: EvidenceStore,
    readonly dependencies: SecurityDependencies = {},
  ) {}
  guard(): ScopeGuard {
    return new ScopeGuard(this.root);
  }
  recordFinding(
    guard: ScopeGuard,
    finding: Finding,
    scanId: string,
    capability = finding.tool,
  ): Finding {
    if (finding.file) finding = { ...finding, file: guard.path(finding.file) };
    guard.tool(capability);
    const clean = JSON.parse(
      new SecretFilter().redact(JSON.stringify(finding)),
    ) as Finding;
    const evidence = this.store.put({
      kind: "error",
      content: JSON.stringify({
        type: "agenthead-security-finding",
        finding: clean,
      }),
      source: {
        type: "command",
        command: `security finding ${clean.tool}`,
        exit_code: 0,
      },
      provenance: "observed",
      produced_by: "@agenthead/security",
      task_id: scanId,
    });
    audit(this.store, "finding_recorded", {
      scanId,
      findingId: clean.id,
      evidenceId: evidence.id,
    });
    return clean;
  }
  findings(level?: Severity): Finding[] {
    const guard = this.guard();
    const results = new Map<string, Finding>();
    for (const event of events(this.store)) {
      if (event.action !== "finding_recorded") continue;
      const content = this.store.get(String(event.evidenceId))?.content;
      if (!content) continue;
      const finding = (JSON.parse(content) as { finding: Finding }).finding;
      if (finding.file) guard.path(finding.file);
      if (!level || finding.severity === level)
        results.set(finding.id, finding);
    }
    audit(this.store, "findings_viewed", { severity: level ?? null });
    return [...results.values()];
  }
  async scan(options: ScanOptions = {}): Promise<ScanReport> {
    const guard = this.guard();
    const tools = options.tools ?? scannerTools;
    if (!tools.length) throw new Error("Choose at least one scanner");
    const paths = options.paths ?? guard.scope.allowedPaths;
    if (!paths.length) throw new Error("Choose at least one target path");
    // Validate the entire request before invoking any scanner.
    for (const tool of tools) {
      guard.tool(tool);
      if (!scannerTools.includes(tool as ScannerTool))
        throw new Error(`Unsupported scanner: ${tool}`);
    }
    const targets = paths.map((path) => guard.path(path));
    const id = `security-scan-${crypto.randomUUID()}`;
    audit(this.store, "scan_started", { scanId: id, tools, targets });
    const reports: ToolReport[] = [];
    try {
      for (const name of tools as ScannerTool[]) {
        const adapter = adapters[name];
        const binary = await (this.dependencies.findBinary ?? installed)(
          name,
          guard,
        );
        if (!binary) {
          reports.push({
            tool: name,
            status: "skipped",
            reason: `${name} is not installed`,
            findings: [],
          });
          audit(this.store, "tool_skipped", {
            scanId: id,
            tool: name,
            reason: "binary not installed",
          });
          continue;
        }
        const w = scanWorkspace(guard, targets);
        try {
          const argv = adapter.argv(w);
          const result = await invoke(
            this.store,
            guard,
            name,
            {
              binary,
              argv,
              cwd: w.cwd,
              env: {
                ...cleanEnv(w.home),
                OSV_SCANNER_LOCAL_DB_CACHE_DIRECTORY: resolve(
                  w.cwd,
                  "security-osv-db",
                ),
              },
              ...guard.scope.sandbox,
            },
            this.dependencies.runner,
          );
          if (result.timedOut || result.capped)
            throw new Error(
              result.timedOut
                ? "Scanner timed out"
                : "Scanner output cap exceeded",
            );
          if (!adapter.successCodes.includes(result.exitCode))
            throw new Error(`Scanner exited ${result.exitCode}`);
          const raw = adapter.output(
            w,
            result.stdout,
            guard.scope.sandbox.maxOutputBytes,
          );
          if (Buffer.byteLength(raw) > guard.scope.sandbox.maxOutputBytes)
            throw new Error("Scanner report output cap exceeded");
          let filter: SecretFilter;
          try {
            filter = outputFilter(name, raw);
          } catch {
            throw new Error("Invalid scanner JSON report");
          }
          const safe = filter.redact(raw);
          const parsed = adapter.parse(safe).map((finding) => {
            if (!finding.file) return finding;
            // Absolute paths must belong to this disposable scan input, never the host.
            const file = relative(w.cwd, resolve(w.cwd, finding.file))
              .split(sep)
              .join("/");
            if (!w.files.includes(file))
              throw new Error(
                `Scanner reported a file outside its approved input: ${finding.file}`,
              );
            // Normalize before fingerprinting so temporary directories never affect IDs.
            const normalized = { ...finding, file };
            const fingerprint = digest(
              JSON.stringify({
                tool: normalized.tool,
                rule: normalized.rule,
                file,
                startLine: normalized.startLine,
                endLine: normalized.endLine,
                message: normalized.message,
                cwe: normalized.cwe,
                cve: normalized.cve,
              }),
            );
            return {
              ...normalized,
              fingerprint,
              id: `sec-${fingerprint.slice(0, 24)}`,
            };
          });
          const evidence = this.store.put({
            kind: "tool_output",
            raw: Buffer.from(safe),
            source: {
              type: "command",
              command: JSON.stringify([name, ...argv]),
              exit_code: result.exitCode,
            },
            provenance: "executed",
            produced_by: "@agenthead/security",
            task_id: id,
          });
          const findings = parsed.map((finding) =>
            this.recordFinding(guard, finding, id),
          );
          reports.push({
            tool: name,
            status: "completed",
            evidenceId: evidence.id,
            findings,
          });
          audit(
            this.store,
            name === "syft" ? "sbom_recorded" : "scan_tool_finished",
            {
              scanId: id,
              tool: name,
              evidenceId: evidence.id,
              count: findings.length,
            },
          );
        } catch (error) {
          const reason = new SecretFilter().redact(String(error));
          reports.push({ tool: name, status: "error", reason, findings: [] });
          audit(this.store, "scan_tool_failed", {
            scanId: id,
            tool: name,
            reason,
          });
        } finally {
          w.dispose();
        }
      }
      return {
        id,
        tools: reports,
        findings: reports.flatMap((report) => report.findings),
      };
    } finally {
      audit(this.store, "scan_finished", {
        scanId: id,
        tools: reports.map(({ tool, status }) => ({ tool, status })),
      });
    }
  }
  ingestSarif(path: string): Finding[] {
    const guard = this.guard();
    guard.tool("sarif");
    guard.path(path);
    const absolute = guard.boundary.resolveSource(path).absolutePath;
    if (lstatSync(absolute).size > guard.scope.sandbox.maxOutputBytes)
      throw new Error("SARIF output cap exceeded");
    const raw = new SecretFilter().redact(readFileSync(absolute, "utf8"));
    const findings = parseSarif(raw);
    for (const finding of findings) if (finding.file) guard.path(finding.file);
    const evidence = this.store.put({
      kind: "tool_output",
      raw: Buffer.from(raw),
      source: {
        type: "file",
        path,
        start_line: 1,
        end_line: raw.split("\n").length,
      },
      provenance: "observed",
      produced_by: "@agenthead/security",
      task_id: "security-sarif",
    });
    audit(this.store, "sarif_ingested", {
      path,
      count: findings.length,
      evidenceId: evidence.id,
    });
    return findings.map((finding) =>
      this.recordFinding(guard, finding, "security-sarif", "sarif"),
    );
  }
}
