import {
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { fakeAgent } from "./fake.js";
import { examplePricing, parsePricingTable } from "./pricing.js";
import { buildReport, renderMarkdown } from "./report.js";
import { runTasks, type RunConfig } from "./runner.js";
import { loadTasks } from "./tasks.js";

const help = `Usage: cortex-bench run --tasks <dir> [options]

  --agent fake                         Run the local dry-run agent (default)
  --repeats <count>                    Attempts per task (default 1)
  --model <name>                       Model key in the pricing table (default fake)
  --pricing <file>                     JSON rates in USD per million tokens
  --budget <usd>                       Maximum spend per attempt (default 1)
  --permissions read-only|workspace-write   Agent access (default workspace-write)
  --out <file>                         JSON report path (default report.json)

The Markdown table is written to stdout.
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

export async function runCli(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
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

  const config: RunConfig = {
    agent: values.agent,
    model: values.model,
    budget: values.budget.trim() ? Number(values.budget) : NaN,
    permissions: values.permissions,
    repeats: Number(values.repeats),
    rates,
  };
  const tasks = await loadTasks(values.tasks);
  const report = buildReport(config, await runTasks(tasks, fakeAgent, config));
  await writeJsonReport(values.out, JSON.stringify(report, null, 2) + "\n");
  process.stdout.write(renderMarkdown(report));
}
