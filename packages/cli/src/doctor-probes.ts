import { execFile } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import {
  LocalModelManager,
  discoverAgents,
  findBinary,
  type AgentStatus,
  type LocalCheck,
  type LocalTarget,
} from "@agenthead/conductor";
import {
  EvidenceStore,
  ExcludedPathError,
  OutsideProjectError,
  SecretFilter,
  StorageSymlinkError,
  StoreSourceError,
  WorkspaceBoundary,
  loadRoutingConfig,
  localModelsFor,
  localTargetsOf,
  routingTargets,
  resolveProjectRoot,
  routeTask,
  routingCandidates,
  type AvailableAgent,
  type LocalSettings,
  type RoutingConfig,
} from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { codexHome, codexTrust } from "./codex-trust.js";
import { codexServer } from "./setup-toml.js";
import { probeProcess, type McpLaunch } from "./doctor-process.js";

export const clientTargets = {
  claude: "claude-code",
  codex: "codex",
  cursor: "cursor",
} as const;
export type ClientId = keyof typeof clientTargets;
export const clientFiles: Record<ClientId, string> = {
  claude: ".mcp.json",
  codex: ".codex/config.toml",
  cursor: ".cursor/mcp.json",
};

/** Validate only direct AgentHead launches; never execute arbitrary config wrappers. */
export function readClientConfig(
  root: string,
  id: ClientId,
): McpLaunch | undefined {
  const boundary = new WorkspaceBoundary(root);
  let file = boundary.resolveStorage(clientFiles[id]);
  let text: string;
  let global = false;
  try {
    if (id === "codex" && codexTrust(root) !== true) {
      const globalFile = join(codexHome(), "config.toml");
      try {
        const globalText = readFileSync(globalFile, "utf8");
        if (codexServer(globalText)) {
          file = globalFile;
          global = true;
        }
      } catch {
        /* Fall back to diagnosing the project config. */
      }
    }
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      if (id !== "codex" || (error as NodeJS.ErrnoException).code !== "ENOENT")
        throw error;
      file = join(codexHome(), "config.toml");
      global = true;
      text = readFileSync(file, "utf8");
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw new Error(`Cannot read ${clientFiles[id]}`, { cause: error });
  }
  let entry: Record<string, unknown> | undefined;
  try {
    if (id === "codex") entry = codexServer(text);
    else {
      const config = JSON.parse(text) as {
        mcpServers?: { agenthead?: Record<string, unknown> };
      };
      if (
        !config ||
        typeof config !== "object" ||
        Array.isArray(config) ||
        (config.mcpServers !== undefined &&
          (!config.mcpServers ||
            typeof config.mcpServers !== "object" ||
            Array.isArray(config.mcpServers)))
      )
        throw new Error();
      entry = config.mcpServers?.agenthead;
    }
  } catch {
    throw new Error(`${clientFiles[id]} does not parse with the setup parser`);
  }
  if (entry === undefined) return undefined;
  if (
    !entry ||
    typeof entry !== "object" ||
    Array.isArray(entry) ||
    typeof entry.command !== "string" ||
    !/^agenthead-mcp(?:\.(?:js|cmd|exe))?$/.test(basename(entry.command)) ||
    !Array.isArray(entry.args) ||
    entry.args.length !== 1 ||
    typeof entry.args[0] !== "string" ||
    entry.disabled === true ||
    entry.enabled === false ||
    entry.cwd !== undefined ||
    (entry.type !== undefined && entry.type !== "stdio")
  )
    throw new Error(
      `${clientFiles[id]} needs an enabled, direct agenthead-mcp stdio launch with one project argument`,
    );
  const project =
    id === "cursor" && entry.args[0] === "${workspaceFolder}"
      ? root
      : entry.args[0];
  if (resolveProjectRoot(project, root) !== boundary.root)
    throw new Error(`${clientFiles[id]} points at a different project`);
  let env: NodeJS.ProcessEnv | undefined;
  if (entry.env !== undefined) {
    if (
      !entry.env ||
      typeof entry.env !== "object" ||
      Array.isArray(entry.env) ||
      Object.values(entry.env).some((value) => typeof value !== "string")
    )
      throw new Error(`${clientFiles[id]} has an invalid env table`);
    env = entry.env as NodeJS.ProcessEnv;
  }
  return {
    command: entry.command,
    args: [project],
    env,
    ...(global ? { globalConfig: true } : {}),
  };
}

export function workspaceSelfTest(root: string): void {
  const boundary = new WorkspaceBoundary(root);
  for (const [path, source, expected] of [
    ["../agenthead-doctor-outside", true, OutsideProjectError],
    ["../agenthead-doctor-outside", false, OutsideProjectError],
    [".env.agenthead-doctor", true, ExcludedPathError],
    [".agenthead/agenthead.db", true, StoreSourceError],
  ] as const) {
    let refused = false;
    try {
      if (source) boundary.resolveSource(path);
      else boundary.resolveStorage(path);
    } catch (error) {
      if (error instanceof expected) refused = true;
      else throw error;
    }
    if (!refused) throw new Error("Workspace boundary self-test failed");
  }
  // Also preflight real storage and SQLite sidecars for redirected paths.
  for (const file of ["agenthead.db", "graph.db"])
    for (const suffix of ["", "-journal", "-wal", "-shm"])
      boundary.resolveStorage(`.agenthead/${file}${suffix}`);
}

export function secretSelfTest(): void {
  const secret = "AKIA" + "ABCDEFGHIJKLMNOP";
  const text = new SecretFilter().redact(`doctor ${secret} ordinary text`);
  if (
    text.includes(secret) ||
    !text.includes("[REDACTED:aws-access-key]") ||
    !text.includes("ordinary text")
  )
    throw new Error("Secret filter self-test failed");
}

/** Match conductor availability: unknown OS-keychain auth remains usable but is reported. */
export function routingInventory(
  agents: AgentStatus[],
  config: RoutingConfig,
): AvailableAgent[] {
  const detected = agents.map((agent) => {
    const id = agent.id === "claude" ? "claude-code" : agent.id;
    // An installed CLI that is not logged in can still run a local model.
    const localOnly =
      agent.installed && agent.loggedIn === false
        ? localModelsFor(config, id)
        : [];
    return {
      agent: id,
      status:
        (agent.installed && agent.loggedIn !== false) || localOnly.length
          ? ("available" as const)
          : ("unavailable" as const),
      ...(localOnly.length ? { models: localOnly } : {}),
    };
  });
  return (
    config.agents?.map((entry) => {
      const found = detected.find(
        (agent) => agent.agent.toLowerCase() === entry.agent.toLowerCase(),
      );
      return {
        ...entry,
        status:
          found?.status === "available"
            ? (entry.status ?? "available")
            : "unavailable",
        ...(found && "models" in found && !entry.models
          ? { models: found.models }
          : {}),
      };
    }) ?? detected
  );
}

/** The distinct local models the routing config names, as the manager takes them. */
export function localTargets(config: RoutingConfig): LocalTarget[] {
  return localTargetsOf(config).map((target) => ({
    provider: target.provider!,
    ...(target.baseUrl ? { baseUrl: target.baseUrl } : {}),
    model: target.model,
  }));
}

/** Does the routing config name this agent anywhere? */
export function routesTo(config: RoutingConfig, agent: string): boolean {
  return routingTargets(config).some(
    (target) => target.agent.toLowerCase() === agent,
  );
}

export const doctorProbes = {
  devinVersion: async (binary: string, root: string) =>
    (
      await promisify(execFile)(binary, ["--version"], {
        cwd: root,
        timeout: 5000,
      })
    ).stdout.trim(),
  nodeVersion: () => process.versions.node,
  resolveRoot: resolveProjectRoot,
  findBinary: (name: string, root: string, env = process.env) =>
    findBinary(name, env, root),
  version: (command: string, root: string, env?: NodeJS.ProcessEnv) =>
    probeProcess({ command, args: ["--version"], env }, root, "version"),
  store: (root: string) => EvidenceStore.inspect(root),
  storeExists: (root: string) => {
    const path = new WorkspaceBoundary(root).resolveStorage(
      ".agenthead/agenthead.db",
    );
    return statSync(path, { throwIfNoEntry: false })?.isFile() ?? false;
  },
  git: async (root: string) =>
    (
      await promisify(execFile)("git", ["rev-parse", "--is-inside-work-tree"], {
        cwd: root,
        timeout: 5000,
      })
    ).stdout.trim() === "true",
  workspace: workspaceSelfTest,
  secrets: secretSelfTest,
  clients: (root: string) => discoverAgents({ cwd: root }),
  config: readClientConfig,
  codexTrust,
  handshake: (launch: McpLaunch, root: string) =>
    probeProcess(launch, root, "mcp"),
  graph: (root: string) => {
    const graph = new GraphStore(root, { readonly: true });
    try {
      return graph.freshness();
    } finally {
      graph.close();
    }
  },
  routingConfig: loadRoutingConfig,
  localCheck: (
    target: LocalTarget,
    settings?: LocalSettings,
  ): Promise<LocalCheck> => new LocalModelManager({ settings }).check(target),
  route: routeTask,
  candidates: routingCandidates,
};
export type DoctorProbes = typeof doctorProbes;

export function safeMessage(error: unknown): string {
  if (error instanceof StorageSymlinkError)
    return "Refused a storage symlink; restore a regular project-local path";
  // Only caller-controlled messages should be used for config/protocol diagnostics.
  return new SecretFilter()
    .redact(error instanceof Error ? error.message : "Check could not complete")
    .replace(/[\r\n\t]/g, " ");
}
