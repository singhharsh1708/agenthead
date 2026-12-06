import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import { WorkspaceBoundary } from "@agenthead/core";

export const scopeFile = ".agenthead/security/scope.json";
const legacyScopeFile = ".agenthead/security-scope.json";
export const scannerTools = [
  "semgrep",
  "gitleaks",
  "osv-scanner",
  "syft",
  "trivy",
  "bandit",
  "gosec",
] as const;
export type ScannerTool = (typeof scannerTools)[number];
export interface SecurityScope {
  version: 1;
  allowedPaths: string[];
  exclude: string[];
  samples: string[];
  expires?: string;
  authorised_by?: string;
  authorisation_note?: string;
  allowNetwork: boolean;
  networkTargets: string[];
  tools: string[];
  slsa: { allowedBuilders: string[] };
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
    exclude: [],
    samples: [],
    allowNetwork: false,
    networkTargets: [],
    tools: [
      ...scannerTools,
      "sarif",
      "cosign",
      "conductor",
      "npm",
      "git",
      "codex",
      "claude",
      "cursor",
      "cursor-agent",
    ],
    slsa: { allowedBuilders: [] },
    sandbox: {
      mode: "isolated-copy",
      timeoutMs: 600_000,
      maxOutputBytes: 64 * 1024 * 1024,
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
    "paths",
    "exclude",
    "samples",
    "expires",
    "authorised_by",
    "authorisation_note",
    "network_targets",
    "allowNetwork",
    "networkTargets",
    "tools",
    "sandbox",
    "slsa",
  ]);
  if (
    (v.paths !== undefined && v.allowedPaths !== undefined) ||
    (v.network_targets !== undefined && v.networkTargets !== undefined)
  )
    throw new ScopeError("Conflicting scope aliases");
  if (
    v.version !== 1 ||
    (v.allowNetwork !== undefined && typeof v.allowNetwork !== "boolean")
  )
    throw new ScopeError("Scope requires version 1 and a boolean allowNetwork");
  const allowedPaths = strings(v.paths ?? v.allowedPaths ?? ["."], "paths");
  for (const path of allowedPaths) {
    try {
      if (path.split(/[\\/]/).includes(".."))
        throw new ScopeError("Parent traversal is refused");
      if (path !== ".") boundary.resolveSource(path);
    } catch (error) {
      throw new ScopeError(
        `Invalid security scope path ${JSON.stringify(path)}: paths must stay inside the project boundary and avoid protected files (${String(error)})`,
      );
    }
  }
  const exclude = strings(v.exclude ?? [], "exclude");
  const samples = strings(v.samples ?? [], "samples");
  if (samples.length)
    throw new ScopeError("Samples are unavailable in phase 1");
  if (
    v.expires !== undefined &&
    (typeof v.expires !== "string" ||
      !/^\d{4}-\d{2}-\d{2}(?:T.*Z)?$/.test(v.expires) ||
      !Number.isFinite(Date.parse(v.expires)))
  )
    throw new ScopeError("Scope expires must be an ISO date");
  const networkTargets = strings(
    v.network_targets ?? v.networkTargets ?? [],
    "network_targets",
  );
  for (const target of networkTargets) assertLoopback(target);
  if (
    networkTargets.length &&
    (typeof v.authorised_by !== "string" ||
      !v.authorised_by.trim() ||
      !v.expires)
  )
    throw new ScopeError("Network targets require authorised_by and expires");
  if (v.allowNetwork && !networkTargets.length)
    throw new ScopeError("allowNetwork requires explicit networkTargets");
  const tools = strings(v.tools ?? defaultScope().tools, "tools");
  const slsa = object(v.slsa ?? { allowedBuilders: [] }, ["allowedBuilders"]);
  const allowedBuilders = strings(slsa.allowedBuilders, "slsa.allowedBuilders");
  if (tools.some((tool) => !/^[a-zA-Z0-9_-]+$/.test(tool)))
    throw new ScopeError(
      "tools must be binary names, without paths or arguments",
    );
  const s = object(v.sandbox ?? defaultScope().sandbox, [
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
    ["maxOutputBytes", 64 * 1024 * 1024],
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
    allowedPaths:
      v.expires && Date.parse(String(v.expires)) <= Date.now()
        ? []
        : allowedPaths,
    exclude,
    samples,
    expires: v.expires as string | undefined,
    authorised_by: v.authorised_by as string | undefined,
    authorisation_note: v.authorisation_note as string | undefined,
    allowNetwork: Boolean(v.allowNetwork ?? networkTargets.length),
    networkTargets,
    tools,
    slsa: { allowedBuilders },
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
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      try {
        return validateScope(
          JSON.parse(
            readFileSync(
              new WorkspaceBoundary(root).resolveStorage(legacyScopeFile),
              "utf8",
            ),
          ),
          root,
        );
      } catch (legacyError) {
        if ((legacyError as NodeJS.ErrnoException).code === "ENOENT")
          return defaultScope();
        throw legacyError;
      }
    }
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
  readonly scopeHash: string;
  constructor(
    readonly root: string,
    readonly scope = loadScope(root),
  ) {
    this.boundary = new WorkspaceBoundary(root, {
      excludedPaths: [/(?:^|\/)(?:\.git|node_modules)(?:\/|$)/],
    });
    this.scope = validateScope(scope, root);
    this.scopeHash = scopeHash(root);
  }
  path(path: string): string {
    if (!this.scope.allowedPaths.length || path.split(/[\\/]/).includes(".."))
      throw new ScopeError("Path outside security scope or expired scope");
    const rel = relative(this.boundary.root, resolve(this.boundary.root, path))
      .split(sep)
      .join("/");
    if (this.scope.exclude.some((pattern) => matches(pattern, rel)))
      throw new ScopeError("Path excluded from security scope");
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
    const roots = this.scope.allowedPaths
      .filter((allowed) => !/[?*]/.test(allowed))
      .map((allowed) =>
        allowed === "."
          ? this.boundary.root
          : this.boundary.resolveSource(allowed).absolutePath,
      );
    if (
      !roots.some((allowed) => within(allowed, target.absolutePath)) &&
      !this.scope.allowedPaths.some(
        (allowed) =>
          /[?*]/.test(allowed) &&
          matches(allowed, target.relativePath.split(sep).join("/")),
      )
    )
      throw new ScopeError(`Path outside security scope: ${path}`);
    return target.relativePath.split(sep).join("/");
  }
  targets(paths: readonly string[]): string[] {
    return paths.flatMap((path) =>
      /[?*]/.test(path)
        ? this.boundary.listSourceFiles().filter((file) => {
            try {
              return matches(path, file) && !!this.path(file);
            } catch {
              return false;
            }
          })
        : [this.path(path)],
    );
  }
  tool(tool: string): void {
    if (!this.scope.tools.includes(tool))
      throw new ScopeError(`Tool outside security allow-list: ${tool}`);
  }
  network(targets: readonly string[]): void {
    for (const target of targets) assertLoopback(target);
    if (
      !targets.length ||
      !this.scope.allowedPaths.length ||
      !this.scope.allowNetwork ||
      targets.some((target) => !this.scope.networkTargets.includes(target))
    )
      throw new ScopeError(
        "Network refused: only explicitly authorised loopback targets are permitted",
      );
  }
  execution(): void {
    if (this.scope.sandbox.execution === "deny")
      throw new ScopeError(
        "Sample, test and remediation execution denied by sandbox policy",
      );
  }
}

/** Hard-coded target restriction; DNS names other than localhost are never resolved. */
export function assertLoopback(target: string): void {
  let url: URL;
  try {
    url = new URL(target);
  } catch {
    throw new ScopeError("Network refused: invalid target");
  }
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    !(
      url.hostname === "localhost" ||
      url.hostname === "[::1]" ||
      /^127\.\d+\.\d+\.\d+$/.test(url.hostname)
    )
  )
    throw new ScopeError(
      "Network refused: non-loopback targets are unavailable in phase 1",
    );
}
function matches(pattern: string, path: string): boolean {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&")
    .replace(/\*\*/g, "\0")
    .replace(/\*/g, "[^/]*")
    .replace(/\0/g, ".*")
    .replace(/\?/g, "[^/]");
  return (
    new RegExp(`^(?:${escaped})(?:/.*)?$`).test(path) ||
    (pattern.endsWith("/**") && path === pattern.slice(0, -3))
  );
}
/** Hash exact file bytes: whitespace-only edits also invalidate approvals. */
export function scopeHash(root: string): string {
  const boundary = new WorkspaceBoundary(root);
  const hash = createHash("sha256");
  for (const name of [
    scopeFile,
    legacyScopeFile,
    ".agenthead/security/tools.json",
  ]) {
    hash.update(name + "\0");
    try {
      hash.update(readFileSync(boundary.resolveStorage(name)));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      hash.update("absent");
    }
  }
  return hash.digest("hex");
}
