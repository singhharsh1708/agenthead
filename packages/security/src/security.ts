import { lstatSync, readFileSync } from "node:fs";
import { relative, resolve, sep } from "node:path";
import { SecretFilter, type EvidenceStore } from "@agenthead/core";
import {
  audit,
  events,
  requireApproval,
  type ApprovalOptions,
} from "./audit.js";
import { adapters, outputFilter, outputPatterns } from "./adapters.js";
import {
  finding as identify,
  parseSarif,
  type Finding,
  type Severity,
} from "./findings.js";
import {
  installed,
  invoke,
  cleanEnv,
  scanWorkspace,
  type ProcessRunner,
} from "./runner.js";
import { ScopeGuard, scannerTools, type ScannerTool } from "./scope.js";
import { isRegistryRuleset, loadTools, matchesPin } from "./tools.js";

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
  /** Trusted embedding/test hook. CLI and MCP use installed binary detection. */
  findBinary?: (tool: string, guard: ScopeGuard) => Promise<string | undefined>;
}
export class Security {
  constructor(
    readonly root: string,
    readonly store: EvidenceStore,
    readonly dependencies: SecurityDependencies = {},
  ) {}
  guard(): ScopeGuard {
    const guard = new ScopeGuard(this.root);
    const previous = events(this.store).findLast(
      (e) => e.action === "scope_change" && e.root === guard.boundary.root,
    );
    if (previous?.scopeHash !== guard.scopeHash)
      audit(this.store, "scope_change", {
        root: guard.boundary.root,
        scopeHash: guard.scopeHash,
      });
    return guard;
  }
  recordFinding(
    guard: ScopeGuard,
    finding: Finding,
    scanId: string,
    capability = finding.tool,
  ): Finding {
    if (finding.file)
      finding = identify({ ...finding, file: guard.path(finding.file) });
    guard.tool(capability);
    const clean = JSON.parse(
      new SecretFilter().redact(JSON.stringify(finding)),
    ) as Finding;
    delete clean.state;
    const evidence = this.store.put({
      kind: "error",
      content: JSON.stringify({
        type: "agenthead-security-finding",
        finding: clean,
      }),
      source: clean.file
        ? {
            type: "file",
            path: clean.file,
            start_line: clean.startLine ?? 1,
            end_line: clean.endLine ?? 1,
          }
        : {
            type: "command",
            command: `security finding ${clean.tool}`,
            exit_code: 0,
          },
      provenance: "observed",
      produced_by: "@agenthead/security",
      task_id: scanId,
    });
    this.store.securityFindingAppend(
      scanId,
      clean.fingerprint,
      clean,
      evidence.id,
    );
    audit(this.store, "finding_recorded", {
      root: guard.boundary.root,
      scanId,
      findingId: clean.id,
      evidenceId: evidence.id,
    });
    return clean;
  }
  findings(level?: Severity): Finding[] {
    const guard = this.guard();
    const history = events(this.store);
    const decisions = this.store.memory.listDecisions({ status: "accepted" });
    const stale = new Set(
      this.store.memory.staleLinks().map((link) => link.evidence),
    );
    const results = new Map<string, Finding>();
    for (const [index, event] of history.entries()) {
      if (
        event.action !== "finding_recorded" ||
        event.root !== guard.boundary.root
      )
        continue;
      const content = this.store.get(String(event.evidenceId))?.content;
      if (!content) continue;
      const finding = (JSON.parse(content) as { finding: Finding }).finding;
      try {
        if (finding.file) guard.path(finding.file);
      } catch {
        continue;
      }
      const latest = history.findLast(
        (e) =>
          e.action === "scan_tool_finished" &&
          e.root === guard.boundary.root &&
          e.tool === finding.tool &&
          Array.isArray(e.targets) &&
          e.targets.some(
            (p) =>
              p === "." ||
              p === finding.file ||
              (finding.file && finding.file.startsWith(String(p) + "/")),
          ),
      );
      const applied = history.findLastIndex(
        (e) => e.action === "remediation_applied" && e.findingId === finding.id,
      );
      const changed =
        applied > index && !!latest && history.indexOf(latest) > applied;
      const suppressed = decisions.some(
        (d) =>
          d.title === `Suppress ${finding.fingerprint}` &&
          d.links.includes(String(event.evidenceId)) &&
          !stale.has(String(event.evidenceId)),
      );
      const absent =
        latest &&
        Array.isArray(latest.fingerprints) &&
        !latest.fingerprints.includes(finding.fingerprint);
      results.set(finding.id, {
        ...finding,
        state: suppressed ? "suppressed" : changed && absent ? "fixed" : "open",
      });
    }
    audit(this.store, "findings_viewed", { severity: level ?? null });
    return [...results.values()].filter((f) => !level || f.severity === level);
  }
  show(id: string) {
    const finding = this.findings().find(
      (f) => f.id === id || f.fingerprint === id,
    );
    if (!finding) return null;
    const original = finding.evidenceId
      ? this.store.getOriginal(finding.evidenceId)
      : undefined;
    return { finding, recoveryHandle: original?.handle ?? null };
  }
  suppress(id: string, reason: string) {
    const finding = this.findings().find(
      (f) => f.id === id || f.fingerprint === id,
    );
    if (!finding || !reason.trim())
      throw new Error("Suppression needs a known finding and a reason");
    const link = events(this.store).findLast(
      (e) => e.action === "finding_recorded" && e.findingId === finding.id,
    );
    const decision = this.store.memory.addDecision({
      title: `Suppress ${finding.fingerprint}`,
      body: reason,
      status: "proposed",
      links: [String(link!.evidenceId)],
    });
    audit(this.store, "suppress", {
      findingId: finding.id,
      decisionId: decision.id,
    });
    return decision;
  }
  /** Approval hooks are supplied by the human-facing CLI only. MCP supplies none. */
  async scan(
    options: ScanOptions = {},
    approval: ApprovalOptions = {},
    offlineOnly = false,
  ): Promise<ScanReport> {
    if (Object.keys(options).some((key) => !["tools", "paths"].includes(key)))
      throw new Error("Extra scanner arguments are refused");
    const guard = this.guard();
    const config = loadTools(this.root);
    const tools =
      options.tools ??
      config.allow.filter((t) => guard.scope.tools.includes(t));
    if (!tools.length)
      return {
        id: `security-scan-${crypto.randomUUID()}`,
        tools: [],
        findings: [],
      };
    const paths = options.paths ?? guard.scope.allowedPaths;
    if (!paths.length)
      throw new Error("Choose at least one target path (scope may be expired)");
    for (const tool of tools) {
      guard.tool(tool);
      if (
        !scannerTools.includes(tool as ScannerTool) ||
        !config.allow.includes(tool as ScannerTool)
      )
        throw new Error(`Scanner outside tool allow-list: ${tool}`);
    }
    const targets = guard.targets(paths);
    if (!targets.length)
      throw new Error("No paths remain inside security scope");
    const id = `security-scan-${crypto.randomUUID()}`;
    const scopeHash = guard.scopeHash;
    const root = guard.boundary.root;
    audit(this.store, "scan_started", {
      root,
      scanId: id,
      tools,
      targets,
      scopeHash,
    });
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
            status: options.tools ? "error" : "skipped",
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
        let evidenceId: string | undefined;
        try {
          const pin = config.pins[name];
          if (pin) {
            const version = await invoke(
              this.store,
              guard,
              name,
              {
                binary,
                argv: ["--version"],
                cwd: w.cwd,
                env: cleanEnv(w.home),
                timeoutMs: 5000,
                maxOutputBytes: 4096,
              },
              this.dependencies.runner,
            );
            this.store.put({
              kind: "tool_output",
              raw: Buffer.from(version.stdout),
              source: {
                type: "command",
                command: JSON.stringify([name, "--version"]),
                exit_code: version.exitCode,
              },
              provenance: "executed",
              produced_by: "@agenthead/security",
              task_id: id,
            });
            if (
              version.exitCode !== 0 ||
              version.capped ||
              version.timedOut ||
              !matchesPin(version.stdout, pin)
            )
              throw new Error(
                "Installed scanner does not satisfy its version pin",
              );
          }
          for (const c of config.semgrep.configs)
            if (
              name === "semgrep" &&
              !isRegistryRuleset(c) &&
              !w.files.includes(c)
            )
              throw new Error("Semgrep rules must be inside scan scope");
          const argv = adapter.argv(w, config);
          const network =
            (name === "osv-scanner" && !config["osv-scanner"].offline) ||
            (name === "semgrep" &&
              config.semgrep.configs.some(isRegistryRuleset));
          if (network) {
            if (offlineOnly)
              throw new Error("MCP scanner network modes are refused");
            await requireApproval(
              this.store,
              guard,
              "scanner network lookup",
              {
                tool: name,
                argv: [binary, ...argv],
                targets,
                sandbox: "host static scanner, scoped copy",
              },
              approval,
            );
          }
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
          // Learn exact gitleaks values solely for redaction. No findings parser runs before archival.
          let raw: string;
          try {
            raw = adapter.output(
              w,
              result.stdout,
              guard.scope.sandbox.maxOutputBytes,
            );
          } catch {
            raw =
              name === "gitleaks"
                ? "[gitleaks report unavailable; diagnostics withheld]"
                : result.stdout;
          }
          let filter: SecretFilter;
          try {
            const patterns = outputPatterns(name, raw);
            this.store.addSecretPatterns(patterns);
            filter = outputFilter(name, raw);
          } catch {
            raw = "[]";
            filter = new SecretFilter();
            if (name === "gitleaks") {
              result.stdout = "[withheld malformed secret report]";
              result.stderr = "[withheld]";
              result.exitCode = -1;
            }
          }
          const safe = filter.redact(raw);
          const evidence = this.store.put({
            ...(name === "syft"
              ? { kind: "doc" as const, content: safe }
              : { kind: "tool_output" as const, raw: Buffer.from(safe) }),
            source: {
              type: "command",
              command: JSON.stringify([name, ...argv]),
              exit_code: result.exitCode,
            },
            provenance: "executed",
            produced_by: "@agenthead/security",
            task_id: id,
          });
          evidenceId = evidence.id;
          this.store.put({
            kind: "tool_output",
            raw: Buffer.from(
              filter.redact(
                JSON.stringify({
                  stdout: result.stdout,
                  stderr: result.stderr,
                }),
              ),
            ),
            source: {
              type: "command",
              command: JSON.stringify([name, ...argv, "diagnostics"]),
              exit_code: result.exitCode,
            },
            provenance: "executed",
            produced_by: "@agenthead/security",
            task_id: id,
          });
          if (
            result.timedOut ||
            result.capped ||
            Buffer.byteLength(raw) > guard.scope.sandbox.maxOutputBytes
          )
            throw new Error("Scanner timed out or output cap exceeded");
          if (!adapter.successCodes.includes(result.exitCode))
            throw new Error(`Scanner exited ${result.exitCode}`);
          let dropped = 0;
          const parsed = adapter.parse(safe).flatMap((f) => {
            if (!f.file) return [{ ...f, evidenceId }];
            const file = relative(w.cwd, resolve(w.cwd, f.file))
              .split(sep)
              .join("/");
            try {
              if (
                f.file.split(/[\\/]/).includes("..") ||
                !w.files.includes(file)
              )
                throw new Error();
              guard.path(file);
            } catch {
              dropped++;
              return [];
            }
            return [{ ...identify({ ...f, file }), evidenceId }];
          });
          // Fully redacted scanner reports still identify source spans. Keep those
          // lines out of subsequent conductor diffs and diagnostics in this process.
          if (name === "gitleaks") {
            const lines = parsed.flatMap((f) => {
              if (!f.file || !f.startLine) return [];
              return guard.boundary
                .readSource(f.file)
                .toString("utf8")
                .split(/\r?\n/)
                .slice(f.startLine - 1, f.endLine ?? f.startLine)
                .filter(Boolean);
            });
            this.store.addSecretPatterns(
              lines.map((line) => ({
                type: "scanner-source-line",
                pattern: new RegExp(
                  line.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                  "g",
                ),
              })),
            );
          }
          const findings = parsed.map((f) => this.recordFinding(guard, f, id));
          reports.push({
            tool: name,
            status: "completed",
            evidenceId,
            findings,
          });
          audit(
            this.store,
            name === "syft" ? "sbom_recorded" : "scan_tool_finished",
            {
              root,
              scanId: id,
              tool: name,
              evidenceId,
              targets,
              fingerprints: findings.map((f) => f.fingerprint),
              dropped,
              scopeHash,
            },
          );
        } catch (error) {
          if (error instanceof Error && error.name === "ApprovalRequired")
            throw error;
          const reason =
            name === "gitleaks"
              ? "Gitleaks report unavailable, invalid, failed or over limit"
              : new SecretFilter().redact(String(error));
          reports.push({
            tool: name,
            status: "error",
            reason,
            evidenceId,
            findings: [],
          });
          audit(this.store, "scan_tool_failed", {
            scanId: id,
            tool: name,
            reason,
            evidenceId,
            scopeHash,
          });
        } finally {
          w.dispose();
        }
      }
      return {
        id,
        tools: reports,
        findings: reports.flatMap((r) => r.findings),
      };
    } finally {
      audit(this.store, "scan_finished", {
        root,
        scanId: id,
        tools: reports.map(({ tool, status }) => ({ tool, status })),
        scopeHash,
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
    let dropped = 0;
    const findings = parseSarif(raw).flatMap((f) => {
      try {
        if (f.file) guard.path(f.file);
        return [{ ...f, evidenceId: evidence.id }];
      } catch {
        dropped++;
        return [];
      }
    });
    audit(this.store, "sarif_ingested", {
      path,
      count: findings.length,
      dropped,
      evidenceId: evidence.id,
    });
    return findings.map((f) =>
      this.recordFinding(guard, f, "security-sarif", "sarif"),
    );
  }
}
