import { mkdtempSync, rmSync } from "node:fs";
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

  it("creates the evidence table and FTS5 index in an empty database", () => {
    expect(db.pragma("user_version", { simple: true })).toBe(0);
    migrate(db);
    expect(db.pragma("user_version", { simple: true })).toBe(1);
    expect(db.prepare("SELECT id FROM evidence").all()).toEqual([]);
    expect(
      db
        .prepare("SELECT rowid FROM evidence_fts WHERE evidence_fts MATCH ?")
        .all("query"),
    ).toEqual([]);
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
