import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import Database from "better-sqlite3";
import { BlobArchive, sha256 } from "./blobs.js";
import {
  BlobCorruptedError,
  BlobNotFoundError,
  ExcludedPathError,
  InvalidQueryError,
  OutsideProjectError,
  RecoveryNotFoundError,
  RecoveryStaleError,
  SourceNotFoundError,
  StoreSourceError,
} from "./errors.js";
import { maskedId, opaqueId } from "./evidence-id.js";
import { SecretFilter, type SecretFilterOptions } from "./secret-filter.js";
import {
  WorkspaceBoundary,
  type WorkspaceBoundaryOptions,
} from "./workspace-boundary.js";
import { migrate, schemaVersion } from "./migrations.js";
import { ProjectMemory } from "./project-memory.js";
import {
  VerificationLedger,
  type CheckExecution,
  type LedgerEntry,
  type LedgerInput,
  type StatusOptions,
  type TaskStatus,
} from "./verification-ledger.js";

export type EvidenceKind =
  | "source"
  | "tool_output"
  | "test_result"
  | "doc"
  | "decision"
  | "error"
  | "inference";

export type EvidenceSource =
  | { type: "file"; path: string; start_line: number; end_line: number }
  | { type: "command"; command: string; exit_code: number }
  | { type: "url"; url: string };

export type Provenance = "observed" | "inferred" | "executed";

interface EvidenceMetadata {
  source: EvidenceSource;
  provenance: Provenance;
  produced_by: string;
  task_id: string;
}

export type EvidenceInput = EvidenceMetadata & {
  id?: string;
  extracted_at?: string;
} & (
    | { kind: Exclude<EvidenceKind, "tool_output">; content: string }
    | { kind: "tool_output"; raw: Uint8Array }
    | { kind: EvidenceKind; blob_hash: string }
  );

export interface EvidenceRecord extends EvidenceMetadata {
  id: string;
  kind: EvidenceKind;
  content: string | null;
  blob_hash: string | null;
  content_hash: string;
  extracted_at: string;
  stale: boolean;
}

/** Content address and half-open byte range in the project's blob archive. */
export type RecoveryHandle = `sha256:${string}:${number}:${number}`;

export interface RecoveryOptions {
  taskId?: string;
  compressor?: string;
  /** Continuation pages validate the same snapshot without counting another read. */
  log?: boolean;
}

/** Call counts, including failed attempts. Null labels mean no label was supplied. */
export interface RecoveryStats {
  byCompressor: { compressor: string | null; count: number }[];
  byTask: { taskId: string | null; count: number }[];
}

type EvidenceRow = Omit<EvidenceRecord, "source" | "stale"> & {
  source: string;
  stale: number;
};

const columns = `evidence.id, kind, evidence.content, blob_hash, content_hash,
                 source, extracted_at, stale, provenance, produced_by, task_id`;

function sourceNumber(value: number): number {
  // Evidence can arrive from JavaScript or JSON without TypeScript's field checks.
  if (!Number.isFinite(value))
    throw new TypeError("Expected a numeric source field");
  return value;
}

// Older stores used the plain relative path here. A NUL prefix cannot be a file path.
function sourcePathKey(relativePath: string): string {
  return "\0" + sha256(relativePath);
}

function isMissing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

export interface EvidenceStoreOptions extends WorkspaceBoundaryOptions {
  secretFilter?: SecretFilterOptions;
}

export class EvidenceStore {
  /** Inspect an existing database without creating it or applying migrations. */
  static inspect(project: string): {
    schemaVersion: number;
    expectedSchemaVersion: number;
    integrity: string[];
  } {
    const boundary = new WorkspaceBoundary(project);
    const file = ".agenthead/agenthead.db";
    for (const suffix of ["-journal", "-wal", "-shm"])
      boundary.resolveStorage(file + suffix);
    const db = new Database(boundary.resolveStorage(file), {
      readonly: true,
      fileMustExist: true,
    });
    try {
      const version = db.pragma("user_version", { simple: true }) as number;
      const integrity = db.pragma("integrity_check") as {
        integrity_check: string;
      }[];
      // A valid SQLite file with no evidence schema is not an AgentHead store.
      db.prepare("SELECT id FROM evidence LIMIT 0").all();
      return {
        schemaVersion: version,
        expectedSchemaVersion: schemaVersion,
        integrity: integrity.map((row) => row.integrity_check),
      };
    } finally {
      db.close();
    }
  }

  private readonly boundary: WorkspaceBoundary;
  private readonly filter: SecretFilter;
  private readonly archive: BlobArchive;
  private readonly db: Database.Database;
  private readonly ledger: VerificationLedger;
  /** Decisions and tasks for this project, kept in the same database. */
  readonly memory: ProjectMemory;

  constructor(project: string, options: EvidenceStoreOptions = {}) {
    this.filter = new SecretFilter(options.secretFilter);
    mkdirSync(project, { recursive: true });
    this.boundary = new WorkspaceBoundary(project, options);
    this.archive = new BlobArchive(this.boundary, this.filter);
    const dbPath = join(".agenthead", "agenthead.db");
    const database = this.boundary.resolveStorage(dbPath);
    for (const suffix of ["-journal", "-wal", "-shm"]) {
      this.boundary.resolveStorage(dbPath + suffix);
    }
    mkdirSync(dirname(database), { recursive: true });
    this.db = new Database(database);
    try {
      this.db.function(
        "agenthead_id_hash",
        { deterministic: true, directOnly: true },
        sha256,
      );
      this.db.pragma("journal_mode = WAL");
      migrate(this.db);
      this.ledger = new VerificationLedger(this.db, this.filter, this.archive);
      this.memory = new ProjectMemory(this.db, this.filter, {
        resolve: (id) => this.find(id)?.id,
        present: (id) => this.filterId(id),
        recheck: (ids) => this.recheck(ids),
      });
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  archiveRaw(bytes: Uint8Array): string {
    return this.archive.put(bytes).hash;
  }

  readRaw(hash: string): Buffer {
    return this.archive.read(hash);
  }

  /** Snapshot the stored evidence under the current secret policy. */
  getOriginal(id: string): {
    kind: EvidenceKind;
    bytes: Buffer;
    handle: RecoveryHandle;
  } {
    const record = this.get(id);
    if (!record)
      throw new Error("Evidence record does not exist in this store");
    const { hash, bytes } =
      record.content === null
        ? this.archive.reference(record.blob_hash!)
        : this.archive.put(Buffer.from(record.content, "utf8"));
    // A custom expression can expose a new match across a redaction marker.
    // Only issue a handle when the resulting bytes can survive a filtered read.
    if (
      hash !== record.content_hash &&
      !this.filter.redactBytes(bytes).equals(bytes)
    )
      throw new Error(
        "Recovery snapshot is unstable under the current secret policy",
      );
    return {
      kind: record.kind,
      bytes,
      handle: `sha256:${hash}:0:${bytes.length}`,
    };
  }

  /** Log the call, then verify and filter the entire blob before resolving byte offsets. */
  recover(handle: string, options: RecoveryOptions = {}): Buffer {
    const safeHandle = this.filter.redact(handle);
    // Persist the attempt before validation so failed recoveries are counted too.
    if (options.log !== false)
      this.db
        .prepare(
          `
      INSERT INTO recovery_log (handle, compressor, task_id, timestamp)
      VALUES (?, ?, ?, ?)
    `,
        )
        .run(
          safeHandle,
          options.compressor === undefined
            ? null
            : this.filter.redact(options.compressor),
          options.taskId === undefined
            ? null
            : this.filter.redact(options.taskId),
          new Date().toISOString(),
        );
    const match = /^sha256:([a-f0-9]{64}):(0|[1-9]\d*):(0|[1-9]\d*)$/.exec(
      handle,
    );
    if (!match) throw new TypeError("Invalid recovery handle");
    const hash = match[1]!;
    const start = Number(match[2]);
    const end = Number(match[3]);
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      end < start
    )
      throw new RangeError("Invalid recovery byte range");
    let bytes: Buffer;
    try {
      bytes = this.readRaw(hash);
    } catch (error) {
      if (error instanceof BlobNotFoundError)
        throw new RecoveryNotFoundError(safeHandle, { cause: error });
      if (error instanceof BlobCorruptedError)
        throw new RecoveryStaleError(safeHandle, "integrity", { cause: error });
      throw error;
    }
    // Offsets belong to this exact snapshot. A stricter policy may change them.
    if (sha256(bytes) !== hash)
      throw new RecoveryStaleError(safeHandle, "secret-policy");
    if (end > bytes.length) throw new RangeError("Invalid recovery byte range");
    return bytes.subarray(start, end);
  }

  /** Aggregate the durable call log, including unlabeled and failed attempts. */
  recoveryStats(): RecoveryStats {
    // Read both dimensions from one snapshot while other store connections log calls.
    return this.db.transaction(() => ({
      byCompressor: this.recoveryCounts("compressor").map(
        ({ label, count }) => ({ compressor: label, count }),
      ),
      byTask: this.recoveryCounts("task_id").map(({ label, count }) => ({
        taskId: label,
        count,
      })),
    }))();
  }

  private recoveryCounts(column: "compressor" | "task_id") {
    const counts = new Map<string | null, number>();
    const rows = this.db
      .prepare<[], { label: string | null; count: number }>(
        `
      SELECT ${column} AS label, COUNT(*) AS count FROM recovery_log GROUP BY ${column}
    `,
      )
      .all();
    // Apply stricter read policies to legacy labels, combining any redacted groups.
    for (const row of rows) {
      const label = row.label === null ? null : this.filter.redact(row.label);
      counts.set(label, (counts.get(label) ?? 0) + row.count);
    }
    return [...counts]
      .sort(([a], [b]) =>
        a === b ? 0 : a === null ? -1 : b === null ? 1 : a.localeCompare(b),
      )
      .map(([label, count]) => ({ label, count }));
  }

  /**
   * Resolve a file source inside the project, following symlinks, and hash its
   * bytes. The relative path is the real location, so a source is identified
   * by the file it names rather than by the link it was reached through.
   */
  private readSource(path: string) {
    const { absolutePath, relativePath, requestedPath } =
      this.resolveSource(path);
    try {
      return {
        relativePath,
        requestedPath,
        hash: sha256(readFileSync(absolutePath)),
      };
    } catch (error) {
      if (isMissing(error)) return { relativePath, requestedPath, hash: null };
      throw error;
    }
  }

  private resolveSource(path: string) {
    try {
      return this.boundary.resolveSource(path);
    } catch (error) {
      if (error instanceof ExcludedPathError)
        throw new ExcludedPathError(this.filter.redact(path));
      if (error instanceof OutsideProjectError)
        throw new OutsideProjectError(this.filter.redact(path));
      if (error instanceof StoreSourceError)
        throw new StoreSourceError(this.filter.redact(path));
      throw error;
    }
  }

  private storeContent(input: EvidenceInput) {
    if ("raw" in input || "blob_hash" in input) {
      const snapshot =
        "raw" in input
          ? this.archive.put(input.raw)
          : this.archive.reference(input.blob_hash);
      const { hash: blobHash, bytes } = snapshot;
      return {
        content: null,
        blob_hash: blobHash,
        content_hash: blobHash,
        searchText:
          !bytes.includes(0) && isUtf8(bytes) ? bytes.toString("utf8") : null,
      };
    }
    const content = this.filter.redact(input.content);
    return {
      content,
      blob_hash: null,
      content_hash: sha256(content),
      searchText: content,
    };
  }

  private filterSource(source: EvidenceSource): EvidenceSource {
    switch (source.type) {
      case "file":
        return {
          type: "file",
          path: this.filter.redact(source.path),
          start_line: sourceNumber(source.start_line),
          end_line: sourceNumber(source.end_line),
        };
      case "command":
        return {
          type: "command",
          command: this.filter.redact(source.command),
          exit_code: sourceNumber(source.exit_code),
        };
      case "url":
        return { type: "url", url: this.filter.redact(source.url) };
    }
  }

  private filterId(id: string): string {
    // Keep masked IDs stable and distinct even when the policy changes.
    if (maskedId.test(id) || this.filter.redact(id) === id) return id;
    return opaqueId(id);
  }

  private filterMetadata(metadata: EvidenceMetadata) {
    return {
      source: this.filterSource(metadata.source),
      provenance: metadata.provenance,
      produced_by: this.filter.redact(metadata.produced_by),
      task_id: this.filter.redact(metadata.task_id),
    };
  }

  private decode(row: EvidenceRow): EvidenceRecord {
    const content =
      row.content === null ? null : this.filter.redact(row.content);
    return {
      ...row,
      ...this.filterMetadata({ ...row, source: JSON.parse(row.source) }),
      id: this.filterId(row.id),
      extracted_at: this.filter.redact(row.extracted_at),
      content,
      content_hash:
        content !== null && content !== row.content
          ? sha256(content)
          : row.content_hash,
      stale: Boolean(row.stale),
    };
  }

  /** Insert immutable evidence. Raw tool output is archived before indexing. */
  put(input: EvidenceInput): EvidenceRecord {
    // Validate the source before archiving anything.
    const file =
      input.source.type === "file" ? this.readSource(input.source.path) : null;
    if (input.source.type === "file" && file?.hash === null) {
      throw new SourceNotFoundError(this.filter.redact(input.source.path));
    }
    const { searchText, ...payload } = this.storeContent(input);
    return this.db
      .transaction(() => {
        const record: EvidenceRecord = {
          id: input.id === undefined ? randomUUID() : this.filterId(input.id),
          kind: input.kind,
          ...payload,
          ...this.filterMetadata(input),
          extracted_at: this.filter.redact(
            input.extracted_at ?? new Date().toISOString(),
          ),
          stale: false,
        };
        const inserted = this.db
          .prepare(
            `
              INSERT INTO evidence (
                id, kind, content, blob_hash, content_hash, source, source_path,
                source_hash, extracted_at, provenance, produced_by, task_id
              ) VALUES (
                @id, @kind, @content, @blob_hash, @content_hash, @source, @source_path,
                @source_hash, @extracted_at, @provenance, @produced_by, @task_id
              )`,
          )
          .run({
            ...record,
            source: JSON.stringify(record.source),
            source_path: file ? sourcePathKey(file.relativePath) : null,
            source_hash: file?.hash ?? null,
          });
        if (searchText !== null) {
          this.db
            .prepare("INSERT INTO evidence_fts(rowid, content) VALUES (?, ?)")
            .run(inserted.lastInsertRowid, searchText);
        }
        return record;
      })
      .immediate();
  }

  get(id: string): EvidenceRecord | undefined {
    const row = this.find(id);
    return row && this.decode(row);
  }

  /** The stored row a caller's id names, given as stored or as `get` reports it. */
  private find(id: string): EvidenceRow | undefined {
    const byId = this.db.prepare<[string], EvidenceRow>(
      `SELECT ${columns} FROM evidence WHERE id = ?`,
    );
    const row = byId.get(id) ?? byId.get(opaqueId(id));
    if (row) return row;
    // A read under stricter rules can expose a masked ID for a legacy plain ID.
    const digest = maskedId.exec(id)?.[1];
    if (!digest) return undefined;
    return this.db
      .prepare<[string], EvidenceRow>(
        `SELECT ${columns} FROM evidence WHERE agenthead_id_hash(id) = ?`,
      )
      .get(digest);
  }

  /**
   * Matches ordinary text literally: every whitespace-separated token is quoted
   * as an FTS5 phrase, so operators and punctuation never cause a syntax error.
   * Matches are in relevance order and include stale evidence.
   */
  search(query: string): EvidenceRecord[] {
    // SQLite reads an FTS5 query up to the first NUL, which would cut it short.
    // A NUL separates words, as whitespace does.
    const phrases = query
      .replaceAll("\0", " ")
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => `"${token.replaceAll('"', '""')}"`);
    return this.match(phrases.join(" "));
  }

  /** Shared CLI/MCP task matching: Unicode words, any-word relevance, no FTS operators. */
  searchTask(task: string, limit = 20): EvidenceRecord[] {
    const query = this.taskQuery(task);
    let records = this.searchRaw(query);
    for (const path of new Set(
      records.flatMap((r) => (r.source.type === "file" ? [r.source.path] : [])),
    )) {
      try {
        this.markStale(path);
      } catch {
        /* Unavailable sources keep their recorded freshness. */
      }
    }
    records = this.searchRaw(query);
    return records.slice(0, limit);
  }

  private taskQuery(task: string): string {
    const stop = new Set(
      "the and for with that this from into are was not but you how why what explain".split(
        " ",
      ),
    );
    const terms = [
      ...new Set(task.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []),
    ]
      .filter((word) => word.length > 1 && !stop.has(word))
      .slice(0, 24);
    return terms.map((word) => `"${word}"`).join(" OR ");
  }

  /** Bounded multi-query retrieval; refresh each candidate source once, including exact IDs. */
  searchTasks(
    tasks: readonly string[],
    ids: readonly string[] = [],
    limit = 200,
  ): EvidenceRecord[] {
    const records = new Map<string, EvidenceRecord>();
    const add = (record: EvidenceRecord | undefined) => {
      if (record && records.size < limit) records.set(record.id, record);
    };
    for (const id of ids.slice(0, limit)) add(this.get(id));
    for (const task of tasks.slice(0, 32)) {
      if (records.size >= limit) break;
      for (const record of this.match(this.taskQuery(task), 20)) add(record);
    }
    const found = [...records.keys()];
    this.recheck(found.flatMap((id) => this.find(id)?.id ?? []));
    return found.map((id) => this.get(id)!);
  }

  /** Like `search`, but takes raw FTS5 syntax. Throws `InvalidQueryError` if it does not parse. */
  searchRaw(fts5Query: string): EvidenceRecord[] {
    // SQLite would silently ignore everything after a NUL, so refuse it up front.
    if (fts5Query.includes("\0")) {
      throw new InvalidQueryError(
        this.filter.redact(fts5Query),
        new Error("Query contains a NUL byte"),
      );
    }
    try {
      return this.match(fts5Query);
    } catch (error) {
      if (
        error instanceof Database.SqliteError &&
        error.code === "SQLITE_ERROR"
      ) {
        const message = this.filter.redact(error.message);
        throw new InvalidQueryError(
          this.filter.redact(fts5Query),
          message === error.message ? error : new Error(message),
        );
      }
      throw error;
    }
  }

  private match(query: string, limit = -1): EvidenceRecord[] {
    if (!query.trim()) return [];
    return this.db
      .prepare<[string, string, number], EvidenceRow>(
        `
          SELECT ${columns} FROM evidence
          JOIN (
            SELECT rowid, min(rank) AS relevance FROM (
              SELECT rowid, rank FROM evidence_fts WHERE evidence_fts MATCH ?
              UNION ALL
              SELECT rowid, rank FROM evidence_paths_fts WHERE evidence_paths_fts MATCH ?
            ) GROUP BY rowid
          ) AS matches ON evidence.rowid = matches.rowid
          ORDER BY matches.relevance, evidence.rowid LIMIT ?`,
      )
      .all(query, query, limit)
      .map((row) => this.decode(row));
  }

  /** Stored per-file metadata only; no source hashing, ingestion or freshness mutation. */
  fileEvidenceCounts(
    paths: readonly string[],
  ): Record<string, { count: number; stale: number; latest: string | null }> {
    const query = this.db.prepare<
      [string],
      { count: number; stale: number; latest: string | null }
    >(
      "SELECT COUNT(*) AS count, COALESCE(SUM(stale), 0) AS stale, MAX(extracted_at) AS latest FROM evidence WHERE source_path = ?",
    );
    return this.db.transaction(() =>
      Object.fromEntries(
        [...new Set(paths)].sort().flatMap((path) => {
          let relative: string;
          try {
            relative = this.resolveSource(path).relativePath;
          } catch (error) {
            if (error instanceof ExcludedPathError) return [];
            throw error;
          }
          const counts = query.get(sourcePathKey(relative))!;
          return [
            [
              path,
              {
                ...counts,
                latest:
                  counts.latest === null
                    ? null
                    : this.filter.redact(counts.latest),
              },
            ],
          ];
        }),
      ),
    )();
  }

  /** Counts of stored evidence, in total, stale, and per kind. */
  stats(): { total: number; stale: number; byKind: Record<string, number> } {
    const rows = this.db
      .prepare<[], { kind: string; total: number; stale: number }>(
        "SELECT kind, COUNT(*) AS total, SUM(stale) AS stale FROM evidence GROUP BY kind ORDER BY kind",
      )
      .all();
    const byKind: Record<string, number> = {};
    let total = 0;
    let stale = 0;
    for (const row of rows) {
      byKind[row.kind] = row.total;
      total += row.total;
      stale += row.stale;
    }
    return { total, stale, byKind };
  }

  // Staleness is one-way: evidence is immutable, so reverting a file does not revive its records.
  /** Re-hash a file and return the number of newly stale records, including for a deleted file. */
  markStale(path: string): number {
    return this.db
      .transaction(() => {
        const { relativePath, requestedPath, hash } = this.readSource(path);
        // Rows written before the real path was stored are keyed by the path as
        // given, hashed or plain.
        return this.db
          .prepare(
            `
              UPDATE evidence SET stale = 1
              WHERE source_path IN (?, ?, ?, ?) AND stale = 0 AND source_hash IS NOT ?`,
          )
          .run(
            sourcePathKey(relativePath),
            sourcePathKey(requestedPath),
            relativePath,
            requestedPath,
            hash,
          ).changes;
      })
      .immediate();
  }

  /** Run `markStale` on the file sources of fresh evidence with these stored ids. */
  private recheck(ids: readonly string[]): void {
    const source = this.db
      .prepare<[string], string>(
        "SELECT source FROM evidence WHERE id = ? AND stale = 0 AND source_path IS NOT NULL",
      )
      .pluck();
    const paths = new Set<string>();
    for (const id of ids) {
      const json = source.get(id);
      if (json !== undefined) paths.add(JSON.parse(json).path as string);
    }
    for (const path of paths) {
      try {
        this.markStale(path);
      } catch (error) {
        // A path the store refuses or cannot read now (excluded, outside the
        // project, unreadable) is left as last recorded, as pack leaves it.
        if (!(
          error instanceof ExcludedPathError ||
          error instanceof OutsideProjectError ||
          error instanceof StoreSourceError ||
          (error instanceof Error && "syscall" in error)
        )) {
          throw error;
        }
      }
    }
  }

  /** Extend the in-memory policy shared by evidence, blobs, memory and ledger. */
  addSecretPatterns(
    patterns: readonly import("./secret-filter.js").SecretPattern[],
  ): void {
    this.filter.addPatterns(patterns);
    this.archive.policyChanged();
  }

  redact(text: string): string {
    return this.filter.redact(text);
  }

  /** Security records share the evidence database and its append-boundary audit. */
  securityAuditAppend(event: Record<string, unknown>): void {
    const payload = this.filter.redact(JSON.stringify(event));
    this.db
      .prepare("INSERT INTO security_audit (at, payload_json) VALUES (?, ?)")
      .run(new Date().toISOString(), payload);
  }

  securityAuditEntries(): Record<string, unknown>[] {
    return this.db
      .prepare<[], { payload_json: string }>(
        "SELECT payload_json FROM security_audit ORDER BY id",
      )
      .all()
      .map(
        (row) =>
          JSON.parse(this.filter.redact(row.payload_json)) as Record<
            string,
            unknown
          >,
      );
  }

  securityFindingAppend(
    scanId: string,
    fingerprint: string,
    finding: object,
    evidenceId: string,
  ): void {
    this.db
      .prepare(
        "INSERT INTO security_findings (scan_id, fingerprint, record_json, evidence_id) VALUES (?, ?, ?, ?)",
      )
      .run(
        this.filter.redact(scanId),
        fingerprint,
        this.filter.redact(JSON.stringify(finding)),
        evidenceId,
      );
  }

  /** Append an entry to a task's verification ledger. Everything stored is secret-filtered. */
  ledgerAdd(input: LedgerInput): LedgerEntry {
    return this.ledger.add(input);
  }

  /**
   * Append an executed check with the metadata its executor captured. Only a
   * runner that ran the command itself (the conductor) should call this;
   * `ledgerAdd` never stores executor metadata.
   */
  recordExecutedCheck(
    input: Parameters<VerificationLedger["recordExecutedCheck"]>[0],
    execution: CheckExecution,
  ): LedgerEntry {
    return this.ledger.recordExecutedCheck(input, execution);
  }

  /** Link a claim to a check recorded for the same task. */
  ledgerLink(claimId: number, checkId: number): LedgerEntry {
    return this.ledger.link(claimId, checkId);
  }

  /** A task's ledger entries, oldest first. */
  ledgerEntries(taskId: string): LedgerEntry[] {
    return this.ledger.entries(taskId);
  }

  /**
   * Verified only when the task has a change and every command run since the
   * last change last exited 0 as an executed check. Otherwise says why not, and
   * lists the claims no passing check backs. With `requireExecutor`, only
   * checks that carry executor metadata (the conductor's own runs) count.
   */
  taskStatus(taskId: string, options?: StatusOptions): TaskStatus {
    return this.ledger.status(taskId, options);
  }

  close(): void {
    this.db.close();
  }
}
