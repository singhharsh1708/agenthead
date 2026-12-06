import { discoverAgents } from "@agenthead/conductor";
import { resolveProjectRoot } from "@agenthead/core";
import { emit, type Context } from "./context.js";
import {
  clientTargets,
  doctorProbes,
  safeMessage,
  type ClientId,
} from "./doctor-probes.js";
import { diagnose, renderDoctor } from "./doctor-command.js";
import { setup, type FileResult } from "./setup-command.js";
import type { DoctorReport } from "./doctor-command.js";

export interface AutoSetupReport {
  schemaVersion: 1;
  projectRoot: string;
  dryRun: boolean;
  remove: boolean;
  clients: { target: string; files: FileResult[]; error: string | null }[];
  plannedCommands: string[];
  doctor: DoctorReport | null;
  exitCode: number;
}

function planCommands(root: string, inspectStorage = true): string[] {
  const commands: string[] = [];
  // Match doctor's repair prerequisites without starting MCP or writing storage.
  try {
    doctorProbes.workspace(root);
    doctorProbes.secrets();
  } catch {
    return ["agenthead doctor"];
  }
  // SQLite read-only connections can still create WAL/SHM files. Start must
  // not even open them before approval; conservatively preview both repairs.
  if (!inspectStorage)
    return ["agenthead init", "agenthead graph index", "agenthead doctor"];
  try {
    if (!doctorProbes.storeExists(root)) commands.push("agenthead init");
    else {
      const info = doctorProbes.store(root);
      if (
        info.integrity.length === 1 &&
        info.integrity[0] === "ok" &&
        info.schemaVersion > 0 &&
        info.schemaVersion < info.expectedSchemaVersion
      )
        commands.push("agenthead init");
    }
  } catch {
    // Preserve unreadable stores for manual diagnosis, just as doctor does.
  }
  try {
    const info = doctorProbes.graph(root);
    if (info.stale.length || info.filesWithErrors.length)
      commands.push("agenthead graph index");
  } catch {
    commands.push("agenthead graph index");
  }
  return [...commands, "agenthead doctor"];
}

export async function setupAuto(
  ctx: Context,
  options: {
    dryRun: boolean;
    remove: boolean;
    json: boolean;
    inspectStorage?: boolean;
  },
): Promise<number> {
  const root = resolveProjectRoot(undefined, ctx.cwd);
  const project = { ...ctx, cwd: root };
  const plannedCommands = options.remove
    ? []
    : planCommands(root, options.inspectStorage);
  const agents = await discoverAgents({ cwd: root });
  // Removal also cleans owned config for clients that have since been uninstalled.
  const targets = (Object.keys(clientTargets) as ClientId[]).filter(
    (id) =>
      options.remove ||
      agents.some((agent) => agent.id === id && agent.installed),
  );
  const results: AutoSetupReport["clients"] = [];
  for (const id of targets) {
    let output = "";
    try {
      await setup(
        [
          clientTargets[id],
          "--json",
          ...(options.remove ? ["--remove"] : []),
          ...(options.dryRun ? ["--dry-run"] : []),
        ],
        {
          ...project,
          stdout: {
            write(chunk) {
              output += chunk;
            },
          },
        },
      );
      results.push({
        target: clientTargets[id],
        files: (JSON.parse(output) as { files: FileResult[] }).files,
        error: null,
      });
    } catch (error) {
      results.push({
        target: clientTargets[id],
        files: [],
        error: safeMessage(error),
      });
    }
  }
  // Never spawn MCP or open a writable database in a dry run.
  const report = options.dryRun
    ? null
    : await diagnose(project, !options.remove);
  const exitCode = results.some((result) => result.error)
    ? 1
    : (report?.exitCode ?? (targets.length ? 0 : 2));
  const lines = [
    ...(options.dryRun ? ["Dry run; no files or backups written."] : []),
    ...(targets.length
      ? []
      : [
          "No installed clients detected; use agenthead setup generic for another MCP client.",
        ]),
    ...results.map(
      (result) =>
        `${result.target}: ${result.error ?? JSON.stringify(result.files)}`,
    ),
    ...(options.dryRun
      ? plannedCommands.map((command) => `Planned: ${command}`)
      : []),
    ...(report ? [renderDoctor(report)] : []),
  ];
  emit(
    ctx,
    options.json,
    {
      schemaVersion: 1,
      projectRoot: root,
      dryRun: options.dryRun,
      remove: options.remove,
      clients: results,
      plannedCommands,
      doctor: report,
      exitCode,
    },
    lines.join("\n"),
  );
  return exitCode;
}
