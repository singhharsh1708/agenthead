import { readFileSync } from "node:fs";
import { WorkspaceBoundary } from "@agenthead/core";
import { scannerTools, ScopeError, type ScannerTool } from "./scope.js";

export const toolsFile = ".agenthead/security/tools.json";
export interface ToolConfig {
  allow: ScannerTool[];
  pins: Partial<Record<ScannerTool, string>>;
  semgrep: { configs: string[] };
  "osv-scanner": { offline: boolean };
}
export function loadTools(root: string): ToolConfig {
  const defaults: ToolConfig = {
    allow: [...scannerTools],
    pins: {},
    semgrep: { configs: [] },
    "osv-scanner": { offline: true },
  };
  let value: unknown;
  try {
    value = JSON.parse(
      readFileSync(
        new WorkspaceBoundary(root).resolveStorage(toolsFile),
        "utf8",
      ),
    );
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaults;
    throw error;
  }
  const obj = (v: unknown, keys: string[]) => {
    if (
      !v ||
      typeof v !== "object" ||
      Array.isArray(v) ||
      Object.keys(v).some((k) => !keys.includes(k))
    )
      throw new ScopeError(
        "Unknown or invalid scanner configuration; arbitrary arguments are refused",
      );
    return v as Record<string, unknown>;
  };
  const config = obj(value, ["allow", "pins", "semgrep", "osv-scanner"]);
  if (config.allow !== undefined) {
    if (
      !Array.isArray(config.allow) ||
      config.allow.some((t) => !scannerTools.includes(t as ScannerTool))
    )
      throw new ScopeError("tools.allow must list shipped scanner adapters");
    defaults.allow = [...new Set(config.allow)] as ScannerTool[];
  }
  if (config.pins !== undefined) {
    const pins = obj(config.pins, [...scannerTools]);
    for (const [tool, range] of Object.entries(pins)) {
      if (
        typeof range !== "string" ||
        !range.trim() ||
        range
          .trim()
          .split(/\s+/)
          .some((part) => !/^(?:>=|<=|>|<|=)?\d+(?:\.\d+){0,2}$/.test(part))
      )
        throw new ScopeError(
          "Version pins support space-separated exact/comparison version constraints",
        );
      defaults.pins[tool as ScannerTool] = range;
    }
  }
  if (config.semgrep !== undefined) {
    const semgrep = obj(config.semgrep, ["configs"]);
    if (
      !Array.isArray(semgrep.configs) ||
      semgrep.configs.some(
        (c) =>
          typeof c !== "string" ||
          !c ||
          c.startsWith("-") ||
          c === "auto" ||
          [...c].some((char) => char.charCodeAt(0) < 32),
      )
    )
      throw new ScopeError(
        "Semgrep requires local rule files in phase 1; auto and remote configs are refused",
      );
    defaults.semgrep.configs = semgrep.configs as string[];
    for (const c of defaults.semgrep.configs) {
      if (isRegistryRuleset(c) || /^[a-z][a-z\d+.-]*:/i.test(c))
        throw new ScopeError(
          "Online scanners are unavailable in phase 1: Semgrep registry rulesets and remote configs are refused; use local rule files",
        );
      new WorkspaceBoundary(root).resolveSource(c);
    }
  }
  if (config["osv-scanner"] !== undefined) {
    const osv = obj(config["osv-scanner"], ["offline"]);
    if (typeof osv.offline !== "boolean")
      throw new ScopeError("osv-scanner.offline must be boolean");
    if (!osv.offline)
      throw new ScopeError(
        "Online scanners are unavailable in phase 1: osv-scanner.offline must be true; provision a local offline database",
      );
    defaults["osv-scanner"].offline = osv.offline;
  }
  return defaults;
}
export const isRegistryRuleset = (config: string) =>
  /^(?:p|r)\/[a-zA-Z0-9_./-]+$/.test(config);

export function matchesPin(output: string, range: string): boolean {
  const version = output.match(/\b(\d+\.\d+(?:\.\d+)?)\b/)?.[1];
  if (!version) return false;
  const parts = (v: string) =>
    v.split(".").map(Number).concat([0, 0]).slice(0, 3);
  return range
    .trim()
    .split(/\s+/)
    .every((term) => {
      const [, operator = "=", target] = /^(>=|<=|>|<|=)?(.+)$/.exec(term)!;
      const a = parts(version),
        b = parts(target!);
      const at = a.findIndex((value, i) => value !== b[i]);
      const difference = at < 0 ? 0 : a[at]! - b[at]!;
      return operator === ">="
        ? difference >= 0
        : operator === "<="
          ? difference <= 0
          : operator === ">"
            ? difference > 0
            : operator === "<"
              ? difference < 0
              : difference === 0;
    });
}
