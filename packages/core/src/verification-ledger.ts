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
        execution?: CheckExecution;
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

/**
 * Whether a task is verified is a pure function of its entries. It is verified
 * when it has a change, and every command that was run after the last change
 * last passed. A later change voids every earlier check, and a failure stands
 * until that same command passes again. A claim is backed only by the latest
 * run of its command since the last change, and only if that run passed.
 */
export function statusOf(taskId: string, entries: LedgerEntry[]): TaskStatus {
  const lastChange = entries.findLast((e) => e.kind === "change")?.id ?? 0;
  const executed = entries.filter(
    (e) => e.kind === "check" && e.provenance === "executed",
  );
  const latest = new Map<string, LedgerEntry>();
  for (const entry of executed) {
    if (entry.id > lastChange) latest.set(entry.command!, entry);
  }
  const checks = [...latest.values()].map((e) => ({
    id: e.id,
    command: e.command!,
    exit_code: e.exit_code!,
    // Executor metadata, when a check has it, must also hold up. A check an
    // in-process runner (security scanners, MCP ledger_add) recorded as
    // executed without it passes on its exit code, as before; the CLI refuses
    // to record executed checks, so it cannot be used to forge one.
    passed:
      e.exit_code === 0 &&
      (e.execution === undefined ||
        (!e.execution.rejection &&
          !e.execution.timedOut &&
          (!e.execution.outputTruncated ||
            e.execution.countSource === "runner") &&
          e.execution.collected !== 0 &&
          (e.execution.collected === undefined ||
            (e.execution.skipped ?? 0) < e.execution.collected) &&
          e.execution.signal === null)),
  }));
  // A linked check backs a claim only if it is the latest run of its command
  // since the last change and it passed. An older pass, even one that a later
  // pass of the same command has replaced, backs nothing.
  const valid = new Set(checks.filter((c) => c.passed).map((c) => c.id));
  const changes = entries.filter((e) => e.kind === "change").length;
  const reasons: string[] = [];
  if (changes === 0) reasons.push("no change recorded");
  if (checks.length === 0)
    reasons.push(
      changes === 0
        ? "no executed check recorded"
        : "no executed check recorded after the last change",
    );
  for (const check of checks) {
    if (!check.passed)
      reasons.push(
        `check ${JSON.stringify(check.command)} last exited ${check.exit_code}${latest.get(check.command)?.execution?.rejection ? `; ${latest.get(check.command)!.execution!.rejection}` : ""}`,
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

/** The verification ledger: what was found, changed, run and merely claimed, per task. */
export class VerificationLedger {
  constructor(
    private readonly db: Database.Database,
    private readonly filter: SecretFilter,
    private readonly archive: BlobArchive,
  ) {}

  add(input: LedgerInput): LedgerEntry {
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
    if (input.kind === "check" && input.execution !== undefined)
      row.execution_json = this.filter.redact(JSON.stringify(input.execution));
    else refuse(input, ["execution"], kind);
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

  status(taskId: string): TaskStatus {
    return statusOf(this.filter.redact(taskId), this.entries(taskId));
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
            execution: JSON.parse(
              this.filter.redact(execution_json),
            ) as CheckExecution,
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
