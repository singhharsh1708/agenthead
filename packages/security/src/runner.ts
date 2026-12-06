import {
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  findBinary,
  killProcessGroup,
  startAgentProcess,
  activeAgents,
} from "@agenthead/conductor";
import type { EvidenceStore } from "@agenthead/core";
import { audit } from "./audit.js";
import { ScopeError, type ScopeGuard } from "./scope.js";

export interface ProcessResult {
  stdout: string;
  stderr: string;
  exitCode: number;
  timedOut?: boolean;
  capped?: boolean;
}
export interface ProcessRequest {
  binary: string;
  argv: string[];
  cwd: string;
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
  maxOutputBytes: number;
}
export type ProcessRunner = (request: ProcessRequest) => Promise<ProcessResult>;
export const runProcess: ProcessRunner = async (request) => {
  const { child, closed } = startAgentProcess(request.binary, request.argv, {
    cwd: request.cwd,
    env: request.env,
    prompt: "",
  });
  let size = 0;
  let capped = false;
  let timedOut = false;
  const stdout: Buffer[] = [];
  const stderr: Buffer[] = [];
  const capture = (destination: Buffer[], bytes: Buffer) => {
    const available = Math.max(0, request.maxOutputBytes - size);
    destination.push(bytes.subarray(0, available));
    size += bytes.length;
    if (size > request.maxOutputBytes) {
      capped = true;
      killProcessGroup(child);
    }
  };
  child.stdout!.on("data", (bytes: Buffer) => capture(stdout, bytes));
  child.stderr!.on("data", (bytes: Buffer) => capture(stderr, bytes));
  const timer = setTimeout(() => {
    timedOut = true;
    killProcessGroup(child);
  }, request.timeoutMs);
  try {
    const result = await closed;
    return {
      stdout: Buffer.concat(stdout).toString("utf8"),
      stderr:
        Buffer.concat(stderr).toString("utf8") +
        (result.error ? `\n${result.error.message}` : ""),
      exitCode: result.code ?? -1,
      capped,
      timedOut,
    };
  } finally {
    clearTimeout(timer);
    activeAgents.delete(child);
  }
};
/** Trusted installed binaries only; never resolve executables from the scanned tree. */
export async function installed(
  tool: string,
  guard: ScopeGuard,
): Promise<string | undefined> {
  guard.tool(tool);
  const binary = await findBinary(tool, process.env, guard.root);
  if (binary) {
    // A project-local PATH entry could execute a sample in place of a scanner.
    const { realpathSync } = await import("node:fs");
    const { within } = await import("./scope.js");
    if (within(guard.boundary.root, realpathSync.native(binary)))
      throw new ScopeError(
        `Refusing project-local security executable: ${tool}`,
      );
  }
  return binary;
}
/** Copy only boundary-approved, regular source files; never give a scanner a workspace directory. */
export function scanWorkspace(guard: ScopeGuard, targets: readonly string[]) {
  targets = guard.targets(targets);
  const directory = mkdtempSync(join(tmpdir(), "agenthead-security-"));
  const cwd = join(directory, "source");
  mkdirSync(cwd);
  const files: string[] = [];
  try {
    for (const file of guard.boundary.listSourceFiles()) {
      if (
        file
          .split(/[\\/]/)
          .some(
            (part) =>
              part === ".git" ||
              part === "node_modules" ||
              /^(?:\.semgrep|\.gitleaks|\.syft|\.bandit|\.trivy|trivy\.ya?ml|osv-scanner\.toml)/.test(
                part,
              ),
          )
      )
        continue;
      try {
        guard.path(file);
      } catch {
        continue;
      }
      const allowed = targets.some(
        (target) =>
          target === "." ||
          file === target ||
          file.startsWith(target.replace(/\/$/, "") + "/"),
      );
      if (!allowed) continue;
      const source = guard.boundary.resolveSource(file).absolutePath;
      if (!lstatSync(source).isFile()) continue;
      const destination = join(cwd, file);
      mkdirSync(dirname(destination), { recursive: true });
      copyFileSync(source, destination);
      files.push(file);
    }
    // Empty HOME/config and an explicit config file prevent user/project configuration discovery.
    const home = join(directory, "home");
    mkdirSync(home);
    const config = join(directory, "empty.yaml");
    writeFileSync(config, "{}\n");
    return {
      directory,
      cwd,
      home,
      config,
      files,
      dispose: () =>
        rmSync(directory, { recursive: true, force: true, maxRetries: 10 }),
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
    throw error;
  }
}
export function cleanEnv(home: string): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH,
    SystemRoot: process.env.SystemRoot,
    HOME: home,
    USERPROFILE: home,
    XDG_CONFIG_HOME: home,
    XDG_CACHE_HOME: home,
    TMPDIR: home,
    TEMP: home,
    TMP: home,
    CI: "true",
    NO_COLOR: "1",
    SEMGREP_SEND_METRICS: "off",
    SEMGREP_ENABLE_VERSION_CHECK: "0",
    SYFT_CHECK_FOR_APP_UPDATE: "false",
    SYFT_JAVA_USE_NETWORK: "false",
    SYFT_GOLANG_SEARCH_REMOTE_LICENSES: "false",
    SYFT_JAVASCRIPT_SEARCH_REMOTE_LICENSES: "false",
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
    GOPROXY: "off",
    GOSUMDB: "off",
    GOTOOLCHAIN: "local",
    GOENV: "off",
    GOWORK: "off",
    GOCACHE: join(home, "go-build"),
    GOPATH: join(home, "go"),
    CGO_ENABLED: "0",
  };
}
export async function invoke(
  store: EvidenceStore,
  guard: ScopeGuard,
  tool: string,
  request: ProcessRequest,
  runner: ProcessRunner = runProcess,
): Promise<ProcessResult> {
  guard.tool(tool);
  audit(store, "tool_invoked", {
    tool,
    scopeHash: guard.scopeHash,
    argv: [request.binary, ...request.argv],
    cwd: request.cwd,
  });
  try {
    const result = await runner(request);
    audit(store, "tool_finished", {
      tool,
      argv: [request.binary, ...request.argv],
      exitCode: result.exitCode,
      timedOut: !!result.timedOut,
      capped: !!result.capped,
    });
    store.ledgerAdd({
      task_id: "security",
      kind: "check",
      provenance: "executed",
      produced_by: "@agenthead/security",
      command: JSON.stringify([tool, ...request.argv]),
      exit_code: result.timedOut || result.capped ? -1 : result.exitCode,
      output: JSON.stringify({
        exitCode: result.exitCode,
        timedOut: !!result.timedOut,
        capped: !!result.capped,
      }),
    });
    return result;
  } catch (error) {
    audit(store, "tool_finished", {
      tool,
      argv: [request.binary, ...request.argv],
      exitCode: -1,
      error: String(error),
    });
    throw error;
  }
}
