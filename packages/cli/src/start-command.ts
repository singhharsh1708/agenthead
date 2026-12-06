import { findBinary } from "@agenthead/conductor";
import { resolveProjectRoot } from "@agenthead/core";
import {
  CommandError,
  emit,
  parse,
  UsageError,
  type Context,
} from "./context.js";
import { setupAuto, type AutoSetupReport } from "./setup-auto-command.js";
import { renderDoctor } from "./doctor-command.js";

const npxStart = "npx -p @agenthead/cli -p @agenthead/mcp agenthead start";

async function auto(ctx: Context, dryRun: boolean): Promise<AutoSetupReport> {
  let output = "";
  await setupAuto(
    {
      ...ctx,
      stdout: {
        write(chunk) {
          output += chunk;
        },
      },
    },
    {
      dryRun,
      remove: false,
      json: true,
      inspectStorage: !dryRun,
    },
  );
  return JSON.parse(output) as AutoSetupReport;
}

/** Read one line, including from injected test streams; EOF never approves. */
async function confirm(ctx: Context): Promise<boolean> {
  ctx.stderr.write("Apply these changes? (y/N) ");
  let line = "";
  for await (const chunk of ctx.stdin) {
    line += Buffer.from(chunk).toString("utf8");
    const end = line.search(/[\r\n]/);
    if (end !== -1) return /^y(?:es)?$/i.test(line.slice(0, end).trim());
  }
  return false;
}

export async function start(args: string[], ctx: Context): Promise<number> {
  const { values, positionals } = parse(args, {
    yes: { type: "boolean" },
    "dry-run": { type: "boolean" },
  });
  if (positionals.length)
    throw new UsageError("agenthead start takes no arguments");
  const dryRun = values["dry-run"] === true;
  if (!dryRun && !values.yes && !(ctx.stdin.isTTY && ctx.stdout.isTTY)) {
    throw new UsageError(
      "agenthead start requires --yes without an interactive TTY; use --dry-run to preview without writing",
    );
  }
  const root = resolveProjectRoot(undefined, ctx.cwd);
  const mcp = await findBinary("agenthead-mcp", process.env, root);
  const project = { ...ctx, cwd: root, ...(mcp ? { mcpCommand: mcp } : {}) };
  const preview = await auto(project, true);
  // Doctor can open both databases for the MCP handshake even when no repairs
  // are needed. List SQLite's potential transient files as well as the DBs.
  const storageFiles = ["agenthead", "graph"].flatMap((name) =>
    ["", "-wal", "-shm", "-journal"].map(
      (suffix) => `.agenthead/${name}.db${suffix}`,
    ),
  );
  emit(
    ctx,
    values.json,
    { phase: "preview", ...preview, storageFiles, mcpCommand: mcp ?? null },
    [
      `Start preview for ${root}; no files or backups written.`,
      ...preview.clients.flatMap((client) => [
        `Detected: ${client.target}${client.error ? `: ${client.error}` : ""}`,
        ...client.files.flatMap((file) => [
          `  ${file.file}: ${file.action}${file.note ? ` (${file.note})` : ""}`,
          ...(file.backup
            ? [`  ${file.backup}: backup (kept if already present)`]
            : []),
        ]),
      ]),
      ...(preview.clients.length
        ? []
        : [
            "No installed clients detected; use agenthead setup generic for another MCP client.",
          ]),
      ...storageFiles.map(
        (file) => `  ${file}: local storage (SQLite sidecars may be temporary)`,
      ),
      ...preview.plannedCommands.map((command) => `Planned: ${command}`),
      `MCP executable: ${mcp ?? "missing"}`,
    ].join("\n"),
  );
  if (preview.exitCode === 1 || dryRun) return preview.exitCode;
  if (!mcp)
    throw new CommandError(
      `agenthead-mcp is missing; run \`${npxStart}\` or install both packages globally, then retry`,
    );
  if (!values.yes && !(await confirm(ctx))) {
    emit(
      ctx,
      values.json,
      { phase: "cancelled", applied: false },
      "Cancelled; no files or backups written.",
    );
    return 0;
  }
  // Recheck before applying so changes while the user reviewed the preview
  // cannot silently add clients, writes or repairs to the approved plan.
  const current = await auto(project, true);
  if (JSON.stringify(current) !== JSON.stringify(preview)) {
    throw new CommandError(
      "Setup plan changed during confirmation; run agenthead start again to review it",
    );
  }
  const result = await auto(project, false);
  const next =
    result.exitCode === 1
      ? "Next: resolve the doctor failures above, then rerun agenthead doctor."
      : "Next: restart your coding agent in this project, trust/enable the agenthead MCP server, and ask it to search your code.";
  emit(
    ctx,
    values.json,
    { phase: "complete", ...result, next },
    [
      ...result.clients.map(
        (client) =>
          `${client.target}: ${client.error ?? JSON.stringify(client.files)}`,
      ),
      ...(result.doctor ? [renderDoctor(result.doctor)] : []),
      next,
    ].join("\n"),
  );
  return result.exitCode;
}
