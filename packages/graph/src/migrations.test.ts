import Database from "better-sqlite3";
import { describe, expect, it } from "vitest";
import { migrate } from "./migrations.js";

describe("graph migrations", () => {
  it("is idempotent and cascades file deletion to graph entries", () => {
    const db = new Database(":memory:");
    try {
      db.pragma("foreign_keys = ON");
      migrate(db);
      db.prepare(
        "INSERT INTO graph_files VALUES ('a.ts', 'hash', 'typescript', 'v1', 0)",
      ).run();
      db.prepare(
        "INSERT INTO graph_entries(file, kind, name, data) VALUES ('a.ts', 'symbol', 'f', '{}')",
      ).run();
      migrate(db);
      expect(db.pragma("user_version", { simple: true })).toBe(1);
      expect(db.prepare("SELECT name FROM graph_entries").all()).toEqual([
        { name: "f" },
      ]);
      db.prepare("DELETE FROM graph_files").run();
      expect(db.prepare("SELECT * FROM graph_entries").all()).toEqual([]);
    } finally {
      db.close();
    }
  });
  it("rolls back schema and version together on failure", () => {
    const db = new Database(":memory:");
    try {
      db.exec("CREATE TABLE graph_entries (existing TEXT)");
      expect(() => migrate(db)).toThrow();
      expect(db.pragma("user_version", { simple: true })).toBe(0);
      expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([
        { name: "graph_entries" },
      ]);
    } finally {
      db.close();
    }
  });
  it("rejects a future version without changing it", () => {
    const db = new Database(":memory:");
    try {
      db.pragma("user_version = 99");
      expect(() => migrate(db)).toThrow(
        /Unsupported graph database version 99/,
      );
      expect(db.prepare("SELECT name FROM sqlite_schema").all()).toEqual([]);
    } finally {
      db.close();
    }
  });
});
