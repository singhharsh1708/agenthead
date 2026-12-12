import type Database from "better-sqlite3";
import { maskedId, opaqueId } from "./evidence-id.js";

interface Migration {
  version: number;
  sql: string;
  /** Runs after the SQL, in the same transaction. */
  data?: (db: Database.Database) => void;
}

const migrations: Migration[] = [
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
  {
    version: 5,
    sql: `
      -- One row per evidence link, so memory can be queried by evidence.
      -- evidence_id is the evidence row's own id, or the id of evidence the
      -- store no longer holds. Insertion order is link order.
      CREATE TABLE memory_links (
        id INTEGER PRIMARY KEY,
        decision_id INTEGER REFERENCES memory_decisions(id),
        task_id INTEGER REFERENCES memory_tasks(id),
        evidence_id TEXT NOT NULL,
        CHECK ((decision_id IS NULL) <> (task_id IS NULL)),
        UNIQUE (decision_id, evidence_id),
        UNIQUE (task_id, evidence_id)
      ) STRICT;

      CREATE INDEX memory_links_evidence ON memory_links(evidence_id);

      -- Version 4 never stored a duplicate or a non-string link; IGNORE keeps
      -- a hand-edited array from blocking the upgrade.
      INSERT OR IGNORE INTO memory_links (decision_id, evidence_id)
        SELECT d.id, j.value FROM memory_decisions d, json_each(d.links) j
        ORDER BY d.id, j.key;
      INSERT OR IGNORE INTO memory_links (task_id, evidence_id)
        SELECT t.id, j.value FROM memory_tasks t, json_each(t.links) j
        ORDER BY t.id, j.key;

      ALTER TABLE memory_decisions DROP COLUMN links;
      ALTER TABLE memory_tasks DROP COLUMN links;
    `,
    data: unmaskLinks,
  },
  {
    version: 6,
    sql: `
      CREATE TABLE ledger_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('fact', 'inference', 'change', 'check', 'claim')),
        provenance TEXT NOT NULL CHECK (provenance IN ('observed', 'inferred', 'executed', 'reported')),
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

      INSERT INTO ledger_new SELECT * FROM ledger;
      CREATE TEMP TABLE ledger_links_backup AS SELECT * FROM ledger_claim_checks;
      DROP TABLE ledger_claim_checks;
      DROP TABLE ledger;
      ALTER TABLE ledger_new RENAME TO ledger;
      CREATE INDEX ledger_task ON ledger(task_id, id);

      CREATE TABLE ledger_claim_checks (
        claim_id INTEGER NOT NULL REFERENCES ledger(id),
        check_id INTEGER NOT NULL REFERENCES ledger(id),
        PRIMARY KEY (claim_id, check_id)
      ) STRICT;
      INSERT INTO ledger_claim_checks SELECT * FROM ledger_links_backup;
      DROP TABLE ledger_links_backup;
    `,
  },
  {
    version: 7,
    sql: `
      CREATE TABLE security_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        payload_json TEXT NOT NULL CHECK (json_valid(payload_json))
      ) STRICT;
      CREATE TABLE security_findings (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        scan_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        record_json TEXT NOT NULL CHECK (json_valid(record_json)),
        evidence_id TEXT NOT NULL REFERENCES evidence(id)
      ) STRICT;
      CREATE INDEX security_findings_fp ON security_findings(fingerprint);
      CREATE UNIQUE INDEX security_approval_once ON security_audit(json_extract(payload_json, '$.id'))
        WHERE json_extract(payload_json, '$.action') = 'approval_granted';
      CREATE TRIGGER security_audit_no_update BEFORE UPDATE ON security_audit
        BEGIN SELECT RAISE(ABORT, 'security_audit is append-only'); END;
      CREATE TRIGGER security_audit_no_delete BEFORE DELETE ON security_audit
        BEGIN SELECT RAISE(ABORT, 'security_audit is append-only'); END;
      CREATE TRIGGER security_findings_no_update BEFORE UPDATE ON security_findings
        BEGIN SELECT RAISE(ABORT, 'security_findings is append-only'); END;
      CREATE TRIGGER security_findings_no_delete BEFORE DELETE ON security_findings
        BEGIN SELECT RAISE(ABORT, 'security_findings is append-only'); END;
      CREATE TRIGGER security_audit_no_replace BEFORE INSERT ON security_audit
        WHEN EXISTS (SELECT 1 FROM security_audit WHERE id = NEW.id)
        BEGIN SELECT RAISE(ABORT, 'security_audit is append-only'); END;
      CREATE TRIGGER security_findings_no_replace BEFORE INSERT ON security_findings
        WHEN EXISTS (SELECT 1 FROM security_findings WHERE id = NEW.id)
        BEGIN SELECT RAISE(ABORT, 'security_findings is append-only'); END;
    `,
  },
  {
    version: 8,
    sql: `
      CREATE VIRTUAL TABLE evidence_paths_fts USING fts5(content, content='');
      INSERT INTO evidence_paths_fts(rowid, content)
        SELECT rowid, json_extract(source, '$.path') FROM evidence
        WHERE json_extract(source, '$.type') = 'file';
      CREATE TRIGGER evidence_index_path AFTER INSERT ON evidence
        WHEN json_extract(NEW.source, '$.type') = 'file'
        BEGIN
          INSERT INTO evidence_paths_fts(rowid, content)
            VALUES (NEW.rowid, json_extract(NEW.source, '$.path'));
        END;
    `,
  },
  {
    version: 9,
    sql: `
      CREATE TABLE ledger_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        task_id TEXT NOT NULL,
        kind TEXT NOT NULL CHECK (kind IN ('fact', 'inference', 'change', 'check', 'claim')),
        provenance TEXT NOT NULL CHECK (provenance IN ('observed', 'inferred', 'executed', 'reported', 'imported')),
        produced_by TEXT NOT NULL,
        created_at TEXT NOT NULL,
        text TEXT,
        command TEXT,
        exit_code INTEGER,
        output_hash TEXT,
        diff TEXT,
        diff_hash TEXT,
        evidence_handle TEXT,
        execution_json TEXT CHECK (execution_json IS NULL OR json_valid(execution_json)),
        CHECK (kind IN ('check', 'change') OR text IS NOT NULL),
        CHECK (kind != 'check' OR (command IS NOT NULL AND exit_code IS NOT NULL AND output_hash IS NOT NULL)),
        CHECK (kind != 'change' OR (diff_hash IS NOT NULL AND (diff IS NOT NULL OR evidence_handle IS NOT NULL)))
      ) STRICT;

      INSERT INTO ledger_new SELECT *, NULL FROM ledger;
      CREATE TEMP TABLE ledger_links_backup AS SELECT * FROM ledger_claim_checks;
      DROP TABLE ledger_claim_checks;
      DROP TABLE ledger;
      ALTER TABLE ledger_new RENAME TO ledger;
      CREATE INDEX ledger_task ON ledger(task_id, id);

      CREATE TABLE ledger_claim_checks (
        claim_id INTEGER NOT NULL REFERENCES ledger(id),
        check_id INTEGER NOT NULL REFERENCES ledger(id),
        PRIMARY KEY (claim_id, check_id)
      ) STRICT;
      INSERT INTO ledger_claim_checks SELECT * FROM ledger_links_backup;
      DROP TABLE ledger_links_backup;
    `,
  },
];

/**
 * Version 4 stored the id the store reported. For evidence stored under a
 * plain id that a later, stricter policy redacts, that is the masked form:
 * replace it with the evidence's own id, once per record.
 */
function unmaskLinks(db: Database.Database): void {
  const masked = db
    .prepare<[], { id: number; evidence_id: string }>(
      `SELECT l.id, l.evidence_id FROM memory_links l
       WHERE NOT EXISTS (SELECT 1 FROM evidence e WHERE e.id = l.evidence_id)
       ORDER BY l.id`,
    )
    .all()
    .filter((link) => maskedId.test(link.evidence_id));
  if (masked.length === 0) return;
  const stored = new Map<string, string>();
  for (const id of db
    .prepare<[], string>("SELECT id FROM evidence")
    .pluck()
    .all()) {
    stored.set(opaqueId(id), id);
  }
  const update = db.prepare(
    "UPDATE OR IGNORE memory_links SET evidence_id = ? WHERE id = ?",
  );
  const remove = db.prepare("DELETE FROM memory_links WHERE id = ?");
  for (const link of masked) {
    const id = stored.get(link.evidence_id);
    // Left as it is, a link to evidence the store does not hold reads as missing.
    if (id === undefined) continue;
    // The record already links the same evidence by its own id.
    if (update.run(id, link.id).changes === 0) remove.run(link.id);
  }
}

export const schemaVersion = migrations[migrations.length - 1]!.version;

export function migrate(db: Database.Database): void {
  // Lock before reading the version so simultaneous opens can't apply it twice.
  db.transaction(() => {
    const currentVersion = db.pragma("user_version", {
      simple: true,
    }) as number;
    const latestVersion = schemaVersion;
    if (currentVersion < 0 || currentVersion > latestVersion) {
      throw new Error(
        `Unsupported evidence database version ${currentVersion}`,
      );
    }
    for (const { version, sql, data } of migrations) {
      if (version > currentVersion) {
        db.exec(sql);
        data?.(db);
        db.pragma(`user_version = ${version}`);
      }
    }
  }).immediate();
}
