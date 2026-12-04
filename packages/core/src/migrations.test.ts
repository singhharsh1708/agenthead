import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { migrate } from "./migrations.js";

describe("evidence database migrations", () => {
  let directory: string;
  let db: Database.Database;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "cortex-migrations-"));
    db = new Database(join(directory, "cortex.db"));
  });

  afterEach(() => {
    if (db.open) db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("creates evidence, FTS5, recovery logging, the ledger and project memory in an empty database", () => {
    expect(db.pragma("user_version", { simple: true })).toBe(0);
    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(4);
    expect(db.prepare("SELECT id FROM evidence").all()).toEqual([]);
    expect(db.prepare("SELECT * FROM recovery_log").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM ledger").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_decisions").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_tasks").all()).toEqual([]);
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
    expect(db.pragma("user_version", { simple: true })).toBe(4);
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

  it("adds the ledger and project memory to a version 2 database without touching its records", () => {
    migrate(db);
    db.exec(`
      DROP TABLE memory_tasks; DROP TABLE memory_decisions;
      DROP TABLE ledger_claim_checks; DROP TABLE ledger;
    `);
    db.pragma("user_version = 2");
    db.prepare(
      "INSERT INTO recovery_log (handle, compressor, task_id, timestamp) VALUES (?, ?, ?, ?)",
    ).run("handle", "logs", "task", "2026-01-02T00:00:00.000Z");

    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(4);
    expect(db.prepare("SELECT handle FROM recovery_log").all()).toEqual([
      { handle: "handle" },
    ]);
    expect(db.prepare("SELECT id FROM ledger").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_tasks").all()).toEqual([]);
  });

  it("adds project memory to a version 3 database without touching its records", () => {
    migrate(db);
    db.exec("DROP TABLE memory_tasks; DROP TABLE memory_decisions");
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
    expect(db.pragma("user_version", { simple: true })).toBe(4);
    expect(db.prepare("SELECT * FROM evidence").all()).toEqual(evidence);
    expect(db.prepare("SELECT * FROM ledger").all()).toEqual(ledger);
    expect(db.prepare("SELECT id FROM memory_decisions").all()).toEqual([]);
    expect(db.prepare("SELECT id FROM memory_tasks").all()).toEqual([]);
    db.prepare(
      `INSERT INTO memory_tasks (title, status, notes, links, created_at, updated_at)
       VALUES ('Ship', 'open', '', '[]', 'now', 'now')`,
    ).run();

    migrate(db);
    expect(db.prepare("SELECT title FROM memory_tasks").all()).toEqual([
      { title: "Ship" },
    ]);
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
    db = new Database(join(directory, "cortex.db"));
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
