import { trustInstruction } from "./codex-trust.js";
import { EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { scannerTools } from "@agenthead/security";
import type { AgentStatus } from "@agenthead/conductor";
import { emit, parse, UsageError, type Context } from "./context.js";
import { setup } from "./setup-command.js";
import {
  clientFiles,
  clientTargets,
  doctorProbes,
  routingInventory,
  safeMessage,
  type ClientId,
  type DoctorProbes,
} from "./doctor-probes.js";
import type { McpLaunch } from "./doctor-process.js";
import { version } from "./version.js";

export type CheckStatus = "ok" | "warn" | "fail" | "skip";
export interface DoctorCheck {
  id: string;
  status: CheckStatus;
  message: string;
  fix: string;
  fixable: boolean;
  details: Record<string, unknown>;
}
export interface DoctorSnapshot {
  projectRoot: string | null;
  checks: DoctorCheck[];
  summary: Record<CheckStatus, number>;
  exitCode: 0 | 1 | 2;
}
export interface DoctorReport extends DoctorSnapshot {
  schemaVersion: 1;
  before: DoctorSnapshot | null;
  fixes: { id: string; status: "applied" | "failed"; message: string }[];
}

const install = `npm install --global /absolute/path/to/artifacts/agenthead-{core,graph,conductor,security,cli,mcp}-${version}.tgz`;
const login: Record<ClientId, string> = {
  claude: "claude auth login",
  codex: "codex login",
  cursor: "cursor-agent login",
};
const recheck = "agenthead doctor";

export async function checkDoctor(
  cwd: string,
  probes: DoctorProbes = doctorProbes,
): Promise<DoctorSnapshot> {
  const checks: DoctorCheck[] = [];
  const add = (
    id: string,
    status: CheckStatus,
    message: string,
    fix = recheck,
    details: Record<string, unknown> = {},
    fixable = false,
  ) => {
    const check = { id, status, message, fix, fixable, details };
    checks.push(check);
    return check;
  };
  const node = probes.nodeVersion();
  add(
    "node",
    Number(node.split(".")[0]) >= 22 ? "ok" : "fail",
    `Node ${node}; requires >=22`,
    "nvm install 22",
    { version: node },
  );

  let mcp: string | undefined;
  let binariesOk = false;
  try {
    const cli = await probes.findBinary("agenthead", cwd);
    mcp = await probes.findBinary("agenthead-mcp", cwd);
    if (!cli || !mcp)
      add(
        "binaries",
        "fail",
        `Missing from PATH: ${[!cli && "agenthead", !mcp && "agenthead-mcp"].filter(Boolean).join(", ")}; install matching tarballs, then add npm's global binary directory to the client's PATH`,
        install,
        { cli: cli ?? null, mcp: mcp ?? null },
      );
    else {
      const cliVersion = await probes.version(cli, cwd);
      const mcpVersion = await probes.version(mcp, cwd);
      binariesOk = cliVersion === mcpVersion && cliVersion === version;
      add(
        "binaries",
        binariesOk ? "ok" : "fail",
        `PATH CLI ${cliVersion}, MCP ${mcpVersion}, running CLI ${version}`,
        binariesOk ? recheck : install,
        { cli, mcp, cliVersion, mcpVersion, runningVersion: version },
      );
    }
  } catch (error) {
    add("binaries", "fail", safeMessage(error), install);
  }

  let root: string | null = null;
  try {
    root = probes.resolveRoot(undefined, cwd);
    add("project", "ok", `Resolved project ${root}`, "agenthead stats --json", {
      cwd,
      root,
    });
  } catch {
    add(
      "project",
      "fail",
      "Cannot resolve an existing project directory",
      "cd .",
    );
  }

  let storeOk = false;
  if (root) {
    try {
      if (!probes.storeExists(root))
        add(
          "store",
          "fail",
          ".agenthead store is missing",
          "agenthead init",
          {},
          true,
        );
      else {
        const info = probes.store(root);
        const healthy =
          info.integrity.length === 1 && info.integrity[0] === "ok";
        storeOk = healthy && info.schemaVersion === info.expectedSchemaVersion;
        const upgrade =
          healthy &&
          info.schemaVersion > 0 &&
          info.schemaVersion < info.expectedSchemaVersion;
        add(
          "store",
          storeOk ? "ok" : upgrade ? "warn" : "fail",
          `Store schema ${info.schemaVersion}/${info.expectedSchemaVersion}; integrity_check ${healthy ? "ok" : "failed"}`,
          healthy ? "agenthead init" : "agenthead stats --json",
          info,
          upgrade,
        );
      }
    } catch {
      add(
        "store",
        "fail",
        "Cannot open the store or read its schema/integrity; preserve the store and inspect the error",
        "agenthead stats --json",
      );
    }
  } else add("store", "fail", "Blocked by project resolution", "cd .");

  try {
    const inside = !!root && (await probes.git(root));
    add(
      "git",
      inside ? "ok" : "warn",
      inside ? "Inside a Git worktree" : "Not inside a Git worktree",
      "git init",
    );
  } catch {
    add(
      "git",
      "warn",
      "Not in a Git worktree, or git is unavailable",
      "git init",
    );
  }
  let workspaceOk = false;
  try {
    if (!root) throw new Error("Project unavailable");
    probes.workspace(root);
    workspaceOk = true;
    add(
      "workspace",
      "ok",
      "Boundary rejects outside paths, secrets and store sources; storage paths are safe",
    );
  } catch (error) {
    add("workspace", "fail", safeMessage(error), "agenthead init");
  }
  let secretsOk = false;
  try {
    probes.secrets();
    secretsOk = true;
    add("secrets", "ok", "Secret filter self-test passed");
  } catch {
    add(
      "secrets",
      "fail",
      "Secret filter self-test failed; reinstall matching release packages",
      install,
    );
  }

  let agents: AgentStatus[] = [];
  let discoveryError = false;
  try {
    if (root) agents = await probes.clients(root);
    else discoveryError = true;
  } catch {
    discoveryError = true;
  }
  const launches: { id: string; launch: McpLaunch }[] = [];
  for (const id of Object.keys(clientTargets) as ClientId[]) {
    const agent = agents.find((agent) => agent.id === id);
    const prefix = `client.${id}`;
    if (!discoveryError && !agent?.installed) {
      for (const check of ["installed", "login", "config"])
        add(
          `${prefix}.${check}`,
          "skip",
          `${clientTargets[id]} not installed (optional)`,
        );
      continue;
    }
    add(
      `${prefix}.installed`,
      discoveryError ? "fail" : "ok",
      `${clientTargets[id]} ${discoveryError ? "discovery failed" : "installed"}`,
      recheck,
      { binary: agent?.binary ?? null },
    );
    add(
      `${prefix}.login`,
      agent?.loggedIn ? "ok" : "warn",
      `${clientTargets[id]} ${agent?.loggedIn === true ? "logged in" : agent?.loggedIn === false ? "login required" : "login unknown (may use an OS credential store)"}`,
      login[id],
      { loggedIn: agent?.loggedIn ?? null },
    );
    try {
      if (!root) throw new Error("Project unavailable");
      const config = probes.config(root, id);
      if (!config)
        add(
          `${prefix}.config`,
          "fail",
          `${clientFiles[id]} has no AgentHead server`,
          `agenthead setup ${clientTargets[id]}`,
          {},
          !!agent?.installed,
        );
      else {
        const binary = await probes.findBinary(config.command, root, {
          ...process.env,
          ...config.env,
        });
        if (!binary)
          throw new Error("Configured agenthead-mcp is not executable on PATH");
        const configuredVersion = await probes.version(
          binary,
          root,
          config.env,
        );
        if (configuredVersion !== version)
          throw new Error(
            "Configured agenthead-mcp version does not match the running CLI",
          );
        launches.push({ id, launch: { ...config, command: binary } });
        const trusted =
          id !== "codex" ||
          config.globalConfig === true ||
          probes.codexTrust(root) === true;
        add(
          `${prefix}.config`,
          trusted ? "ok" : "warn",
          trusted
            ? `${config.globalConfig ? "User config.toml" : clientFiles[id]} parses and launches MCP ${configuredVersion} for this project`
            : `${clientFiles[id]} parses, but Codex project trust is absent or unknown; Codex may ignore this server`,
          trusted ? recheck : trustInstruction(root),
          {
            file: clientFiles[id],
            command: binary,
            version: configuredVersion,
          },
        );
      }
    } catch (error) {
      add(
        `${prefix}.config`,
        "fail",
        safeMessage(error),
        id === "codex" &&
          error instanceof Error &&
          error.message.includes("points at a different project")
          ? "agenthead setup codex --force"
          : `code ${clientFiles[id]}`,
      );
    }
  }

  if (root && storeOk && workspaceOk && secretsOk && mcp && binariesOk) {
    launches.unshift({ id: "PATH", launch: { command: mcp, args: [root] } });
    let failed = false;
    const cache = new Map<string, string | null>();
    for (const { id, launch } of launches) {
      const key = JSON.stringify(launch);
      let error = cache.get(key);
      if (error === undefined) {
        try {
          await probes.handshake(launch, root);
          error = null;
        } catch (cause) {
          error = safeMessage(cause);
        }
        cache.set(key, error);
      }
      if (error) {
        failed = true;
        const configCheck = checks.find(
          (check) => check.id === `client.${id}.config`,
        );
        if (configCheck) {
          configCheck.status = "fail";
          configCheck.message = `${configCheck.message}; ${error}`;
        }
      }
    }
    const failures = [...cache.values()].filter(Boolean);
    add(
      "mcp",
      failed ? "fail" : "ok",
      failed
        ? failures.join("; ")
        : "initialize + tools/list passed for PATH and configured clients (5s per launch)",
      recheck,
      { launches: launches.length },
    );
  } else
    add(
      "mcp",
      "fail",
      "Handshake blocked until binaries, store, boundary and secret checks pass",
      recheck,
    );

  try {
    if (!root || !workspaceOk) throw new Error();
    const info = probes.graph(root);
    const stale = info.stale.length > 0 || info.filesWithErrors.length > 0;
    add(
      "graph",
      stale ? "warn" : "ok",
      `${info.files} source files; ${info.stale.length} stale; ${info.filesWithErrors.length} with parse errors`,
      "agenthead graph index",
      info,
      stale,
    );
  } catch {
    add(
      "graph",
      "warn",
      "Graph index missing, unreadable or incompatible",
      "agenthead graph index",
      {},
      !!root && workspaceOk,
    );
  }

  try {
    if (!root) throw new Error("Project unavailable");
    const config = probes.routingConfig(root);
    const inventory = routingInventory(agents, config);
    const input = {
      task: "Implement a small feature",
      taskClass: "feature" as const,
      agents: inventory,
    };
    const candidates = probes.candidates(input, config);
    let independent = false;
    let reason = "No independent verifier available";
    try {
      probes.route(input, config);
      independent = true;
      reason = "Independent agent/model verifier available";
    } catch (error) {
      reason = safeMessage(error);
    }
    for (const role of ["plan", "implement", "verify"] as const) {
      const choices = candidates[role];
      add(
        `routing.${role}`,
        choices.length ? "ok" : "warn",
        `${role}: ${choices.map((choice) => `${choice.agent}/${choice.model}`).join(", ") || "no available agent/model"} (configured models; account access is not probed)`,
        'agenthead route "Implement a small feature" --json',
        { choices, inventory },
      );
    }
    add(
      "routing.independent",
      independent ? "ok" : "warn",
      reason,
      'agenthead route "Implement a small feature" --json',
      { independent },
    );
  } catch (error) {
    for (const role of ["plan", "implement", "verify", "independent"])
      add(
        `routing.${role}`,
        "fail",
        safeMessage(error),
        "code .agenthead/routing.json",
      );
  }
  const securityTools: { tool: string; binary: string }[] = [];
  for (const tool of [...scannerTools, "cosign"]) {
    try {
      const binary = await probes.findBinary(tool, root ?? cwd);
      if (binary) securityTools.push({ tool, binary });
    } catch {
      /* Optional scanner discovery never changes doctor health. */
    }
  }
  add(
    "security.tools",
    securityTools.length ? "ok" : "skip",
    securityTools.length
      ? `Installed security tools: ${securityTools.map((t) => t.tool).join(", ")}`
      : "No optional security tools installed",
    "agenthead security scan",
    { tools: securityTools },
  );
  const summary = { ok: 0, warn: 0, fail: 0, skip: 0 };
  for (const check of checks) summary[check.status]++;
  return {
    projectRoot: root,
    checks,
    summary,
    exitCode: summary.fail ? 1 : summary.warn ? 2 : 0,
  };
}

export const doctorActions = {
  init: async (ctx: Context) => {
    new EvidenceStore(ctx.cwd).close();
  },
  setup: async (target: string, ctx: Context) => {
    await setup([target], ctx);
  },
  index: async (ctx: Context) => {
    const graph = new GraphStore(ctx.cwd);
    try {
      await graph.index();
    } finally {
      graph.close();
    }
  },
};

export async function diagnose(
  ctx: Context,
  fix: boolean,
  probes = doctorProbes,
  actions = doctorActions,
): Promise<DoctorReport> {
  const before = await checkDoctor(ctx.cwd, probes);
  const fixes: DoctorReport["fixes"] = [];
  if (
    fix &&
    before.projectRoot &&
    before.checks.find((check) => check.id === "workspace")?.status === "ok" &&
    before.checks.find((check) => check.id === "secrets")?.status === "ok"
  ) {
    const quiet = { ...ctx, cwd: before.projectRoot, stdout: { write() {} } };
    for (const check of before.checks.filter((check) => check.fixable)) {
      try {
        if (check.id === "store") await actions.init(quiet);
        else if (check.id === "graph") await actions.index(quiet);
        else {
          const id = check.id.split(".")[1] as ClientId;
          await actions.setup(clientTargets[id], quiet);
        }
        fixes.push({ id: check.id, status: "applied", message: check.fix });
      } catch (error) {
        fixes.push({
          id: check.id,
          status: "failed",
          message: safeMessage(error),
        });
      }
    }
  }
  const after = fix ? await checkDoctor(ctx.cwd, probes) : before;
  return { schemaVersion: 1, ...after, before: fix ? before : null, fixes };
}

export function renderDoctor(report: DoctorReport): string {
  const lines = (checks: DoctorCheck[]) =>
    checks.map(
      (check) =>
        `${check.status} ${check.id}: ${check.message}${check.status === "warn" || check.status === "fail" ? ` | fix: ${check.fix}` : ""}`,
    );
  return [
    ...(report.before
      ? [
          "Before:",
          ...lines(report.before.checks),
          ...report.fixes.map(
            (fix) => `${fix.status} ${fix.id}: ${fix.message}`,
          ),
          "After:",
        ]
      : []),
    ...lines(report.checks),
  ].join("\n");
}

export async function doctor(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, { fix: { type: "boolean" } });
  if (positionals.length)
    throw new UsageError("agenthead doctor takes no arguments");
  const report = await diagnose(ctx, values.fix === true);
  emit(ctx, values.json, report, renderDoctor(report));
  return report.exitCode;
}
