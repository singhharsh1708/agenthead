import { discoverAgents } from "@agenthead/conductor";
import { resolveProjectRoot } from "@agenthead/core";
import { emit, type Context } from "./context.js";
import { clientTargets, safeMessage, type ClientId } from "./doctor-probes.js";
import { diagnose, renderDoctor } from "./doctor-command.js";
import { setup } from "./setup-command.js";

export async function setupAuto(
  ctx: Context,
  options: { dryRun: boolean; remove: boolean; json: boolean },
): Promise<number> {
  const root = resolveProjectRoot(undefined, ctx.cwd);
  const project = { ...ctx, cwd: root };
  const agents = await discoverAgents({ cwd: root });
  // Removal also cleans owned config for clients that have since been uninstalled.
  const targets = (Object.keys(clientTargets) as ClientId[]).filter(
    (id) =>
      options.remove ||
      agents.some((agent) => agent.id === id && agent.installed),
  );
  const results: { target: string; files: unknown[]; error: string | null }[] =
    [];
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
        files: (JSON.parse(output) as { files: unknown[] }).files,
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
  const plannedCommands = options.remove
    ? []
    : ["agenthead init", "agenthead graph index", "agenthead doctor"];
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
