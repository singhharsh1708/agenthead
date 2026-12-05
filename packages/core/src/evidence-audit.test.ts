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
  directory = mkdtempSync(join(tmpdir(), "cortex-row-audit-"));
  path = join(directory, "cortex.db");
  db = new Database(path);
  db.pragma("journal_mode = WAL");
  db.exec(`
    CREATE TABLE numbered (id INTEGER PRIMARY KEY, value TEXT, raw BLOB);
    CREATE TABLE content_addressed (id TEXT PRIMARY KEY, value TEXT);
    CREATE TABLE links (parent TEXT, child TEXT, value TEXT, PRIMARY KEY(parent, child));
    INSERT INTO numbered VALUES (9007199254740993, 'original', X'00FF');
    INSERT INTO content_addressed VALUES ('z', 'original');
    INSERT INTO links VALUES ('a', 'b', 'original');
  `);
});
afterEach(() => {
  db.close();
  rmSync(directory, { recursive: true, force: true });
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
