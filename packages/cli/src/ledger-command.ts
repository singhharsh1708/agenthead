import { readFileSync } from "node:fs";
import {
  WorkspaceBoundary,
  type LedgerEntry,
  type LedgerInput,
  type LedgerKind,
  type LedgerProvenance,
  type TaskStatus,
} from "@agenthead/core";
import { decodeText, readStdin, statOrUndefined } from "./commands.js";
import {
  CommandError,
  UsageError,
  emit,
  openStore,
  parse,
  type Context,
} from "./context.js";

const kinds = [
  "fact",
  "inference",
  "change",
  "check",
  "claim",
] as const satisfies readonly LedgerKind[];
const provenances = [
  "observed",
  "inferred",
  "executed",
  "reported",
  "imported",
] as const satisfies readonly LedgerProvenance[];

const addOptions = {
  task: { type: "string" },
  provenance: { type: "string" },
  "produced-by": { type: "string" },
  text: { type: "string" },
  check: { type: "string", multiple: true },
  "diff-file": { type: "string" },
  "diff-hash": { type: "string" },
  handle: { type: "string" },
  command: { type: "string" },
  "exit-code": { type: "string" },
  "output-file": { type: "string" },
  "output-hash": { type: "string" },
} as const;

// Each kind accepts its own options only, so a misplaced one is an error
// rather than something silently dropped.
const common = ["task", "provenance", "produced-by", "text"];
const kindOptions: Record<LedgerKind, readonly string[]> = {
  fact: common,
  inference: common,
  claim: [...common, "check"],
  change: [...common, "diff-file", "diff-hash", "handle"],
  check: [
    ...common,
    "command",
    "exit-code",
    "output-file",
    "output-hash",
    "handle",
  ],
};

type AddValues = ReturnType<typeof parseAdd>["values"];

function parseAdd(args: string[]) {
  return parse(args, addOptions);
}

function taskOption(task: string | undefined, usage: string): string {
  if (!task?.trim()) throw new UsageError(`--task <id> is required: ${usage}`);
  return task;
}

/** A file inside the project, or stdin for "-". */
async function readTarget(ctx: Context, target: string): Promise<Buffer> {
  if (target === "-") {
    if (ctx.stdin.isTTY) {
      throw new UsageError("Nothing to read: pipe input in, or pass a file");
    }
    return readStdin(ctx);
  }
  const { absolutePath } = new WorkspaceBoundary(ctx.cwd).resolveSource(target);
  const stats = statOrUndefined(absolutePath);
  if (!stats) throw new CommandError(`File not found: ${target}`);
  if (stats.isDirectory()) {
    throw new CommandError(`${target} is a directory; pass a file`);
  }
  return readFileSync(absolutePath);
}

function parseId(value: string): number {
  if (!/^[1-9]\d*$/.test(value)) {
    throw new UsageError("--check must be a ledger entry number");
  }
  return Number(value);
}

async function buildInput(
  kind: LedgerKind,
  values: AddValues,
  ctx: Context,
): Promise<LedgerInput> {
  const allowed = new Set(kindOptions[kind]);
  for (const option of Object.keys(addOptions)) {
    if (
      values[option as keyof AddValues] !== undefined &&
      !allowed.has(option)
    ) {
      throw new UsageError(`--${option} does not apply to a ${kind} entry`);
    }
  }
  const provenance = values.provenance;
  if (
    provenance !== undefined &&
    !(provenances as readonly string[]).includes(provenance)
  ) {
    throw new UsageError(
      `Unknown --provenance ${JSON.stringify(provenance)}; expected one of ${provenances.join(", ")}`,
    );
  }
  const base = {
    task_id: taskOption(values.task, "agenthead ledger add <kind> --task <id>"),
    provenance: provenance as LedgerProvenance | undefined,
    produced_by: values["produced-by"] ?? "agenthead-cli",
  };
  const { text } = values;
  switch (kind) {
    case "fact":
    case "inference":
      if (text === undefined) throw new UsageError("--text is required");
      return { ...base, kind, text };
    case "claim":
      if (text === undefined) throw new UsageError("--text is required");
      return { ...base, kind, text, check_ids: values.check?.map(parseId) };
    case "change": {
      const file = values["diff-file"];
      if (file !== undefined) {
        if (values["diff-hash"] !== undefined || values.handle !== undefined) {
          throw new UsageError(
            "Give --diff-file, or --diff-hash with --handle, not both",
          );
        }
        const diff = decodeText(await readTarget(ctx, file), file);
        return { ...base, kind, text, diff };
      }
      if (values["diff-hash"] === undefined) {
        throw new UsageError(
          "A change needs --diff-file <path|->, or --diff-hash with --handle",
        );
      }
      return {
        ...base,
        kind,
        text,
        diff_hash: values["diff-hash"],
        evidence_handle: values.handle,
      };
    }
    case "check": {
      if (values.command === undefined) {
        throw new UsageError("--command is required");
      }
      const code = values["exit-code"];
      if (code === undefined || !/^-?\d+$/.test(code)) {
        throw new UsageError("--exit-code <integer> is required");
      }
      const check = {
        ...base,
        kind,
        text,
        command: values.command,
        exit_code: Number(code),
        evidence_handle: values.handle,
      } as const;
      const file = values["output-file"];
      if (file !== undefined) {
        if (values["output-hash"] !== undefined) {
          throw new UsageError("Give --output-file or --output-hash, not both");
        }
        return { ...check, output: await readTarget(ctx, file) };
      }
      if (values["output-hash"] === undefined) {
        throw new UsageError(
          "A check needs --output-file <path|->, or --output-hash",
        );
      }
      return { ...check, output_hash: values["output-hash"] };
    }
  }
}

function describeEntry(entry: LedgerEntry): string {
  const head = `#${entry.id} ${entry.kind} (${entry.provenance})`;
  switch (entry.kind) {
    case "check":
      return `${head} ${entry.command} exited ${entry.exit_code}, output ${entry.output_hash!.slice(0, 12)}${entry.execution ? `; check_id ${entry.execution.check_id}${entry.execution.rejection ? `; ${entry.execution.rejection}` : ""}` : ""}`;
    case "change": {
      const note = entry.text === null ? "" : ` ${entry.text}`;
      return `${head}${note} diff ${entry.diff_hash!.slice(0, 12)}`;
    }
    case "claim": {
      const checks = entry.check_ids.length
        ? ` [checks ${entry.check_ids.map((id) => `#${id}`).join(", ")}]`
        : " [no check]";
      return `${head} ${entry.text}${checks}`;
    }
    default:
      return `${head} ${entry.text}`;
  }
}

function describeStatus(status: TaskStatus): string {
  const lines = [
    `Task ${status.task_id}: ${status.verified ? "VERIFIED" : "NOT VERIFIED"}`,
    ...status.reasons.map((reason) => `  ${reason}`),
  ];
  if (status.checks.length > 0) {
    lines.push("Checks since the last change:");
    for (const check of status.checks) {
      lines.push(
        `  ${check.passed ? "pass" : "FAIL"} #${check.id} ${check.command} (exit ${check.exit_code})`,
      );
    }
  }
  if (status.unverified_claims.length > 0) {
    lines.push("Unverified claims:");
    for (const claim of status.unverified_claims) {
      lines.push(`  #${claim.id} ${claim.text}`);
    }
  }
  return lines.join("\n");
}

async function add(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parseAdd(args);
  const [kind, ...extra] = positionals;
  if (kind === undefined || extra.length > 0) {
    throw new UsageError(
      `agenthead ledger add takes one kind: ${kinds.join(", ")}`,
    );
  }
  if (!(kinds as readonly string[]).includes(kind)) {
    throw new UsageError(
      `Unknown ledger kind ${JSON.stringify(kind)}; expected one of ${kinds.join(", ")}`,
    );
  }
  const input = await buildInput(kind as LedgerKind, values, ctx);
  const store = openStore(ctx);
  try {
    const entry = store.ledgerAdd(input);
    emit(
      ctx,
      values.json,
      entry,
      `Recorded ${describeEntry(entry)}` +
        (entry.evidence_handle
          ? `\nRecover with: agenthead recover ${entry.evidence_handle}`
          : ""),
    );
  } finally {
    store.close();
  }
}

async function show(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, { task: { type: "string" } });
  if (positionals.length > 0) {
    throw new UsageError("agenthead ledger show takes no arguments");
  }
  const task = taskOption(values.task, "agenthead ledger show --task <id>");
  const store = openStore(ctx);
  try {
    const entries = store.ledgerEntries(task);
    emit(
      ctx,
      values.json,
      entries,
      entries.length === 0
        ? `No ledger entries for task ${task}.`
        : entries.map(describeEntry).join("\n"),
    );
  } finally {
    store.close();
  }
}

async function status(args: string[], ctx: Context): Promise<void> {
  const { values, positionals } = parse(args, {
    task: { type: "string" },
    require: { type: "boolean" },
    "require-executed": { type: "boolean" },
  });
  if (positionals.length > 0) {
    throw new UsageError("agenthead ledger status takes no arguments");
  }
  const task = taskOption(values.task, "agenthead ledger status --task <id>");
  const store = openStore(ctx);
  try {
    // --require-executed counts only checks the conductor ran itself (they
    // carry executor metadata); a check recorded with `ledger add` does not.
    const strict = values["require-executed"] === true;
    const result = store.taskStatus(
      task,
      strict ? { requireExecutor: true } : undefined,
    );
    emit(ctx, values.json, result, describeStatus(result));
    // Status reports and exits 0 by default; --require and --require-executed
    // make it a gate.
    if ((values.require || strict) && !result.verified) {
      throw new CommandError(
        `Task ${result.task_id} is not verified${strict ? " by executor-run checks" : ""}`,
      );
    }
  } finally {
    store.close();
  }
}

const subcommands = { add, show, status };

export async function ledger(args: string[], ctx: Context): Promise<void> {
  const [name, ...rest] = args;
  if (name === undefined || name.startsWith("-")) {
    throw new UsageError("Missing ledger subcommand: add, show or status");
  }
  if (!Object.hasOwn(subcommands, name)) {
    throw new UsageError(
      `Unknown ledger subcommand ${JSON.stringify(name)}; expected add, show or status`,
    );
  }
  await subcommands[name as keyof typeof subcommands](rest, ctx);
}
