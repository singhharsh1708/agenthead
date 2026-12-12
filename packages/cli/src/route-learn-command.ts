import { createHash, randomUUID } from "node:crypto";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import {
  benchObservations,
  learnRouting,
  loadRoutingConfig,
  WorkspaceBoundary,
  type RoutingConfig,
  type RoutingLearning,
} from "@agenthead/core";
import {
  CommandError,
  emit,
  parse,
  UsageError,
  type Context,
} from "./context.js";

export const learningFile = join(".agenthead", "routing-learning.json");
export const configHash = (config: RoutingConfig) =>
  createHash("sha256").update(JSON.stringify(config)).digest("hex");
export function learningTable(data: RoutingLearning): string {
  const cells = (values: unknown[]) =>
    values.map((value) => String(value).replace(/[\r\n\t|]/g, " ")).join(" | ");
  return [
    "Class | Role | Agent | Model | Effort | Samples | Successes | Success rate | Total USD | USD/success | Suggested",
    ...data.rows.map((row) =>
      cells([
        row.taskClass,
        row.role,
        row.agent,
        row.provider ? `${row.model} [${row.provider}]` : row.model,
        row.effort,
        row.attempts,
        row.successes,
        `${(row.successRate * 100).toFixed(1)}%`,
        row.totalCost.toPrecision(6),
        row.costPerSuccess?.toPrecision(6) ?? "n/a",
        row.selected ? "yes" : "no",
      ]),
    ),
  ].join("\n");
}
/** Same-directory rename prevents readers from observing partial JSON. */
function writeJson(path: string, data: unknown): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(data, null, 2) + "\n", {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}
export async function routeLearn(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {
    from: { type: "string", multiple: true },
    tolerance: { type: "string" },
    "min-samples": { type: "string" },
    "dry-run": { type: "boolean" },
  });
  if (positionals.length || !values.from?.length)
    throw new UsageError(
      "agenthead route learn requires --from <bench-report.json> (repeatable)",
    );
  const tolerance =
    values.tolerance === undefined ? 0.05 : Number(values.tolerance);
  const minSamples =
    values["min-samples"] === undefined ? 3 : Number(values["min-samples"]);
  if (
    (!values.tolerance?.trim() && values.tolerance !== undefined) ||
    !Number.isFinite(tolerance) ||
    tolerance < 0 ||
    tolerance > 1
  )
    throw new UsageError("--tolerance must be between 0 and 1");
  if (!Number.isSafeInteger(minSamples) || minSamples < 1)
    throw new UsageError("--min-samples must be a positive integer");
  const reports: ReturnType<typeof benchObservations>[] = [];
  const warnings: string[] = [];
  for (const path of new Set(
    values.from.map((path) => resolve(ctx.cwd, path)),
  )) {
    try {
      reports.push(
        benchObservations(JSON.parse(readFileSync(path, "utf8")), path),
      );
    } catch (error) {
      const warning = `Warning: skipped ${path}: ${error instanceof Error ? error.message : String(error)}`;
      warnings.push(warning);
      ctx.stderr.write(warning + "\n");
    }
  }
  if (!reports.length) throw new CommandError("No valid --from reports");
  const data = learnRouting(
    reports.flatMap((report) => report.observations),
    { tolerance, minSamples, config: loadRoutingConfig(ctx.cwd) },
  );
  data.warnings = [
    ...new Set([...warnings, ...reports.flatMap((report) => report.warnings)]),
  ];
  const evidence = { ...data, configHash: configHash(data.config) };
  if (!values["dry-run"]) {
    const boundary = new WorkspaceBoundary(ctx.cwd);
    // Resolve every path before any mutation; redirected storage is refused.
    const configPath = boundary.resolveStorage(
      join(".agenthead", "routing.json"),
    );
    const evidencePath = boundary.resolveStorage(learningFile);
    const backupPath = boundary.resolveStorage(
      join(".agenthead", "routing.json.bak"),
    );
    mkdirSync(dirname(configPath), { recursive: true });
    writeJson(evidencePath, evidence);
    if (existsSync(configPath)) copyFileSync(configPath, backupPath);
    writeJson(configPath, data.config);
  }
  emit(
    ctx,
    values.json,
    { ...evidence, dryRun: !!values["dry-run"] },
    [
      learningTable(data),
      `Tolerance: ${tolerance}; minimum samples: ${minSamples}. Independent verification remains mandatory.`,
      ...data.warnings,
      values["dry-run"]
        ? "Dry run; no files written."
        : "Wrote suggested .agenthead/routing.json and routing-learning.json evidence.",
    ].join("\n"),
  );
}

export function readLearning(
  cwd: string,
  config: RoutingConfig,
): (RoutingLearning & { current: boolean }) | undefined {
  const path = new WorkspaceBoundary(cwd).resolveStorage(learningFile);
  let data: RoutingLearning & { configHash: string };
  try {
    data = JSON.parse(readFileSync(path, "utf8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  if (!Array.isArray(data.rows) || typeof data.configHash !== "string")
    throw new TypeError("Invalid routing-learning.json evidence");
  return { ...data, current: data.configHash === configHash(config) };
}
