import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { SecretFilter } from "@agenthead/core";

export const severities = [
  "critical",
  "high",
  "medium",
  "low",
  "info",
  "unknown",
] as const;
export type Severity = (typeof severities)[number];
export interface Finding {
  id: string;
  tool: string;
  rule: string;
  severity: Severity;
  file: string | null;
  startLine: number | null;
  endLine: number | null;
  message: string;
  cwe: string[];
  cve: string[];
  fingerprint: string;
  identity?: string;
  evidenceId?: string;
  state?: "open" | "fixed" | "suppressed";
}
export const digest = (value: string | Uint8Array): string =>
  createHash("sha256").update(value).digest("hex");
export function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
function array(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}
function line(value: unknown): number | null {
  return Number.isSafeInteger(value) && Number(value) > 0
    ? Number(value)
    : null;
}
export function severity(value: unknown): Severity {
  const s = String(value ?? "").toLowerCase();
  if (s === "error") return "high";
  if (s === "warning" || s === "moderate") return "medium";
  if (s === "note" || s === "none" || s === "informational") return "info";
  return severities.includes(s as Severity) ? (s as Severity) : "unknown";
}
function ids(value: unknown, pattern: RegExp): string[] {
  return [
    ...new Set(
      ((JSON.stringify(value) ?? "").match(pattern) ?? []).map((s) =>
        s.toUpperCase(),
      ),
    ),
  ];
}
export function finding(input: Omit<Finding, "id" | "fingerprint">): Finding {
  const filter = new SecretFilter();
  const clean = {
    ...input,
    message: filter.redact(input.message),
    rule: filter.redact(input.rule),
    tool: filter.redact(input.tool),
    file: input.file === null ? null : filter.redact(input.file),
  };
  const fingerprint = digest(
    JSON.stringify({
      tool: clean.tool,
      rule: clean.rule,
      file: clean.file,
      identity: clean.identity ?? clean.message,
      cve: clean.cve,
    }),
  );
  return { ...clean, fingerprint, id: `sec-${fingerprint.slice(0, 24)}` };
}
function needArray(value: unknown, name: string): unknown[] {
  if (!Array.isArray(value))
    throw new Error(`Invalid ${name} output: expected an array`);
  return value;
}
/** SARIF 2.1.0, including artifact indexes and relative URI bases. No URI is fetched. */
export function parseSarif(text: string, toolOverride?: string): Finding[] {
  const doc = record(JSON.parse(text));
  if (doc.version !== "2.1.0") throw new Error("Expected SARIF 2.1.0");
  return needArray(doc.runs, "SARIF runs").flatMap((value) => {
    const run = record(value);
    const driver = record(record(run.tool).driver);
    const rules = array(driver.rules).map(record);
    const artifacts = array(run.artifacts).map(record);
    return needArray(run.results ?? [], "SARIF results").map((value) => {
      const result = record(value);
      const rule =
        rules.find((item) => item.id === result.ruleId) ??
        rules[Number(result.ruleIndex)] ??
        {};
      const physical = record(
        record(array(result.locations)[0]).physicalLocation,
      );
      let location = record(physical.artifactLocation);
      if (!location.uri && Number.isSafeInteger(location.index))
        location = record(artifacts[Number(location.index)]?.location);
      let file = str(location.uri) || null;
      if (file && location.uriBaseId) {
        const base = record(
          record(run.originalUriBaseIds)[String(location.uriBaseId)],
        );
        if (!base.uri) throw new Error("Unresolved SARIF uriBaseId");
        file = new URL(file, String(base.uri)).href;
      }
      if (file) {
        if (/^[a-z][a-z\d+.-]*:/i.test(file) && !file.startsWith("file:"))
          throw new Error("SARIF location must be a local file");
        file = file.startsWith("file:")
          ? fileURLToPath(file)
          : decodeURIComponent(file);
      }
      const region = record(physical.region);
      const startLine = line(region.startLine);
      const score = Number(record(rule.properties)["security-severity"]);
      const gosecSeverity =
        (toolOverride ?? driver.name) === "gosec"
          ? array(record(rule.properties).tags).find((tag) =>
              ["LOW", "MEDIUM", "HIGH", "CRITICAL"].includes(
                String(tag).toUpperCase(),
              ),
            )
          : undefined;
      const level = gosecSeverity
        ? severity(gosecSeverity)
        : Number.isFinite(score) && score > 0
          ? score >= 9
            ? "critical"
            : score >= 7
              ? "high"
              : score >= 4
                ? "medium"
                : "low"
          : severity(
              result.level ??
                record(rule.defaultConfiguration).level ??
                "warning",
            );
      const partial = record(result.partialFingerprints);
      const snippet = str(record(region.snippet).text)
        .replace(/\s+/g, " ")
        .trim();
      return finding({
        identity: digest(
          JSON.stringify(
            Object.keys(partial).length
              ? Object.entries(partial).sort(([a], [b]) => a.localeCompare(b))
              : snippet || record(result.message).text || "",
          ),
        ),
        tool: toolOverride ?? str(driver.name, "sarif"),
        rule: str(result.ruleId, str(rule.id, "unknown")),
        severity: level,
        file,
        startLine,
        endLine: line(region.endLine) ?? startLine,
        message: str(
          record(result.message).text,
          str(record(result.message).markdown, "Security finding"),
        ),
        cwe: ids(
          [
            rule.properties,
            result.properties,
            rule.helpUri,
            ...array(rule.relationships).flatMap<unknown>((relationship) => {
              const target = record(record(relationship).target);
              return record(target.toolComponent).name === "CWE" &&
                /^\d+$/.test(str(target.id))
                ? [`CWE-${target.id}`]
                : [target];
            }),
          ],
          /CWE-\d+/gi,
        ),
        cve: ids([rule, result], /CVE-\d{4}-\d{4,}/gi),
      });
    });
  });
}
export function parseGitleaks(text: string): Finding[] {
  return needArray(JSON.parse(text), "gitleaks").map((value) => {
    const row = record(value);
    return finding({
      tool: "gitleaks",
      rule: str(row.RuleID, "secret"),
      severity: "high",
      file: str(row.File) || null,
      startLine: line(row.StartLine),
      endLine: line(row.EndLine) ?? line(row.StartLine),
      message: str(row.Description, "Potential secret detected"),
      cwe: ["CWE-798"],
      cve: [],
    });
  });
}
/** OSV-Scanner v2 JSON source/package/vulnerability records. */
export function parseOsv(text: string): Finding[] {
  const doc = record(JSON.parse(text));
  return needArray(doc.results, "OSV results").flatMap((value) => {
    const result = record(value);
    return needArray(result.packages, "OSV packages").flatMap((value) => {
      const pkg = record(value);
      return needArray(pkg.vulnerabilities, "OSV vulnerabilities").map(
        (value) => {
          const vuln = record(value);
          return finding({
            identity: digest(
              JSON.stringify([
                record(pkg.package).name,
                record(pkg.package).version,
                vuln.id,
              ]),
            ),
            tool: "osv-scanner",
            rule: str(vuln.id, "unknown"),
            severity: severity(
              record(vuln.database_specific).severity ??
                record(vuln.ecosystem_specific).severity,
            ),
            file: str(record(result.source).path) || null,
            startLine: null,
            endLine: null,
            message: str(
              vuln.summary,
              str(
                vuln.details,
                `Vulnerable dependency ${str(record(pkg.package).name)}`,
              ),
            ),
            cwe: ids(vuln, /CWE-\d+/gi),
            cve: ids([vuln.id, vuln.aliases], /CVE-\d{4}-\d{4,}/gi),
          });
        },
      );
    });
  });
}
export function parseSbom(text: string): unknown {
  const doc = record(JSON.parse(text));
  if (
    doc.bomFormat !== "CycloneDX" &&
    !str(doc.spdxVersion).startsWith("SPDX-")
  )
    throw new Error("Expected CycloneDX or SPDX JSON SBOM");
  return doc;
}

/** Trivy filesystem JSON: vulnerabilities, failed configuration checks and secrets. */
export function parseTrivy(text: string): Finding[] {
  const doc = record(JSON.parse(text));
  return needArray(doc.Results, "Trivy results").flatMap((value) => {
    const result = record(value);
    return ["Vulnerabilities", "Misconfigurations", "Secrets"].flatMap((kind) =>
      needArray(result[kind] ?? [], `Trivy ${kind}`).flatMap((value) => {
        const row = record(value);
        if (kind === "Misconfigurations" && row.Status !== "FAIL") return [];
        const vuln = kind === "Vulnerabilities";
        const rule = str(
          row.VulnerabilityID ?? row.ID ?? row.RuleID,
          "unknown",
        );
        const start = line(
          row.StartLine ?? record(row.CauseMetadata).StartLine,
        );
        const snippet = array(
          record(row.Code ?? record(row.CauseMetadata).Code).Lines,
        )
          .map((value) => str(record(value).Content))
          .join(" ")
          .replace(/\s+/g, " ")
          .trim();
        return [
          finding({
            tool: "trivy",
            rule,
            severity: severity(row.Severity),
            file: str(result.Target) || null,
            startLine: start,
            endLine:
              line(row.EndLine ?? record(row.CauseMetadata).EndLine) ?? start,
            message: str(row.Title, str(row.Message, rule)),
            identity: digest(
              JSON.stringify(
                vuln
                  ? [row.PkgName, row.InstalledVersion, rule]
                  : [rule, snippet || row.Title || row.Message],
              ),
            ),
            cwe:
              kind === "Secrets" ? ["CWE-798"] : ids(row.CweIDs, /CWE-\d+/gi),
            cve: vuln ? ids(rule, /CVE-\d{4}-\d{4,}/gi) : [],
          }),
        ];
      }),
    );
  });
}

/** Bandit JSON; analysis errors must never turn into a clean scan. */
export function parseBandit(text: string): Finding[] {
  const doc = record(JSON.parse(text));
  if (needArray(doc.errors ?? [], "Bandit errors").length)
    throw new Error("Bandit could not analyze all inputs");
  return needArray(doc.results, "Bandit results").map((value) => {
    const row = record(value);
    const cwe = record(row.issue_cwe).id;
    return finding({
      tool: "bandit",
      rule: str(row.test_id, "unknown"),
      severity: severity(row.issue_severity),
      file: str(row.filename) || null,
      startLine: line(row.line_number),
      endLine: line(array(row.line_range).at(-1)) ?? line(row.line_number),
      message: str(row.issue_text, "Python security finding"),
      // Bandit's code includes line prefixes, which must not influence identity.
      identity: digest(
        str(row.code)
          .replace(/^\s*\d+\s/gm, "")
          .replace(/\s+/g, " ")
          .trim() || str(row.issue_text),
      ),
      cwe: Number.isSafeInteger(cwe) && Number(cwe) > 0 ? [`CWE-${cwe}`] : [],
      cve: [],
    });
  });
}
