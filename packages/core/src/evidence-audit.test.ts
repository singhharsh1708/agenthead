import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, expect, it } from "vitest";
import { snapshotEvidenceRows } from "./evidence-audit.js";

let directory: string;
let path: string;
let db: Database.Database;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "agenthead-row-audit-"));
  path = join(directory, "agenthead.db");
  db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE numbered (id INTEGER PRIMARY KEY, value TEXT, raw BLOB);
    CREATE TABLE content_addressed (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE links (parent TEXT, child TEXT, value TEXT, PRIMARY KEY(parent, child));
    INSERT INTO numbered VALUES (9007199254740993, 'original', X'00FF');
    INSERT INTO content_addressed VALUES ('z', 'original');
    INSERT INTO links VALUES ('a', 'b', 'original');
    CREATE TABLE evidence (id TEXT PRIMARY KEY, content TEXT, stale INTEGER);
    INSERT INTO evidence VALUES ('fresh', 'original', 0), ('stale', 'original', 1);
    CREATE TABLE memory_tasks (
      id INTEGER PRIMARY KEY, title TEXT, status TEXT, notes TEXT,
      updated_at TEXT, links TEXT, created_at TEXT, extra TEXT
    );
    INSERT INTO memory_tasks VALUES (1, 'old', 'open', '', 'then', '[]', 'then', 'protected');
    CREATE TABLE memory_links (id INTEGER PRIMARY KEY, task_id INTEGER, evidence_id TEXT);
    INSERT INTO memory_links VALUES (1, 1, 'fresh');
    CREATE TABLE memory_decisions (id INTEGER PRIMARY KEY, title TEXT);
    INSERT INTO memory_decisions VALUES (1, 'original');
  `);
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
});

it("allows appends in every table through WAL writes and checkpoints, including nonnumeric IDs", () => {
  const before = snapshotEvidenceRows(path);
  db.exec(`
    INSERT INTO numbered VALUES (9007199254740994, 'appended', X'FFFF');
    INSERT INTO content_addressed VALUES ('a', 'appended');
    INSERT INTO links VALUES ('a', 'c', 'appended');
  `);
  expect(snapshotEvidenceRows(path, before)).toEqual(before);
  db.pragma("wal_checkpoint(TRUNCATE)");
  expect(snapshotEvidenceRows(path, before)).toEqual(before);
});

it.each(["numbered", "content_addressed", "links"])(
  "detects edits and deletions of existing rows in %s",
  (table) => {
    const before = snapshotEvidenceRows(path);
    db.exec(`UPDATE ${table} SET value = 'rewritten'`);
    expect(snapshotEvidenceRows(path, before).tables.get(table)?.hash).not.toBe(
      before.tables.get(table)!.hash,
    );
    db.exec(`UPDATE ${table} SET value = 'original'`);
    expect(snapshotEvidenceRows(path, before)).toEqual(before);
    db.exec(`DELETE FROM ${table}`);
    expect(snapshotEvidenceRows(path, before).tables.get(table)?.hash).not.toBe(
      before.tables.get(table)!.hash,
    );
  },
);

it("detects binary edits, insertions below the old maximum and dropped tables", () => {
  const before = snapshotEvidenceRows(path);
  db.exec("UPDATE numbered SET raw = X'00FE'");
  expect(
    snapshotEvidenceRows(path, before).tables.get("numbered")?.hash,
  ).not.toBe(before.tables.get("numbered")!.hash);
  db.exec(
    "UPDATE numbered SET raw = X'00FF'; INSERT INTO numbered VALUES (1, 'backfilled', NULL)",
  );
  expect(
    snapshotEvidenceRows(path, before).tables.get("numbered")?.hash,
  ).not.toBe(before.tables.get("numbered")!.hash);
  db.exec("DROP TABLE links");
  expect(snapshotEvidenceRows(path, before).schema).not.toBe(before.schema);
});

it("allows only AgentHead's mutable task fields, fresh-to-stale marking and appended memory links", () => {
  const before = snapshotEvidenceRows(path);
  db.exec(`
    UPDATE evidence SET stale = 1 WHERE id = 'fresh';
    UPDATE memory_tasks SET title = 'new', status = 'done', notes = 'finished',
      updated_at = 'now', links = '["stale"]';
    INSERT INTO memory_links VALUES (2, 1, 'stale');
  `);
  expect(snapshotEvidenceRows(path, before)).toEqual(before);
  // A new call must protect the stale state established by the previous call.
  const next = snapshotEvidenceRows(path);
  db.exec("UPDATE evidence SET stale = 0 WHERE id = 'fresh'");
  expect(snapshotEvidenceRows(path, next)).not.toEqual(next);
});

it.each([
  "UPDATE evidence SET stale = 0 WHERE id = 'stale'",
  "UPDATE evidence SET stale = 2 WHERE id = 'fresh'",
  "UPDATE evidence SET stale = NULL WHERE id = 'fresh'",
  "UPDATE evidence SET content = 'rewritten', stale = 1 WHERE id = 'fresh'",
  "UPDATE evidence SET id = 'renamed' WHERE id = 'fresh'",
  "DELETE FROM evidence WHERE id = 'fresh'",
  "UPDATE memory_tasks SET id = 2",
  "UPDATE memory_tasks SET created_at = 'now'",
  "UPDATE memory_tasks SET extra = 'rewritten'",
  "DELETE FROM memory_tasks",
  "UPDATE memory_links SET evidence_id = 'stale'",
  "UPDATE memory_links SET task_id = 2",
  "DELETE FROM memory_links",
  "UPDATE memory_decisions SET title = 'rewritten'",
  "ALTER TABLE memory_tasks ADD COLUMN injected TEXT",
  "PRAGMA user_version = 123",
  "PRAGMA application_id = 123",
])("rejects changes outside the allow-list: %s", (sql) => {
  const before = snapshotEvidenceRows(path);
  db.exec(sql);
  expect(snapshotEvidenceRows(path, before)).not.toEqual(before);
});
