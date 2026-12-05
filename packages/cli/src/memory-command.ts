import {
  UnknownRecordError,
  decisionStatuses,
  taskStates,
  type Decision,
  type EvidenceStore,
  type StaleLink,
  type Task,
} from "@singhharsh1708/cortex-core";
import { UsageError, emit, openStore, parse, type Context } from "./context.js";

const listedDecisionStatuses = [...decisionStatuses, "superseded"] as const;

function choice<T extends string>(
  option: string,
  value: string | undefined,
  allowed: readonly T[],
): T | undefined {
  if (value !== undefined && !(allowed as readonly string[]).includes(value)) {
    throw new UsageError(
      `Unknown ${option} ${JSON.stringify(value)}; expected one of ${allowed.join(", ")}`,
    );
  }
  return value as T | undefined;
}

function oneTitle(positionals: string[], command: string): string {
  const [value, ...extra] = positionals;
  if (value === undefined || extra.length > 0 || !value.trim()) {
    throw new UsageError(`cortex ${command} takes one quoted title`);
  }
  return value;
}

function oneId(positionals: string[], kind: "decision" | "task"): string {
  const [value, ...extra] = positionals;
  const example = kind === "decision" ? "D1" : "T1";
  if (value === undefined || extra.length > 0) {
    throw new UsageError(`Give one ${kind} id, such as ${example}`);
  }
  checkId(value, kind);
  return value;
}

function checkId(value: string, kind: "decision" | "task"): void {
  const prefix = kind === "decision" ? "D" : "T";
  // At most 15 digits, as in core, so a longer id is a usage error here.
  if (!new RegExp(`^${prefix}[1-9]\\d{0,14}$`, "i").test(value)) {
    throw new UsageError(
      `Invalid ${kind} id ${JSON.stringify(value)}; expected an id such as ${prefix}1`,
    );
  }
}

function noArguments(positionals: string[], command: string): void {
  if (positionals.length > 0) {
    throw new UsageError(`cortex ${command} takes no arguments`);
  }
}

function withStore(ctx: Context, body: (store: EvidenceStore) => void): void {
  const store = openStore(ctx);
  try {
    body(store);
  } finally {
    store.close();
  }
}

function decisionLine(decision: Decision): string {
  return `${decision.id} [${decision.status}] ${decision.title}`;
}

function describeDecision(decision: Decision): string {
  const lines = [decisionLine(decision)];
  if (decision.supersedes) lines.push(`Supersedes: ${decision.supersedes}`);
  if (decision.superseded_by) {
    lines.push(`Superseded by: ${decision.superseded_by}`);
  }
  if (decision.links.length > 0) {
    lines.push(`Links: ${decision.links.join(", ")}`);
  }
  lines.push(`Recorded: ${decision.created_at}`);
  if (decision.body) lines.push("", decision.body);
  return lines.join("\n");
}

function taskLine(task: Task): string {
  return `${task.id} [${task.status}] ${task.title}`;
}

/** A task and its details; notes are indented so tasks in a list stay apart. */
function describeTask(task: Task): string {
  const lines = [taskLine(task)];
  if (task.links.length > 0) lines.push(`  Links: ${task.links.join(", ")}`);
  lines.push(`  Updated: ${task.updated_at}`);
  if (task.notes) {
    for (const line of task.notes.split("\n")) lines.push(`  ${line}`);
  }
  return lines.join("\n");
}

function decisionAdd(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {
    body: { type: "string" },
    status: { type: "string" },
    supersedes: { type: "string" },
    link: { type: "string", multiple: true },
  });
  const text = oneTitle(positionals, "decision add");
  const status = choice("--status", values.status, decisionStatuses);
  if (values.supersedes !== undefined) checkId(values.supersedes, "decision");
  withStore(ctx, (store) => {
    const decision = store.memory.addDecision({
      title: text,
      body: values.body,
      status,
      supersedes: values.supersedes,
      links: values.link,
    });
    emit(
      ctx,
      values.json,
      decision,
      `Recorded ${decisionLine(decision)}` +
        (decision.supersedes ? `\nSupersedes: ${decision.supersedes}` : ""),
    );
  });
}

function decisionList(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, { status: { type: "string" } });
  noArguments(positionals, "decision list");
  const status = choice("--status", values.status, listedDecisionStatuses);
  withStore(ctx, (store) => {
    const decisions = store.memory.listDecisions({ status });
    emit(
      ctx,
      values.json,
      decisions,
      decisions.length > 0
        ? decisions.map(decisionLine).join("\n")
        : "No decisions recorded.",
    );
  });
}

function decisionShow(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {});
  const wanted = oneId(positionals, "decision");
  withStore(ctx, (store) => {
    const decision = store.memory.getDecision(wanted);
    if (!decision) {
      throw new UnknownRecordError("decision", wanted.toUpperCase());
    }
    emit(ctx, values.json, decision, describeDecision(decision));
  });
}

function taskAdd(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {
    notes: { type: "string" },
    status: { type: "string" },
    link: { type: "string", multiple: true },
  });
  const text = oneTitle(positionals, "task add");
  const status = choice("--status", values.status, taskStates);
  withStore(ctx, (store) => {
    const task = store.memory.addTask({
      title: text,
      status,
      notes: values.notes,
      links: values.link,
    });
    emit(ctx, values.json, task, `Added ${describeTask(task)}`);
  });
}

function taskList(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, { status: { type: "string" } });
  noArguments(positionals, "task list");
  const status = choice("--status", values.status, taskStates);
  withStore(ctx, (store) => {
    const tasks = store.memory.listTasks({ status });
    emit(
      ctx,
      values.json,
      tasks,
      tasks.length > 0
        ? tasks.map(describeTask).join("\n\n")
        : "No tasks recorded.",
    );
  });
}

function taskUpdate(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {
    title: { type: "string" },
    status: { type: "string" },
    notes: { type: "string" },
    link: { type: "string", multiple: true },
  });
  const wanted = oneId(positionals, "task");
  const status = choice("--status", values.status, taskStates);
  const { title, notes, link } = values;
  if ([title, status, notes, link].every((value) => value === undefined)) {
    throw new UsageError(
      "Nothing to update: give --title, --status, --notes or --link",
    );
  }
  withStore(ctx, (store) => {
    const task = store.memory.updateTask(wanted, {
      title,
      status,
      notes,
      links: link,
    });
    emit(ctx, values.json, task, `Updated ${describeTask(task)}`);
  });
}

function linksCiting(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {});
  const [evidence, ...extra] = positionals;
  if (evidence === undefined || evidence === "" || extra.length > 0) {
    throw new UsageError("Give one evidence id");
  }
  withStore(ctx, (store) => {
    const { decisions, tasks } = store.memory.citing(evidence);
    const lines = [...decisions.map(decisionLine), ...tasks.map(taskLine)];
    emit(
      ctx,
      values.json,
      { decisions, tasks },
      lines.length > 0
        ? lines.join("\n")
        : "No decision or task links to this evidence.",
    );
  });
}

function staleLine(link: StaleLink): string {
  return `${link.record} -> ${link.evidence} [${link.reason}]`;
}

function linksStale(args: string[], ctx: Context): void {
  const { values, positionals } = parse(args, {});
  noArguments(positionals, "links stale");
  withStore(ctx, (store) => {
    const stale = store.memory.staleLinks();
    emit(
      ctx,
      values.json,
      stale,
      stale.length > 0
        ? stale.map(staleLine).join("\n")
        : "No links to stale or missing evidence.",
    );
  });
}

type Subcommands = Record<string, (args: string[], ctx: Context) => void>;

function dispatch(
  group: string,
  subcommands: Subcommands,
  args: string[],
  ctx: Context,
): void {
  const [name, ...rest] = args;
  const names = Object.keys(subcommands).join(", ");
  if (name === undefined || name.startsWith("-")) {
    throw new UsageError(`Missing ${group} subcommand: ${names}`);
  }
  if (!Object.hasOwn(subcommands, name)) {
    throw new UsageError(
      `Unknown ${group} subcommand ${JSON.stringify(name)}; expected ${names}`,
    );
  }
  subcommands[name]!(rest, ctx);
}

const decisionSubcommands = {
  add: decisionAdd,
  list: decisionList,
  show: decisionShow,
};
const taskSubcommands = { add: taskAdd, list: taskList, update: taskUpdate };
const linksSubcommands = { citing: linksCiting, stale: linksStale };

export async function decision(args: string[], ctx: Context): Promise<void> {
  dispatch("decision", decisionSubcommands, args, ctx);
}

export async function task(args: string[], ctx: Context): Promise<void> {
  dispatch("task", taskSubcommands, args, ctx);
}

export async function links(args: string[], ctx: Context): Promise<void> {
  dispatch("links", linksSubcommands, args, ctx);
}
