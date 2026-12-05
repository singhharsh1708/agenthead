import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { WorkspaceBoundary } from "@agenthead/core";

export const scopeFile = ".agenthead/security-scope.json";
export const scannerTools = [
  "semgrep",
  "gitleaks",
  "osv-scanner",
  "syft",
] as const;
export type ScannerTool = (typeof scannerTools)[number];
export interface SecurityScope {
  version: 1;
  allowedPaths: string[];
  allowNetwork: boolean;
  networkTargets: string[];
  tools: string[];
  sandbox: {
    mode: "isolated-copy";
    timeoutMs: number;
    maxOutputBytes: number;
    execution: "deny" | "approval";
    testCommand: string[];
  };
}
export class ScopeError extends Error {
  override name = "SecurityScopeError";
}
export function defaultScope(): SecurityScope {
  return {
    version: 1,
    allowedPaths: ["."],
    allowNetwork: false,
    networkTargets: [],
    tools: [
      ...scannerTools,
      "sarif",
      "conductor",
      "npm",
      "git",
      "codex",
      "claude",
      "cursor",
      "cursor-agent",
    ],
    sandbox: {
      mode: "isolated-copy",
      timeoutMs: 120_000,
      maxOutputBytes: 4 * 1024 * 1024,
      execution: "approval",
      testCommand: ["npm", "test"],
    },
  };
}
function object(value: unknown, keys: string[]): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new ScopeError("Scope must contain objects");
  const record = value as Record<string, unknown>;
  if (Object.keys(record).some((key) => !keys.includes(key)))
    throw new ScopeError("Unknown security scope field");
  return record;
}
function strings(value: unknown, name: string, nonempty = false): string[] {
  if (
    !Array.isArray(value) ||
    (nonempty && !value.length) ||
    !value.every(
      (item) =>
        typeof item === "string" &&
        item.trim() === item &&
        item.length > 0 &&
        ![...item].some((character) => character.charCodeAt(0) < 32),
    )
  )
    throw new ScopeError(
      `${name} must be ${nonempty ? "nonempty " : ""}string array`,
    );
  return [...new Set(value as string[])];
}
export function within(parent: string, child: string): boolean {
  const path = relative(parent, child);
  return !isAbsolute(path) && path !== ".." && !path.startsWith(`..${sep}`);
}
export function validateScope(value: unknown, root: string): SecurityScope {
  const boundary = new WorkspaceBoundary(root);
  const v = object(value, [
    "version",
    "allowedPaths",
    "allowNetwork",
    "networkTargets",
    "tools",
    "sandbox",
  ]);
  if (v.version !== 1 || typeof v.allowNetwork !== "boolean")
    throw new ScopeError("Scope requires version 1 and a boolean allowNetwork");
  const allowedPaths = strings(v.allowedPaths, "allowedPaths", true);
  for (const path of allowedPaths) {
    if (path !== ".") boundary.resolveSource(path);
  }
  const networkTargets = strings(v.networkTargets, "networkTargets");
  for (const target of networkTargets) {
    let url: URL;
    try {
      url = new URL(target);
    } catch {
      throw new ScopeError("networkTargets must contain exact HTTPS origins");
    }
    if (
      url.protocol !== "https:" ||
      url.origin !== target ||
      url.username ||
      url.password
    )
      throw new ScopeError(
        "networkTargets must contain exact HTTPS origins (no paths or wildcards)",
      );
  }
  if (v.allowNetwork && !networkTargets.length)
    throw new ScopeError("allowNetwork requires explicit networkTargets");
  const tools = strings(v.tools, "tools");
  if (tools.some((tool) => !/^[a-zA-Z0-9_-]+$/.test(tool)))
    throw new ScopeError(
      "tools must be binary names, without paths or arguments",
    );
  const s = object(v.sandbox, [
    "mode",
    "timeoutMs",
    "maxOutputBytes",
    "execution",
    "testCommand",
  ]);
  if (
    s.mode !== "isolated-copy" ||
    !["deny", "approval"].includes(String(s.execution))
  )
    throw new ScopeError(
      "sandbox requires mode isolated-copy and execution deny or approval",
    );
  for (const [key, maximum] of [
    ["timeoutMs", 600_000],
    ["maxOutputBytes", 16 * 1024 * 1024],
  ] as const) {
    if (
      !Number.isSafeInteger(s[key]) ||
      Number(s[key]) < 1 ||
      Number(s[key]) > maximum
    )
      throw new ScopeError(`sandbox.${key} must be between 1 and ${maximum}`);
  }
  const testCommand = strings(s.testCommand, "testCommand", true);
  // Arguments can repeat; strings() deduplicates lists, so retain the original argv here.
  if (!/^[a-zA-Z0-9_-]+$/.test(testCommand[0]!))
    throw new ScopeError(
      "testCommand must start with an allow-listed binary name",
    );
  return {
    version: 1,
    allowedPaths,
    allowNetwork: v.allowNetwork,
    networkTargets,
    tools,
    sandbox: {
      mode: "isolated-copy",
      timeoutMs: Number(s.timeoutMs),
      maxOutputBytes: Number(s.maxOutputBytes),
      execution: s.execution as "deny" | "approval",
      testCommand: [...(s.testCommand as string[])],
    },
  };
}
export function loadScope(root: string): SecurityScope {
  const path = new WorkspaceBoundary(root).resolveStorage(scopeFile);
  try {
    return validateScope(JSON.parse(readFileSync(path, "utf8")), root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      return defaultScope();
    throw error;
  }
}
export function initScope(root: string): SecurityScope {
  const path = new WorkspaceBoundary(root).resolveStorage(scopeFile);
  mkdirSync(dirname(path), { recursive: true });
  try {
    writeFileSync(path, JSON.stringify(defaultScope(), null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  return loadScope(root);
}
export class ScopeGuard {
  readonly boundary: WorkspaceBoundary;
  constructor(
    readonly root: string,
    readonly scope = loadScope(root),
  ) {
    this.boundary = new WorkspaceBoundary(root, {
      excludedPaths: [/(?:^|\/)(?:\.git|node_modules)(?:\/|$)/],
    });
    validateScope(scope, root);
  }
  path(path: string): string {
    if (
      path === "." ||
      resolve(this.boundary.root, path) === this.boundary.root
    ) {
      if (this.scope.allowedPaths.includes(".")) return ".";
      throw new ScopeError("Project root is outside the allowed target paths");
    }
    const target = this.boundary.resolveSource(path);
    if (target.relativePath.split(sep).includes(".git"))
      throw new ScopeError("Git metadata is outside security scope");
    const roots = this.scope.allowedPaths.map((allowed) =>
      allowed === "."
        ? this.boundary.root
        : this.boundary.resolveSource(allowed).absolutePath,
    );
    if (!roots.some((allowed) => within(allowed, target.absolutePath)))
      throw new ScopeError(`Path outside security scope: ${path}`);
    return target.relativePath.split(sep).join("/");
  }
  tool(tool: string): void {
    if (!this.scope.tools.includes(tool))
      throw new ScopeError(`Tool outside security allow-list: ${tool}`);
  }
  network(targets: readonly string[]): void {
    if (
      !targets.length ||
      !this.scope.allowNetwork ||
      targets.some((target) => !this.scope.networkTargets.includes(target))
    )
      throw new ScopeError(
        "Network refused: enable allowNetwork and list every exact target origin in security-scope.json",
      );
  }
  execution(): void {
    if (this.scope.sandbox.execution === "deny")
      throw new ScopeError(
        "Sample, test and remediation execution denied by sandbox policy",
      );
  }
}
