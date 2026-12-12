import type Database from "better-sqlite3";
import { sha256, type BlobArchive } from "./blobs.js";
import type { SecretFilter } from "./secret-filter.js";

export type LedgerKind = "fact" | "inference" | "change" | "check" | "claim";
export type LedgerProvenance =
  "observed" | "inferred" | "executed" | "reported" | "imported";

/** Metadata captured by a check executor, never parsed from reviewer text. */
export interface CheckExecution {
  check_id: string;
  argv: readonly string[];
  cwd: string;
  treeRoot?: string;
  durationMs?: number;
  treeDigest: string;
  /** Observational only: checks may write files in their disposable copy. */
  afterDigest: string;
  exitCode?: number | null;
  signal: string | null;
  timedOut: boolean;
  stdoutHash: string;
  stderrHash: string;
  outputTruncated: boolean;
  countSource: "runner" | "exit_code";
  collected?: number;
  skipped?: number;
  /** Why this execution did not satisfy the required-check gate. */
  rejection?: string;
}

interface LedgerBase {
  task_id: string;
  provenance?: LedgerProvenance;
  produced_by?: string;
}

/**
 * What goes in. A fact is read from source, an inference is the model's own
 * conclusion, a change records a diff, a check records a command that was run,
 * and a claim is something stated but not yet proven. Omitted provenance is
 * `observed` for facts and changes, `executed` for checks and `inferred` for
 * the rest. Agent-reported checks use `reported`, which cannot verify anything.
 * Only an `executed` check can verify anything; one with executor metadata
 * must also satisfy it (no rejection, timeout, signal or empty suite).
 * Executor metadata is never part of an input: `add` has no field for it and
 * ignores one a JavaScript caller passes. Only `recordExecutedCheck`, which the
 * conductor calls with the result of a command it ran, stores it.
 */
export type LedgerInput = LedgerBase &
  (
    | { kind: "fact" | "inference"; text: string }
    | { kind: "claim"; text: string; check_ids?: readonly number[] }
    | {
        kind: "change";
        text?: string;
        /** The diff, stored inline. */
        diff?: string;
        /** Or the hash of a diff archived elsewhere, with the handle to recover it. */
        diff_hash?: string;
        evidence_handle?: string;
      }
    | {
        kind: "check";
        text?: string;
        command: string;
        exit_code: number;
        /** The output. It is archived (filtered) and its hash recorded. */
        output?: string | Uint8Array;
        /** Or the hash of output archived elsewhere. */
        output_hash?: string;
        evidence_handle?: string;
      }
  );

export interface LedgerEntry {
  id: number;
  task_id: string;
  kind: LedgerKind;
  provenance: LedgerProvenance;
  produced_by: string;
  created_at: string;
  text: string | null;
  command: string | null;
  exit_code: number | null;
  output_hash: string | null;
  diff: string | null;
  diff_hash: string | null;
  evidence_handle: string | null;
  /** Checks a claim is linked to. Empty for every other kind. */
  check_ids: number[];
  execution?: CheckExecution;
}

/** Options for deciding whether a task is verified. */
export interface StatusOptions {
  /**
   * Count only executed checks that carry executor metadata. A check recorded
   * by a caller (the CLI default, an MCP tool, an in-process runner) has none,
   * so it is ignored: only a run the conductor itself executed can verify.
   */
  requireExecutor?: boolean;
}

export interface TaskCheck {
  id: number;
  command: string;
  exit_code: number;
  passed: boolean;
}

export interface TaskStatus {
  task_id: string;
  verified: boolean;
  /** Why the task is not verified. Empty when it is. */
  reasons: string[];
  changes: number;
  /** The newest executed result for each command, from after the last change. */
  checks: TaskCheck[];
  /** Claims with no linked check that currently passes. */
  unverified_claims: LedgerEntry[];
}

const digest = /^[a-f0-9]{64}$/;
const handlePattern = /^sha256:([a-f0-9]{64}):(0|[1-9]\d*):(0|[1-9]\d*)$/;

const provenances: readonly LedgerProvenance[] = [
  "observed",
  "inferred",
  "executed",
  "reported",
  "imported",
];

const defaultProvenance: Record<LedgerKind, LedgerProvenance> = {
  fact: "observed",
  inference: "inferred",
  change: "observed",
  check: "executed",
  claim: "inferred",
};

const columns = `id, task_id, kind, provenance, produced_by, created_at, text,
                 command, exit_code, output_hash, diff, diff_hash, evidence_handle, execution_json`;

type LedgerRow = Omit<LedgerEntry, "check_ids" | "execution"> & {
  execution_json: string | null;
};

function need<T>(value: T | undefined, what: string, kind: LedgerKind): T {
  if (value === undefined || value === "")
    throw new TypeError(`A ${kind} entry needs ${what}`);
  return value;
}

function refuse(input: object, fields: string[], kind: LedgerKind): void {
  for (const field of fields) {
    if ((input as Record<string, unknown>)[field] !== undefined)
      throw new TypeError(`A ${kind} entry cannot have ${field}`);
  }
}

/** A handle must name the same bytes as the hash recorded beside it. */
function checkHandle(handle: string, hash: string): void {
  const match = handlePattern.exec(handle);
  if (!match) throw new TypeError("Invalid recovery handle");
  if (match[1] !== hash)
    throw new TypeError("evidence_handle does not match the recorded hash");
}

function checkDigest(hash: string, field: string): void {
  if (!digest.test(hash))
    throw new TypeError(`${field} must be a lowercase SHA-256 hex digest`);
}

// Test runners whose summary the executor must find: an exit code alone does
// not show that any test ran.
const runnerCommand =
  /(?:^|[/\\])(?:pytest|vitest|jest)(?:\.cmd|\.exe|\.[cm]?js|\.py)?$/;

function usesKnownRunner(argv: readonly string[]): boolean {
  return argv.some(
    (part, index) =>
      runnerCommand.test(part) ||
      (/(?:^|[/\\])cargo(?:\.exe)?$/.test(part) &&
        argv[index + 1] === "test") ||
      (/(?:^|[/\\])go(?:\.exe)?$/.test(part) &&
        argv[index + 1] === "test" &&
        argv.includes("-v")),
  );
}

/**
 * Why an executor-run check does not count as having passed, or undefined if
 * it does. This is the one place these rules live: the conductor's required
 * check gate (`requiredCheckFailure`) and `statusOf` both call it, so they
 * cannot disagree. Applicability rules that need the submitted tree (argv,
 * cwd, digest) stay with the executor. Anything that is not a runner-supplied
 * count is treated as an exit code only, so a record that lacks `countSource`
 * fails closed.
 */
export function executionFailure(
  execution: Pick<
    CheckExecution,
    | "argv"
    | "timedOut"
    | "signal"
    | "outputTruncated"
    | "countSource"
    | "collected"
    | "skipped"
  >,
  exitCode: number | null | undefined,
): string | undefined {
  if (execution.timedOut) return "timed out";
  if (execution.signal !== null || exitCode !== 0)
    return "command did not pass";
  const counted = execution.countSource === "runner";
  if (execution.outputTruncated && !counted)
    return "output truncated without test counts";
  if (!counted && usesKnownRunner(execution.argv))
    return "missing test summary";
  if (execution.collected === 0) return "zero tests collected";
  if (
    execution.collected !== undefined &&
    (execution.skipped ?? 0) >= execution.collected
  )
    return "all tests skipped";
  return undefined;
}

/**
 * Whether a task is verified is a pure function of its entries. It is verified
 * when it has a change, and every command that was run after the last change
 * last passed. A later change voids every earlier check, and a failure stands
 * until that same command passes again. A claim is backed only by the latest
 * run of its command since the last change, and only if that run passed.
 * With `requireExecutor`, an executed check without executor metadata is
 * ignored, as if it had not been recorded.
 */
export function statusOf(
  taskId: string,
  entries: LedgerEntry[],
  options: StatusOptions = {},
): TaskStatus {
  const lastChange = entries.findLast((e) => e.kind === "change")?.id ?? 0;
  const executed = entries.filter(
    (e) =>
      e.kind === "check" &&
      e.provenance === "executed" &&
      (!options.requireExecutor || e.execution !== undefined),
  );
  const latest = new Map<string, LedgerEntry>();
  for (const entry of executed) {
    if (entry.id > lastChange) latest.set(entry.command!, entry);
  }
  // Why an executor-run check failed beyond its exit code: the rejection the
  // conductor recorded, or else what the shared rules find in the metadata.
  const why = (e: LedgerEntry): string | undefined => {
    if (!e.execution) return undefined;
    if (e.execution.rejection) return e.execution.rejection;
    const failure = executionFailure(e.execution, e.exit_code);
    return failure === "command did not pass" ? undefined : failure;
  };
  const checks = [...latest.values()].map((e) => ({
    id: e.id,
    command: e.command!,
    exit_code: e.exit_code!,
    // Executor metadata, when a check has it, must also hold up. A check
    // without it (recorded by `ledger add check`, which defaults to executed,
    // or by an in-process runner such as the security scanners) passes on its
    // exit code alone, unless the caller asks for requireExecutor.
    passed:
      e.exit_code === 0 &&
      (e.execution === undefined ||
        (!e.execution.rejection &&
          executionFailure(e.execution, e.exit_code) === undefined)),
  }));
  // A linked check backs a claim only if it is the latest run of its command
  // since the last change and it passed. An older pass, even one that a later
  // pass of the same command has replaced, backs nothing.
  const valid = new Set(checks.filter((c) => c.passed).map((c) => c.id));
  const changes = entries.filter((e) => e.kind === "change").length;
  const reasons: string[] = [];
  if (changes === 0) reasons.push("no change recorded");
  if (checks.length === 0) {
    const what = options.requireExecutor
      ? "executor-run check"
      : "executed check";
    reasons.push(
      changes === 0
        ? `no ${what} recorded`
        : `no ${what} recorded after the last change`,
    );
  }
  for (const check of checks) {
    if (!check.passed)
      reasons.push(
        `check ${JSON.stringify(check.command)} last exited ${check.exit_code}${why(latest.get(check.command)!) ? `; ${why(latest.get(check.command)!)}` : ""}`,
      );
  }
  return {
    task_id: taskId,
    verified: reasons.length === 0,
    reasons,
    changes,
    checks,
    unverified_claims: entries.filter(
      (e) => e.kind === "claim" && !e.check_ids.some((id) => valid.has(id)),
    ),
  };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const invalidExecution = "invalid execution metadata";

/**
 * The stored form of an execution record, or undefined if the value is not
 * one. It is rebuilt from the declared keys only, so nothing else a caller
 * attached (output, handles) is kept, and every string in it is redacted. This
 * works on the values, not on serialized JSON: a secret pattern can swallow a
 * quote or a backslash, and redacting the text would leave invalid JSON.
 */
function readExecution(
  value: unknown,
  filter: SecretFilter,
): CheckExecution | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;
  const v = value as Record<string, unknown>;
  const str = (x: unknown): x is string => typeof x === "string";
  const num = (x: unknown): x is number =>
    typeof x === "number" && Number.isFinite(x);
  const optional = (x: unknown, ok: (y: unknown) => boolean) =>
    x === undefined || ok(x);
  const redact = (x: string) => filter.redact(x);
  if (
    !str(v["check_id"]) ||
    !Array.isArray(v["argv"]) ||
    !v["argv"].every(str) ||
    !str(v["cwd"]) ||
    !str(v["treeDigest"]) ||
    !str(v["afterDigest"]) ||
    !(v["signal"] === null || str(v["signal"])) ||
    typeof v["timedOut"] !== "boolean" ||
    !str(v["stdoutHash"]) ||
    !str(v["stderrHash"]) ||
    typeof v["outputTruncated"] !== "boolean" ||
    !optional(v["countSource"], (x) => x === "runner" || x === "exit_code") ||
    !optional(v["treeRoot"], str) ||
    !optional(v["durationMs"], num) ||
    !optional(v["exitCode"], (x) => x === null || num(x)) ||
    !optional(v["collected"], num) ||
    !optional(v["skipped"], num) ||
    !optional(v["rejection"], str)
  )
    return undefined;
  return {
    check_id: redact(v["check_id"]),
    argv: (v["argv"] as string[]).map(redact),
    cwd: redact(v["cwd"]),
    ...(v["treeRoot"] === undefined
      ? {}
      : { treeRoot: redact(v["treeRoot"] as string) }),
    ...(v["durationMs"] === undefined
      ? {}
      : { durationMs: v["durationMs"] as number }),
    treeDigest: redact(v["treeDigest"]),
    afterDigest: redact(v["afterDigest"]),
    ...(v["exitCode"] === undefined
      ? {}
      : { exitCode: v["exitCode"] as number | null }),
    signal: v["signal"] === null ? null : redact(v["signal"] as string),
    timedOut: v["timedOut"],
    stdoutHash: redact(v["stdoutHash"]),
    stderrHash: redact(v["stderrHash"]),
    outputTruncated: v["outputTruncated"],
    // A record without a source cannot prove any runner counted its tests.
    countSource:
      (v["countSource"] as CheckExecution["countSource"]) ?? "exit_code",
    ...(v["collected"] === undefined
      ? {}
      : { collected: v["collected"] as number }),
    ...(v["skipped"] === undefined ? {} : { skipped: v["skipped"] as number }),
    ...(v["rejection"] === undefined
      ? {}
      : { rejection: redact(v["rejection"] as string) }),
  };
}

/** What a stored value that is not an execution record decodes to: a check that cannot pass. */
function unusableExecution(): CheckExecution {
  return {
    check_id: "",
    argv: [],
    cwd: "",
    treeDigest: "",
    afterDigest: "",
    signal: null,
    timedOut: false,
    stdoutHash: "",
    stderrHash: "",
    outputTruncated: false,
    countSource: "exit_code",
    rejection: invalidExecution,
  };
}

/** The verification ledger: what was found, changed, run and merely claimed, per task. */
export class VerificationLedger {
  constructor(
    private readonly db: Database.Database,
    private readonly filter: SecretFilter,
    private readonly archive: BlobArchive,
  ) {}

  /** Append an entry. It never stores executor metadata; see `recordExecutedCheck`. */
  add(input: LedgerInput): LedgerEntry {
    return this.insert(input);
  }

  /**
   * Append an executed check together with the metadata its executor captured.
   * This is the only way to store that metadata, and it is for the conductor,
   * which has run the command itself. Anything with write access to the
   * project can call it or edit `.agenthead/agenthead.db`; the strict rule
   * detects an agent recording a check through the CLI or MCP, not that.
   */
  recordExecutedCheck(
    input: Omit<Extract<LedgerInput, { kind: "check" }>, "kind" | "provenance">,
    execution: CheckExecution,
  ): LedgerEntry {
    return this.insert(
      { ...input, kind: "check", provenance: "executed" },
      execution,
    );
  }

  private insert(input: LedgerInput, execution?: CheckExecution): LedgerEntry {
    // Callers reach this from JavaScript and JSON: refuse an unknown kind or
    // provenance here, not as a SQLite CHECK failure.
    if (!Object.hasOwn(defaultProvenance, input.kind))
      throw new TypeError(
        `Unknown ledger kind ${JSON.stringify(this.filter.redact(String(input.kind)))}; expected one of ${Object.keys(defaultProvenance).join(", ")}`,
      );
    const kind = input.kind;
    if (
      input.provenance !== undefined &&
      !provenances.includes(input.provenance)
    )
      throw new TypeError(
        `Unknown ledger provenance ${JSON.stringify(this.filter.redact(String(input.provenance)))}; expected one of ${provenances.join(", ")}`,
      );
    const provenance = input.provenance ?? defaultProvenance[kind];
    // Everything below is validated and filtered before anything is archived.
    const row = {
      task_id: this.filter.redact(need(input.task_id, "task_id", kind)),
      kind,
      provenance,
      produced_by: this.filter.redact(input.produced_by ?? "unknown"),
      created_at: new Date().toISOString(),
      text: null as string | null,
      command: null as string | null,
      exit_code: null as number | null,
      output_hash: null as string | null,
      diff: null as string | null,
      diff_hash: null as string | null,
      evidence_handle: null as string | null,
      execution_json: null as string | null,
    };
    if (execution !== undefined) {
      const stored = readExecution(execution, this.filter);
      if (!stored) throw new TypeError("Invalid execution metadata");
      row.execution_json = JSON.stringify(stored);
    }
    let linked: readonly number[] = [];
    let output: Uint8Array | undefined;
    switch (input.kind) {
      case "fact":
      case "inference":
      case "claim":
        row.text = this.filter.redact(need(input.text, "text", kind));
        if (input.kind === "claim") linked = input.check_ids ?? [];
        else refuse(input, ["check_ids"], kind);
        refuse(
          input,
          [
            "command",
            "exit_code",
            "output",
            "output_hash",
            "diff",
            "diff_hash",
            "evidence_handle",
          ],
          kind,
        );
        break;
      case "change": {
        refuse(
          input,
          ["command", "exit_code", "output", "output_hash", "check_ids"],
          kind,
        );
        row.text =
          input.text === undefined ? null : this.filter.redact(input.text);
        if (input.diff !== undefined) {
          if (input.diff_hash !== undefined)
            throw new TypeError("Give a diff or a diff_hash, not both");
          // An inline diff is its own evidence; a handle would be dropped.
          if (input.evidence_handle !== undefined)
            throw new TypeError(
              "A change with an inline diff cannot have an evidence_handle; give a diff_hash with it instead",
            );
          row.diff = this.filter.redact(need(input.diff, "a diff", kind));
          row.diff_hash = sha256(row.diff);
        } else {
          row.diff_hash = need(input.diff_hash, "a diff or a diff_hash", kind);
          checkDigest(row.diff_hash, "diff_hash");
          row.evidence_handle = need(
            input.evidence_handle,
            "an evidence_handle to go with its diff_hash",
            kind,
          );
        }
        break;
      }
      case "check":
        refuse(input, ["diff", "diff_hash", "check_ids"], kind);
        row.text =
          input.text === undefined ? null : this.filter.redact(input.text);
        row.command = this.filter.redact(
          need(input.command, "a command", kind),
        );
        if (!Number.isSafeInteger(input.exit_code))
          throw new TypeError("exit_code must be an integer");
        row.exit_code = input.exit_code;
        if (input.output !== undefined) {
          if (input.output_hash !== undefined)
            throw new TypeError("Give output or an output_hash, not both");
          output =
            typeof input.output === "string"
              ? Buffer.from(input.output, "utf8")
              : input.output;
        } else {
          row.output_hash = need(
            input.output_hash,
            "output or an output_hash",
            kind,
          );
          checkDigest(row.output_hash, "output_hash");
        }
        row.evidence_handle = input.evidence_handle ?? null;
        break;
    }
    if (row.evidence_handle !== null)
      row.evidence_handle = this.filter.redact(row.evidence_handle);
    if (row.evidence_handle !== null && row.output_hash !== null)
      checkHandle(row.evidence_handle, row.output_hash);
    if (row.evidence_handle !== null && row.diff_hash !== null)
      checkHandle(row.evidence_handle, row.diff_hash);
    if (output !== undefined) {
      const { hash, bytes } = this.archive.put(output);
      row.output_hash = hash;
      row.evidence_handle ??= `sha256:${hash}:0:${bytes.length}`;
      checkHandle(row.evidence_handle, hash);
    }
    return this.db
      .transaction(() => {
        for (const id of linked) this.assertLinkable(row.task_id, id);
        const { lastInsertRowid } = this.db
          .prepare(
            `INSERT INTO ledger (
               task_id, kind, provenance, produced_by, created_at, text, command,
               exit_code, output_hash, diff, diff_hash, evidence_handle, execution_json
             ) VALUES (
               @task_id, @kind, @provenance, @produced_by, @created_at, @text, @command,
               @exit_code, @output_hash, @diff, @diff_hash, @evidence_handle, @execution_json
             )`,
          )
          .run(row);
        const id = Number(lastInsertRowid);
        for (const check of new Set(linked)) this.insertLink(id, check);
        return this.get(id)!;
      })
      .immediate();
  }

  /** Link a claim to a check that was recorded for the same task. */
  link(claimId: number, checkId: number): LedgerEntry {
    return this.db
      .transaction(() => {
        const claim = this.get(claimId);
        if (claim?.kind !== "claim")
          throw new TypeError(`Ledger entry ${claimId} is not a claim`);
        this.assertLinkable(claim.task_id, checkId);
        this.insertLink(claimId, checkId);
        return this.get(claimId)!;
      })
      .immediate();
  }

  private assertLinkable(taskId: string, checkId: number): void {
    const check = this.db
      .prepare<[number], { task_id: string; kind: string }>(
        "SELECT task_id, kind FROM ledger WHERE id = ?",
      )
      .get(checkId);
    if (check?.kind !== "check")
      throw new TypeError(`Ledger entry ${checkId} is not a check`);
    if (check.task_id !== taskId)
      throw new TypeError(
        `Ledger check ${checkId} belongs to a different task`,
      );
  }

  private insertLink(claimId: number, checkId: number): void {
    this.db
      .prepare(
        "INSERT OR IGNORE INTO ledger_claim_checks (claim_id, check_id) VALUES (?, ?)",
      )
      .run(claimId, checkId);
  }

  get(id: number): LedgerEntry | undefined {
    const row = this.db
      .prepare<[number], LedgerRow>(
        `SELECT ${columns} FROM ledger WHERE id = ?`,
      )
      .get(id);
    return row && this.decode(row, this.linksOf([id]));
  }

  /** A task's entries, oldest first. */
  entries(taskId: string): LedgerEntry[] {
    const rows = this.db
      .prepare<[string], LedgerRow>(
        `SELECT ${columns} FROM ledger WHERE task_id = ? ORDER BY id`,
      )
      .all(this.filter.redact(taskId));
    const links = this.linksOf(rows.map((row) => row.id));
    return rows.map((row) => this.decode(row, links));
  }

  status(taskId: string, options?: StatusOptions): TaskStatus {
    return statusOf(this.filter.redact(taskId), this.entries(taskId), options);
  }

  private linksOf(ids: number[]): Map<number, number[]> {
    const links = new Map<number, number[]>();
    const select = this.db.prepare<[number], { check_id: number }>(
      "SELECT check_id FROM ledger_claim_checks WHERE claim_id = ? ORDER BY check_id",
    );
    for (const id of ids)
      links.set(
        id,
        select.all(id).map((r) => r.check_id),
      );
    return links;
  }

  // Filter again on read, so a stricter policy applies to older entries.
  private decode(row: LedgerRow, links: Map<number, number[]>): LedgerEntry {
    const redact = (value: string | null) =>
      value === null ? null : this.filter.redact(value);
    const { execution_json, ...entry } = row;
    return {
      ...entry,
      ...(execution_json === null
        ? {}
        : {
            execution:
              readExecution(parseJson(execution_json), this.filter) ??
              unusableExecution(),
          }),
      task_id: this.filter.redact(row.task_id),
      produced_by: this.filter.redact(row.produced_by),
      text: redact(row.text),
      command: redact(row.command),
      diff: redact(row.diff),
      evidence_handle: redact(row.evidence_handle),
      check_ids: links.get(row.id) ?? [],
    };
  }
}
