import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { SecretFilter } from "@agenthead/core";
import {
  parseGitleaks,
  parseOsv,
  parseSarif,
  parseSbom,
  parseTrivy,
  parseBandit,
  record,
  type Finding,
} from "./findings.js";
import type { ToolConfig } from "./tools.js";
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
  validate?(stdout: string): void;
  successCodes: number[];
}
export const adapters: Record<ScannerTool, ScannerAdapter> = {
  trivy: {
    tool: "trivy",
    successCodes: [0],
    argv: (w) => {
      const cache = join(w.directory, "trivy-cache");
      for (const file of ["db/trivy.db", "db/metadata.json"]) {
        const source = `security-trivy-cache/${file}`;
        if (!w.files.includes(source))
          throw new Error(
            "Trivy needs a local offline DB: provision security-trivy-cache/db/trivy.db and metadata.json inside scan scope; downloads are refused",
          );
      }
      // Copy only known database files, never cache configuration or executable policies.
      for (const dir of ["db", "java-db"]) {
        mkdirSync(join(cache, dir), { recursive: true });
        for (const file of [
          dir === "db" ? "trivy.db" : "trivy-java.db",
          "metadata.json",
        ]) {
          const source = `security-trivy-cache/${dir}/${file}`;
          if (w.files.includes(source))
            copyFileSync(join(w.cwd, source), join(cache, dir, file));
        }
      }
      const ignore = join(w.directory, "trivy-ignore");
      writeFileSync(ignore, "");
      return [
        "fs",
        "--format",
        "json",
        "--scanners",
        "vuln,misconfig,secret",
        "--offline-scan",
        "--skip-db-update",
        "--skip-java-db-update",
        "--skip-check-update",
        "--skip-version-check",
        "--config",
        w.config,
        "--cache-dir",
        cache,
        "--ignorefile",
        ignore,
        "--secret-config",
        w.config,
        "--skip-dirs",
        "security-trivy-cache",
        ".",
      ];
    },
    output: (_w, stdout) => stdout,
    parse: parseTrivy,
  },
  bandit: {
    tool: "bandit",
    successCodes: [0, 1],
    argv: (w) => ["-r", ".", "-f", "json", "-c", w.config],
    output: (_w, stdout) => stdout,
    parse: parseBandit,
  },
  gosec: {
    tool: "gosec",
    successCodes: [0, 1],
    argv: (w) => [
      "-fmt",
      "sarif",
      "-out",
      join(w.directory, "gosec.sarif"),
      "-stdout",
      "-verbose",
      "json",
      "./...",
    ],
    output: (w, _stdout, maxBytes) => {
      const path = join(w.directory, "gosec.sarif");
      if (!lstatSync(path).isFile() || lstatSync(path).size > maxBytes)
        throw new Error("Scanner report output cap exceeded");
      return readFileSync(path, "utf8");
    },
    validate: (stdout) => {
      // SARIF omits Go compiler/package errors. Never use -no-fail, which hides them.
      const doc = record(JSON.parse(stdout));
      const errors = doc["Golang errors"];
      if (
        !("Golang errors" in doc) ||
        (errors !== null &&
          (typeof errors !== "object" ||
            Array.isArray(errors) ||
            Object.keys(errors).length > 0))
      )
        throw new Error("Gosec could not analyze all inputs");
    },
    parse: (text) => parseSarif(text, "gosec"),
  },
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
        ).flatMap((c) => ["--config", c === config ? c : join(w.cwd, c)]),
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
    argv: () => [
      "scan",
      "source",
      "--offline",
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
  if (tool === "trivy") {
    const doc = record(JSON.parse(output));
    if (!Array.isArray(doc.Results)) throw new Error("Invalid Trivy results");
    for (const result of doc.Results)
      for (const secret of (record(result).Secrets ?? []) as unknown[]) {
        const match = record(secret).Match;
        if (typeof match === "string" && match)
          patterns.push({
            type: "scanner-secret",
            pattern: new RegExp(
              match.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
              "g",
            ),
          });
      }
  }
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
