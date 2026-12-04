import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { constants } from "node:os";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fakeAgent } from "./fake.js";
import { examplePricing, parsePricingTable } from "./pricing.js";
import { buildReport, renderMarkdown, serializeReport } from "./report.js";
import { cleanupActive, runTasks, type RunConfig } from "./runner.js";
import { DEFAULT_CHECK_TIMEOUT_MS, loadTasks } from "./tasks.js";

const help = `Usage: cortex-bench run --tasks <dir> [options]

  --agent fake                         Run the local dry-run agent (default)
  --repeats <count>                    Attempts per task (default 1)
  --model <name>                       Model key in the pricing table (default fake)
  --pricing <file>                     JSON rates in USD per million tokens
  --budget <usd>                       Maximum spend per attempt (default 1)
  --permissions read-only|workspace-write   Agent access (default workspace-write)
  --check-timeout <seconds>            Kill a check after this long (default 60; task.json
                                       can set its own checkTimeout)
  --context-budget <tokens>            Cortex evidence token budget (default 4000)
  --fake-recover                       Let the fake recover files its task names
                                       when Cortex shows a view or omits them
  --out <file>                         JSON report path (default report.json)

Each task/repeat runs baseline (raw context) and cortex (core buildPack).
The side-by-side Markdown table is written to stdout.
`;

async function writeJsonReport(path: string, json: string): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, ".cortex-bench-"));
  try {
    const file = join(staging, "report.json");
    await writeFile(file, json);
    await rename(file, path);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

const numericFlags = new Set([
  "--budget",
  "--repeats",
  "--check-timeout",
  "--context-budget",
]);

/**
 * parseArgs reads "--budget -1" as two options. Join a negative number to its
 * flag so the harness's own validation can reject it with a clear message.
 */
function joinNegativeNumbers(args: string[]): string[] {
  const joined: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    const next = args[i + 1];
    if (numericFlags.has(arg) && next !== undefined && /^-[\d.]/.test(next)) {
      joined.push(`${arg}=${next}`);
      i++;
    } else {
      joined.push(arg);
    }
  }
  return joined;
}

export async function runCli(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args: joinNegativeNumbers(args),
    allowPositionals: true,
    options: {
      help: { type: "boolean", short: "h" },
      tasks: { type: "string" },
      agent: { type: "string", default: "fake" },
      repeats: { type: "string", default: "1" },
      model: { type: "string", default: "fake" },
      pricing: { type: "string" },
      budget: { type: "string", default: "1" },
      permissions: { type: "string", default: "workspace-write" },
      "check-timeout": { type: "string" },
      "context-budget": { type: "string", default: "4000" },
      "fake-recover": { type: "boolean", default: false },
      out: { type: "string", default: "report.json" },
    },
  });
  if (values.help) {
    process.stdout.write(help);
    return;
  }
  if (positionals.length !== 1 || positionals[0] !== "run" || !values.tasks) {
    throw new Error("Expected 'run --tasks <dir>'. See --help for options.");
  }
  if (values.agent !== "fake") {
    throw new Error(`Unknown agent '${values.agent}'. Available agent: fake.`);
  }
  if (
    values.permissions !== "read-only" &&
    values.permissions !== "workspace-write"
  ) {
    throw new Error("--permissions must be read-only or workspace-write");
  }
  const pricing =
    values.pricing === undefined
      ? examplePricing
      : parsePricingTable(JSON.parse(await readFile(values.pricing, "utf8")));
  const rates = pricing[values.model];
  if (!rates) {
    throw new Error(`Missing pricing for model '${values.model}'`);
  }

  const checkTimeoutSeconds =
    values["check-timeout"] === undefined
      ? undefined
      : Number(values["check-timeout"]);
  if (
    checkTimeoutSeconds !== undefined &&
    (!Number.isFinite(checkTimeoutSeconds) || checkTimeoutSeconds <= 0)
  ) {
    throw new Error("Check timeout must be a positive number of seconds");
  }

  const config: RunConfig = {
    agent: values.agent,
    model: values.model,
    budget: values.budget.trim() ? Number(values.budget) : NaN,
    permissions: values.permissions,
    repeats: Number(values.repeats),
    rates,
    contextBudget: values["context-budget"].trim()
      ? Number(values["context-budget"])
      : NaN,
    fakeRecover: values["fake-recover"],
    checkTimeoutMs:
      checkTimeoutSeconds === undefined
        ? DEFAULT_CHECK_TIMEOUT_MS
        : checkTimeoutSeconds * 1000,
  };
  const tasks = await loadTasks(values.tasks);
  // Ctrl-C or a kill must not leave temp workspaces or check processes behind.
  const signals = ["SIGINT", "SIGTERM"] as const;
  const handlers = signals.map((signal) => {
    const handler = () => {
      cleanupActive();
      process.exit(128 + constants.signals[signal]);
    };
    process.once(signal, handler);
    return handler;
  });
  let report;
  try {
    report = buildReport(config, await runTasks(tasks, fakeAgent, config));
  } finally {
    signals.forEach((signal, i) => process.off(signal, handlers[i]!));
  }
  await writeJsonReport(values.out, serializeReport(report));
  process.stdout.write(renderMarkdown(report));
}
