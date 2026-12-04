import type Database from "better-sqlite3";

const migrations = [
  {
    version: 1,
    sql: `
      CREATE TABLE evidence (
        -- This explicit rowid keeps FTS associations stable across VACUUM.
        rowid INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        kind TEXT NOT NULL CHECK (kind IN (
          'source', 'tool_output', 'test_result', 'doc', 'decision', 'error', 'inference'
        )),
        content TEXT,
        blob_hash TEXT,
        content_hash TEXT NOT NULL,
        source TEXT NOT NULL,
        source_path TEXT,
        source_hash TEXT,
        extracted_at TEXT NOT NULL,
        stale INTEGER NOT NULL DEFAULT 0 CHECK (stale IN (0, 1)),
        provenance TEXT NOT NULL CHECK (provenance IN ('observed', 'inferred', 'executed')),
        produced_by TEXT NOT NULL,
        task_id TEXT NOT NULL,
        CHECK ((content IS NULL) <> (blob_hash IS NULL)),
        CHECK (kind != 'tool_output' OR blob_hash IS NOT NULL)
      ) STRICT;

      CREATE INDEX evidence_source_path ON evidence(source_path) WHERE source_path IS NOT NULL;

      -- put inserts searchable terms in the same transaction as the evidence.
      -- A contentless index lets the archive own the original tool output.
      CREATE VIRTUAL TABLE evidence_fts USING fts5(content, content='');
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE recovery_log (
        id INTEGER PRIMARY KEY,
        handle TEXT NOT NULL,
        compressor TEXT,
        task_id TEXT,
        timestamp TEXT NOT NULL
      ) STRICT;

      CREATE INDEX recovery_log_compressor ON recovery_log(compressor);
      CREATE INDEX recovery_log_task ON recovery_log(task_id);
    `,
  },
  {
    version: 3,
    sql: `
      -- Append-only verification ledger. id is the order of events: status
      -- compares ids, never timestamps, so a clock change cannot reorder it.
      CREATE TABLE ledger (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('fact', 'inference', 'change', 'check', 'claim')),
        provenance TEXT NOT NULL CHECK (provenance IN ('observed', 'inferred', 'executed')),
        produced_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        text TEXT,
        command TEXT,
        exit_code INTEGER,
        output_hash TEXT,
        diff TEXT,
        diff_hash TEXT,
        evidence_handle TEXT,
        CHECK (kind IN ('check', 'change') OR text IS NOT NULL),
        CHECK (kind != 'check' OR (command IS NOT NULL AND exit_code IS NOT NULL AND output_hash IS NOT NULL)),
        CHECK (kind != 'change' OR (diff_hash IS NOT NULL AND (diff IS NOT NULL OR evidence_handle IS NOT NULL)))
      ) STRICT;

      CREATE INDEX ledger_task ON ledger(task_id, id);

      CREATE TABLE ledger_claim_checks (
        claim_id INTEGER NOT NULL REFERENCES ledger(id),
        check_id INTEGER NOT NULL REFERENCES ledger(id),
        PRIMARY KEY (claim_id, check_id)
      ) STRICT;
    `,
  },
  {
    version: 4,
    sql: `
      -- Project memory (project-memory.ts). A decision is never edited: a later
      -- decision supersedes it, at most once. Links hold evidence ids as JSON.
      CREATE TABLE memory_decisions (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN ('proposed', 'accepted', 'rejected')),
        supersedes INTEGER UNIQUE,
        links TEXT NOT NULL CHECK (json_type(links) = 'array'),
        created_at TEXT NOT NULL
      ) STRICT;

      CREATE TABLE memory_tasks (
        id INTEGER PRIMARY KEY,
        title TEXT NOT NULL,
        status TEXT NOT NULL CHECK (status IN (
          'open', 'in_progress', 'blocked', 'done', 'cancelled'
        )),
        notes TEXT NOT NULL,
        links TEXT NOT NULL CHECK (json_type(links) = 'array'),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      ) STRICT;
    `,
  },
];

export function migrate(db: Database.Database): void {
  // Lock before reading the version so simultaneous opens can't apply it twice.
  db.transaction(() => {
    const currentVersion = db.pragma("user_version", {
      simple: true,
    }) as number;
    const latestVersion = migrations[migrations.length - 1]!.version;
    if (currentVersion < 0 || currentVersion > latestVersion) {
      throw new Error(
        `Unsupported evidence database version ${currentVersion}`,
      );
    }
    for (const { version, sql } of migrations) {
      if (version > currentVersion) {
        db.exec(sql);
        db.pragma(`user_version = ${version}`);
      }
    }
  }).immediate();
}
