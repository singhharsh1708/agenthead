import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { opaqueId } from "./evidence-id.js";
import { migrate } from "./migrations.js";

const latest = 9;

describe("evidence database migrations", () => {
  let directory: string;
  let db: Database.Database;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "agenthead-migrations-"));
    db = new Database(join(directory, "agenthead.db"));
  });

  afterEach(() => {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  });

  it("creates evidence, FTS5, recovery logging, the ledger and project memory in an empty database", () => {
    expect(db.pragma("user_version", { simple: true })).toBe(0);
    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(latest);
    expect(db.prepare("SELECT id FROM evidence").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM recovery_log").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM ledger").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_decisions").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_tasks").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_links").all()).toEqual([]);
    expect(
      db
        .prepare("SELECT rowid FROM evidence_fts WHERE evidence_fts MATCH ?")
        .all("query"),
    ).toEqual([]);
  });

  it("upgrades the version 1 schema without losing evidence or search terms", () => {
    // Frozen schema from before recovery logging; do not create it using migrate.
    db.exec(
      readFileSync(
        new URL("./fixtures/schema-v1.sql", import.meta.url),
        "utf8",
      ),
    );
    db.exec(`
      INSERT INTO evidence (
        id, kind, content, content_hash, source, extracted_at, provenance, produced_by, task_id
      ) VALUES (
        'existing', 'doc', 'original documentation', 'digest', '{}',
        '2026-01-01T00:00:00Z', 'observed', 'tester', 'task'
      );
      INSERT INTO evidence_fts(rowid, content) VALUES (last_insert_rowid(), 'original documentation');
    `);
    const original = db.prepare("SELECT * FROM evidence").all();

    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(latest);
    expect(db.prepare("SELECT * FROM evidence").all()).toEqual(original);
    expect(
      db
        .prepare("SELECT rowid FROM evidence_fts WHERE evidence_fts MATCH ?")
        .all("documentation"),
    ).toEqual([{ rowid: 1 }]);
    db.prepare(
      "INSERT INTO recovery_log (handle, compressor, task_id, timestamp) VALUES (?, ?, ?, ?)",
    ).run("handle", "logs", "task", "2026-01-02T00:00:00.000Z");

    migrate(db);
    expect(db.prepare("SELECT * FROM recovery_log").all()).toEqual([
      {
        id: 1,
        handle: "handle",
        compressor: "logs",
        task_id: "task",
        timestamp: "2026-01-02T00:00:00.000Z",
      },
    ]);
  });

  it("backfills filename search for existing stores without changing content", () => {
    db.exec(
      readFileSync(
        new URL("./fixtures/schema-v1.sql", import.meta.url),
        "utf8",
      ),
    );
    db.exec(`INSERT INTO evidence (id, kind, content, content_hash, source, extracted_at, provenance, produced_by, task_id)
      VALUES ('readme', 'doc', 'Merge defaults', 'digest', '{"type":"file","path":"docs/README.md","start_line":1,"end_line":1}', '2026-01-01T00:00:00Z', 'observed', 'test', 'task');`);
    const before = db.prepare("SELECT * FROM evidence").all();
    migrate(db);
    expect(
      db
        .prepare(
          "SELECT rowid FROM evidence_paths_fts WHERE evidence_paths_fts MATCH ?",
        )
        .all('"README"'),
    ).toEqual([{ rowid: 1 }]);
    expect(db.prepare("SELECT * FROM evidence").all()).toEqual(before);
    migrate(db);
    expect(
      db
        .prepare(
          "SELECT rowid FROM evidence_paths_fts WHERE evidence_paths_fts MATCH ?",
        )
        .all('"README.md"'),
    ).toEqual([{ rowid: 1 }]);
  });

  it("adds the ledger and project memory to a version 2 database without touching its records", () => {
    migrate(db);
    db.exec(`
      DROP TABLE memory_links; DROP TABLE memory_tasks; DROP TABLE memory_decisions;
      DROP TABLE ledger_claim_checks; DROP TABLE ledger;
    `);
    db.exec(
      "DROP TABLE security_findings; DROP TABLE security_audit; DROP TRIGGER evidence_index_path; DROP TABLE evidence_paths_fts",
    );
    db.pragma("user_version = 2");
    db.prepare(
      "INSERT INTO recovery_log (handle, compressor, task_id, timestamp) VALUES (?, ?, ?, ?)",
    ).run("handle", "logs", "task", "2026-01-02T00:00:00.000Z");

    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(latest);
    expect(db.prepare("SELECT handle FROM recovery_log").all()).toEqual([
      { handle: "handle" },
    ]);
    expect(db.prepare("SELECT id FROM ledger").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_tasks").all()).toEqual([]);
  });

  it("adds project memory to a version 3 database without touching its records", () => {
    migrate(db);
    db.exec(
      "DROP TABLE memory_links; DROP TABLE memory_tasks; DROP TABLE memory_decisions",
    );
    db.exec(
      "DROP TABLE security_findings; DROP TABLE security_audit; DROP TRIGGER evidence_index_path; DROP TABLE evidence_paths_fts",
    );
    db.exec("ALTER TABLE ledger DROP COLUMN execution_json");
    db.pragma("user_version = 3");
    db.exec(`
      INSERT INTO evidence (
        id, kind, content, content_hash, source, extracted_at, provenance, produced_by, task_id
      ) VALUES (
        'existing', 'doc', 'original documentation', 'digest', '{}',
        '2026-01-01T00:00:00Z', 'observed', 'tester', 'task'
      );
      INSERT INTO ledger (task_id, kind, provenance, produced_by, created_at, text)
      VALUES ('task', 'fact', 'observed', 'tester', '2026-01-02T00:00:00.000Z', 'uses sqlite');
    `);
    const evidence = db.prepare("SELECT * FROM evidence").all();
    const ledger = db.prepare("SELECT * FROM ledger").all();

    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(latest);
    expect(db.prepare("SELECT * FROM evidence").all()).toEqual(evidence);
    expect(db.prepare("SELECT * FROM ledger").all()).toEqual(
      ledger.map((entry) => ({ ...(entry as object), execution_json: null })),
    );
    expect(db.prepare("SELECT id FROM memory_decisions").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_tasks").all()).toEqual([]);
    db.prepare(
      `INSERT INTO memory_tasks (title, status, notes, created_at, updated_at)
       VALUES ('Ship', 'open', '', 'now', 'now')`,
    ).run();

    migrate(db);
    expect(db.prepare("SELECT title FROM memory_tasks").all()).toEqual([
      { title: "Ship" },
    ]);
  });

  it("moves version 4 evidence links into the link table, in order", () => {
    // Frozen schema from before the link table; do not create it using migrate.
    db.exec(
      readFileSync(
        new URL("./fixtures/schema-v4.sql", import.meta.url),
        "utf8",
      ),
    );
    const evidence = db.prepare(
      `INSERT INTO evidence (
         id, kind, content, content_hash, source, extracted_at, provenance,
         produced_by, task_id, stale
       ) VALUES (?, 'doc', 'text', 'digest', '{}', 'then', 'observed', 'tester', 'task', ?)`,
    );
    evidence.run("plain", 0);
    evidence.run("changed", 1);
    // Plain when stored; a later, stricter policy reported it masked.
    evidence.run("local-token-alpha", 0);
    const masked = opaqueId("local-token-alpha");
    const decision = db.prepare(
      `INSERT INTO memory_decisions (title, body, status, supersedes, links, created_at)
       VALUES (?, ?, ?, ?, ?, '2026-01-01T00:00:00.000Z')`,
    );
    decision.run("First", "Why.", "accepted", null, '["plain","changed"]');
    decision.run(
      "Second",
      "",
      "proposed",
      1,
      JSON.stringify([masked, "gone", "plain"]),
    );
    const task = db.prepare(
      `INSERT INTO memory_tasks (title, status, notes, links, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'then', 'now')`,
    );
    task.run(
      "Linked twice",
      "open",
      "",
      JSON.stringify(["local-token-alpha", masked]),
    );
    task.run("Unlinked", "done", "Notes.", "[]");
    const records = {
      memory_decisions: "id, title, body, status, supersedes, created_at",
      memory_tasks: "id, title, status, notes, created_at, updated_at",
    };
    const read = (table: keyof typeof records) =>
      db.prepare(`SELECT ${records[table]} FROM ${table} ORDER BY id`).all();
    const decisions = read("memory_decisions");
    const tasks = read("memory_tasks");

    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(latest);
    expect(read("memory_decisions")).toEqual(decisions);
    expect(read("memory_tasks")).toEqual(tasks);
    for (const table of Object.keys(records)) {
      expect(
        db
          .prepare(`SELECT name FROM pragma_table_info('${table}')`)
          .pluck()
          .all(),
      ).not.toContain("links");
    }
    expect(
      db
        .prepare(
          "SELECT decision_id, task_id, evidence_id FROM memory_links ORDER BY id",
        )
        .all(),
    ).toEqual([
      { decision_id: 1, task_id: null, evidence_id: "plain" },
      { decision_id: 1, task_id: null, evidence_id: "changed" },
      // The masked link now names the evidence by its own id; a link to
      // evidence the store does not hold is kept.
      { decision_id: 2, task_id: null, evidence_id: "local-token-alpha" },
      { decision_id: 2, task_id: null, evidence_id: "gone" },
      { decision_id: 2, task_id: null, evidence_id: "plain" },
      // The same evidence, linked plain and masked, is one link.
      { decision_id: null, task_id: 1, evidence_id: "local-token-alpha" },
    ]);

    migrate(db);
    expect(db.prepare("SELECT COUNT(*) FROM memory_links").pluck().get()).toBe(
      6,
    );
  });

  it("refuses a link that names no record, or one that does not exist", () => {
    migrate(db);
    expect(() =>
      db.prepare("INSERT INTO memory_links (evidence_id) VALUES ('x')").run(),
    ).toThrow(/CHECK constraint/);
    expect(() =>
      db
        .prepare(
          "INSERT INTO memory_links (decision_id, evidence_id) VALUES (9, 'x')",
        )
        .run(),
    ).toThrow(/FOREIGN KEY/);
  });

  it("adds reported provenance without losing ledger IDs or claim links", () => {
    db.exec(
      readFileSync(
        new URL("./fixtures/schema-v4.sql", import.meta.url),
        "utf8",
      ),
    );
    db.exec(`
      INSERT INTO ledger (id, task_id, kind, provenance, produced_by, created_at, command, exit_code, output_hash)
      VALUES (10, 'task', 'check', 'executed', 'tester', 'then', 'npm test', 0, 'digest');
      INSERT INTO ledger (id, task_id, kind, provenance, produced_by, created_at, text)
      VALUES (20, 'task', 'claim', 'inferred', 'tester', 'then', 'tests pass');
      INSERT INTO ledger_claim_checks VALUES (20, 10);
    `);
    const entries = db.prepare("SELECT * FROM ledger ORDER BY id").all();
    migrate(db);
    expect(db.prepare("SELECT * FROM ledger ORDER BY id").all()).toEqual(
      entries.map((entry) => ({ ...(entry as object), execution_json: null })),
    );
    expect(db.prepare("SELECT * FROM ledger_claim_checks").all()).toEqual([
      { claim_id: 20, check_id: 10 },
    ]);
    expect(
      db
        .prepare(
          `
      INSERT INTO ledger (task_id, kind, provenance, produced_by, created_at, command, exit_code, output_hash)
      VALUES ('task', 'check', 'reported', 'verifier', 'now', 'npm test', 0, 'digest')
    `,
        )
        .run().lastInsertRowid,
    ).toBe(21);
    expect(db.pragma("foreign_key_check")).toEqual([]);
    migrate(db);
    expect(db.prepare("SELECT COUNT(*) FROM ledger").pluck().get()).toBe(3);
  });

  it("rolls back a failed upgrade and leaves version 1 usable", () => {
    db.exec(
      readFileSync(
        new URL("./fixtures/schema-v1.sql", import.meta.url),
        "utf8",
      ),
    );
    // The index conflict fails after the new table has been created.
    db.exec("CREATE INDEX recovery_log_task ON evidence(task_id)");
    const schema = db.prepare("SELECT * FROM sqlite_schema").all();
    expect(() => migrate(db)).toThrow();
    expect(db.pragma("user_version", { simple: true })).toBe(1);
    expect(db.prepare("SELECT * FROM sqlite_schema").all()).toEqual(schema);
    db.exec("DROP INDEX recovery_log_task");
    migrate(db);
    expect(db.prepare("SELECT * FROM recovery_log").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM ledger").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_decisions").all()).toEqual([]);
  });

  it("preserves existing records and their search terms when reopened", () => {
    migrate(db);
    const { lastInsertRowid } = db
      .prepare(
        `
      INSERT INTO evidence (
        id, kind, content, content_hash, source, extracted_at, provenance, produced_by, task_id
      ) VALUES (?, 'doc', ?, ?, ?, ?, 'observed', ?, ?)
    `,
      )
      .run(
        "original",
        "documentation",
        "hash",
        "{}",
        "2026-01-01T00:00:00Z",
        "tester",
        "task",
      );
    db.prepare("INSERT INTO evidence_fts(rowid, content) VALUES (?, ?)").run(
      lastInsertRowid,
      "documentation",
    );

    db.close();
    db = new Database(join(directory, "agenthead.db"));
    migrate(db);

    expect(
      db
        .prepare(
          `
        SELECT evidence.id FROM evidence JOIN evidence_fts ON evidence.rowid = evidence_fts.rowid
        WHERE evidence_fts MATCH ?
      `,
        )
        .all("documentation"),
    ).toEqual([{ id: "original" }]);
  });

  it("rolls back all schema changes if a migration fails partway", () => {
    db.exec("CREATE TABLE evidence_fts (already_here TEXT)");
    expect(() => migrate(db)).toThrow();
    expect(db.pragma("user_version", { simple: true })).toBe(0);
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE type = 'table'").all(),
    ).toEqual([{ name: "evidence_fts" }]);
  });

  it("rejects a newer database and preserves its version", () => {
    db.pragma("user_version = 999");
    expect(() => migrate(db)).toThrow(
      /unsupported evidence database version 999/i,
    );
    expect(db.pragma("user_version", { simple: true })).toBe(999);
    expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
  });
});
