import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SecretFilter } from "@agenthead/core";
import {
  parseGitleaks,
  parseOsv,
  parseSarif,
  parseSbom,
  record,
  type Finding,
} from "./findings.js";
import { isRegistryRuleset, type ToolConfig } from "./tools.js";
import type { ScannerTool } from "./scope.js";
import type { scanWorkspace } from "./runner.js";

// First-party, deliberately small offline OSS-engine rules. No registry lookup.
const rules = `rules:
  - id: agenthead.python.sql-concatenation
    languages: [python]
    severity: ERROR
    message: Use SQL parameters instead of concatenating input into queries.
    metadata:
      cwe: CWE-89
    patterns:
      - pattern-either:
          - pattern: $DB.execute($SQL + $INPUT, ...)
          - pattern: $DB.execute(f"...{$INPUT}...", ...)
  - id: agenthead.ts.sql-concatenation
    languages: [typescript, javascript]
    severity: ERROR
    message: Use SQL parameters instead of concatenating input into queries.
    metadata:
      cwe: CWE-89
    pattern: $DB.query($SQL + $INPUT, ...)
`;
export interface ScannerAdapter {
  tool: ScannerTool;
  argv(
    workspace: ReturnType<typeof scanWorkspace>,
    config?: ToolConfig,
  ): string[];
  output(
    workspace: ReturnType<typeof scanWorkspace>,
    stdout: string,
    maxBytes: number,
  ): string;
  parse(text: string): Finding[];
  successCodes: number[];
}
export const adapters: Record<ScannerTool, ScannerAdapter> = {
  semgrep: {
    tool: "semgrep",
    successCodes: [0, 1],
    argv: (w, settings) => {
      const config = join(w.directory, "rules.yaml");
      writeFileSync(config, rules);
      return [
        "scan",
        "--oss-only",
        "--sarif",
        "--metrics=off",
        "--disable-version-check",
        ...(settings?.semgrep.configs.length
          ? settings.semgrep.configs
          : [config]
        ).flatMap((c) => [
          "--config",
          isRegistryRuleset(c) ? c : c === config ? c : join(w.cwd, c),
        ]),
        "--no-git-ignore",
        ".",
      ];
    },
    output: (_w, stdout) => stdout,
    parse: (text) => parseSarif(text, "semgrep"),
  },
  gitleaks: {
    tool: "gitleaks",
    successCodes: [0, 1],
    argv: (w) => [
      "dir",
      "--no-banner",
      "--redact=100",
      "--report-format",
      "json",
      "--report-path",
      join(w.directory, "gitleaks.json"),
      ".",
    ],
    output: (w, _stdout, maxBytes) => {
      const path = join(w.directory, "gitleaks.json");
      if (!lstatSync(path).isFile() || lstatSync(path).size > maxBytes)
        throw new Error("Scanner report output cap exceeded");
      return readFileSync(path, "utf8");
    },
    parse: parseGitleaks,
  },
  "osv-scanner": {
    tool: "osv-scanner",
    successCodes: [0, 1],
    argv: (_w, settings) => [
      "scan",
      "source",
      ...(settings?.["osv-scanner"].offline === false ? [] : ["--offline"]),
      "--format=json",
      "--recursive",
      ".",
    ],
    output: (_w, stdout) => stdout,
    parse: parseOsv,
  },
  syft: {
    tool: "syft",
    successCodes: [0],
    argv: (w) => [
      "scan",
      "dir:.",
      "--config",
      w.config,
      "-o",
      "cyclonedx-json",
      "--quiet",
    ],
    output: (_w, stdout) => stdout,
    parse: (text) => {
      parseSbom(text);
      return [];
    },
  },
};
/** Gitleaks may identify formats unknown to the core built-ins. Teach the existing
 * filter the exact detected values before storing diagnostics or raw evidence. */
export function outputPatterns(tool: string, output: string) {
  const patterns: { type: string; pattern: RegExp }[] = [];
  if (tool === "gitleaks") {
    const rows: unknown = JSON.parse(output);
    if (Array.isArray(rows))
      for (const value of rows)
        for (const key of ["Secret", "Match"]) {
          const secret = record(value)[key];
          if (
            typeof secret === "string" &&
            secret &&
            !/^REDACTED|^\[REDACTED/.test(secret)
          )
            patterns.push({
              type: "scanner-secret",
              pattern: new RegExp(
                secret.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
                "g",
              ),
            });
        }
  }
  return patterns;
}

export function outputFilter(tool: string, output: string): SecretFilter {
  return new SecretFilter({ patterns: outputPatterns(tool, output) });
}
