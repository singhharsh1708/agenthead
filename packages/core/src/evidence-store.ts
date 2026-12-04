import { isUtf8 } from "node:buffer";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync } from "node:fs";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import Database from "better-sqlite3";
import { archiveRaw, readRaw, sha256 } from "./blobs.js";
import {
  BlobNotFoundError,
  InvalidQueryError,
  OutsideProjectError,
  SourceNotFoundError,
} from "./errors.js";
import { migrate } from "./migrations.js";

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

type EvidenceRow = Omit<EvidenceRecord, "source" | "stale"> & {
  source: string;
  stale: number;
};

const columns = `evidence.id, kind, evidence.content, blob_hash, content_hash,
                 source, extracted_at, stale, provenance, produced_by, task_id`;

function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return (
    rel !== "" &&
    rel !== ".." &&
    !rel.startsWith(`..${sep}`) &&
    !isAbsolute(rel)
  );
}

function isMissing(error: unknown): boolean {
  const { code } = error as NodeJS.ErrnoException;
  return code === "ENOENT" || code === "ENOTDIR";
}

function decode(row: EvidenceRow): EvidenceRecord {
  return { ...row, source: JSON.parse(row.source), stale: Boolean(row.stale) };
}

export class EvidenceStore {
  private readonly project: string;
  private readonly realProject: string;
  private readonly blobs: string;
  private readonly db: Database.Database;

  constructor(project: string) {
    this.project = resolve(project);
    const directory = join(this.project, ".cortex");
    this.blobs = join(directory, "blobs");
    mkdirSync(directory, { recursive: true });
    this.realProject = realpathSync(this.project);
    this.db = new Database(join(directory, "cortex.db"));
    try {
      this.db.pragma("journal_mode = WAL");
      migrate(this.db);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  archiveRaw(bytes: Uint8Array): string {
    return archiveRaw(this.blobs, bytes);
  }

  readRaw(hash: string): Buffer {
    return readRaw(this.blobs, hash);
  }

  /** Resolve a file source inside the project, following symlinks, and hash its bytes. */
  private readSource(path: string) {
    const file = resolve(this.project, path);
    if (!isInside(this.project, file)) throw new OutsideProjectError(path);
    try {
      const real = realpathSync(file);
      if (!isInside(this.realProject, real)) {
        throw new OutsideProjectError(path);
      }
      return {
        relativePath: relative(this.project, file),
        hash: sha256(readFileSync(real)),
      };
    } catch (error) {
      if (isMissing(error)) throw new SourceNotFoundError(path);
      throw error;
    }
  }

  private storeContent(input: EvidenceInput) {
    if ("raw" in input || "blob_hash" in input) {
      const blobHash =
        "raw" in input ? this.archiveRaw(input.raw) : input.blob_hash;
      let bytes: Buffer;
      try {
        bytes = this.readRaw(blobHash);
      } catch (error) {
        if ("blob_hash" in input && isMissing(error)) {
          throw new BlobNotFoundError(blobHash);
        }
        throw error;
      }
      return {
        content: null,
        blob_hash: blobHash,
        content_hash: blobHash,
        searchText:
          !bytes.includes(0) && isUtf8(bytes) ? bytes.toString("utf8") : null,
      };
    }
    return {
      content: input.content,
      blob_hash: null,
      content_hash: sha256(input.content),
      searchText: input.content,
    };
  }

  /** Insert immutable evidence. Raw tool output is archived before indexing. */
  put(input: EvidenceInput): EvidenceRecord {
    // Validate the source before archiving anything.
    const file =
      input.source.type === "file" ? this.readSource(input.source.path) : null;
    const { searchText, ...payload } = this.storeContent(input);
    return this.db
      .transaction(() => {
        const { source, kind, provenance, produced_by, task_id } = input;
        const record: EvidenceRecord = {
          id: input.id ?? randomUUID(),
          kind,
          ...payload,
          source,
          extracted_at: input.extracted_at ?? new Date().toISOString(),
          stale: false,
          provenance,
          produced_by,
          task_id,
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
            source: JSON.stringify(source),
            source_path: file?.relativePath ?? null,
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
    const row = this.db
      .prepare<[string], EvidenceRow>(
        `SELECT ${columns} FROM evidence WHERE id = ?`,
      )
      .get(id);
    return row && decode(row);
  }

  /**
   * Matches ordinary text literally: every whitespace-separated token is quoted
   * as an FTS5 phrase, so operators and punctuation never cause a syntax error.
   * Matches are in relevance order and include stale evidence.
   */
  search(query: string): EvidenceRecord[] {
    const phrases = query
      .split(/\s+/)
      .filter(Boolean)
      .map((token) => `"${token.replaceAll('"', '""')}"`);
    return this.match(phrases.join(" "));
  }

  /** Like `search`, but takes raw FTS5 syntax. Throws `InvalidQueryError` if it does not parse. */
  searchRaw(fts5Query: string): EvidenceRecord[] {
    try {
      return this.match(fts5Query);
    } catch (error) {
      if (
        error instanceof Database.SqliteError &&
        error.code === "SQLITE_ERROR"
      ) {
        throw new InvalidQueryError(fts5Query, error);
      }
      throw error;
    }
  }

  private match(query: string): EvidenceRecord[] {
    if (!query.trim()) return [];
    return this.db
      .prepare<[string], EvidenceRow>(
        `
          SELECT ${columns} FROM evidence_fts
          JOIN evidence ON evidence.rowid = evidence_fts.rowid
          WHERE evidence_fts MATCH ? ORDER BY rank, evidence.rowid`,
      )
      .all(query)
      .map(decode);
  }

  // Staleness is one-way: evidence is immutable, so reverting a file does not revive its records.
  /** Re-hash a file and return the number of newly stale records, including for a deleted file. */
  markStale(path: string): number {
    const file = resolve(this.project, path);
    return this.db
      .transaction(() => {
        let hash: string | null = null;
        try {
          hash = sha256(readFileSync(file));
        } catch (error) {
          if (!isMissing(error)) throw error;
        }
        return this.db
          .prepare(
            `
              UPDATE evidence SET stale = 1
              WHERE source_path = ? AND stale = 0 AND source_hash IS NOT ?`,
          )
          .run(relative(this.project, file), hash).changes;
      })
      .immediate();
  }

  close(): void {
    this.db.close();
  }
}
