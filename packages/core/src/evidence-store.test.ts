import { symlinkSync } from "../../../test/helpers.js";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { setImmediate } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import Database from "better-sqlite3";
import {
  BlobNotFoundError,
  EvidenceStore,
  InvalidQueryError,
  OutsideProjectError,
  SourceNotFoundError,
  StoreSourceError,
} from "./index.js";

const doc = {
  kind: "doc",
  content: "A durable café record.",
  source: { type: "url", url: "https://example.org/guide" },
  provenance: "observed",
  produced_by: "indexer",
  task_id: "task-1",
} as const;

const tool = {
  kind: "tool_output",
  source: { type: "command", command: "npm test", exit_code: 1 },
  provenance: "executed",
  produced_by: "runner",
  task_id: "task-2",
} as const;

function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

describe("EvidenceStore", () => {
  let project: string;
  let store: EvidenceStore;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "agenthead-project-"));
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  });

  it.each(["query", "exact ID"])(
    "refreshes masked legacy IDs retrieved by %s under a stricter filter",
    (lookup) => {
      writeFileSync(join(project, "source.ts"), "legacyanchor original");
      const legacy = store.put({
        ...doc,
        id: "local-token-legacy",
        kind: "source",
        content: "legacyanchor original",
        source: { type: "file", path: "source.ts", start_line: 1, end_line: 1 },
      });
      store.close();
      store = new EvidenceStore(project, {
        secretFilter: {
          patterns: [{ type: "local-token", pattern: /local-token-[a-z]+/ }],
        },
      });
      const displayed = store.get(legacy.id)!.id;
      expect(displayed).toMatch(/^\[REDACTED:evidence-id\]:/);
      writeFileSync(join(project, "source.ts"), "changed");
      const records =
        lookup === "query"
          ? store.searchTasks(["legacyanchor"])
          : store.searchTasks([], [displayed]);
      expect(records).toEqual([
        expect.objectContaining({ id: displayed, stale: true }),
      ]);
      expect(store.get(legacy.id)?.stale).toBe(true);
    },
  );

  it("reports evidence counts by kind and staleness", () => {
    expect(store.stats()).toEqual({ total: 0, stale: 0, byKind: {} });
    const path = join(project, "source.ts");
    writeFileSync(path, "export {};\n");
    store.put(doc);
    store.put(doc);
    store.put({
      kind: "source",
      content: "export {};",
      source: { type: "file", path: "source.ts", start_line: 1, end_line: 1 },
      provenance: "observed",
      produced_by: "indexer",
      task_id: "task-1",
    });
    writeFileSync(path, "changed\n");
    store.markStale("source.ts");
    expect(store.stats()).toEqual({
      total: 3,
      stale: 1,
      byKind: { doc: 2, source: 1 },
    });
  });

  it("persists complete evidence across reopens and keeps projects independent", () => {
    const record = store.put(doc);
    expect(statSync(join(project, ".agenthead", "agenthead.db")).isFile()).toBe(
      true,
    );
    expect(record).toEqual({
      ...doc,
      id: expect.stringMatching(/^[a-f0-9-]{36}$/i),
      extracted_at: expect.any(String),
      content_hash: sha256(doc.content),
      blob_hash: null,
      stale: false,
    });
    expect(new Date(record.extracted_at).toISOString()).toBe(
      record.extracted_at,
    );
    expect(store.get("unknown")).toBeUndefined();
    store.close();
    store = new EvidenceStore(project);
    expect(store.get(record.id)).toEqual(record);
    expect(store.search("durable")).toEqual([record]);

    const second = join(project, "second");
    mkdirSync(second);
    const other = new EvidenceStore(second);
    try {
      expect(other.get(record.id)).toBeUndefined();
      expect(other.search("durable")).toEqual([]);
    } finally {
      other.close();
    }
  });

  it("runs the database in WAL mode", () => {
    // The journal mode is stored in the database file, so a fresh connection sees it.
    const probe = new Database(join(project, ".agenthead", "agenthead.db"), {
      readonly: true,
    });
    try {
      expect(probe.pragma("journal_mode", { simple: true })).toBe("wal");
    } finally {
      probe.close();
    }
  });

  it("inspects safely while another process inserts and checkpoints WAL data", async () => {
    const sqlite = createRequire(import.meta.url).resolve("better-sqlite3");
    const child = spawn(
      process.execPath,
      [
        "-e",
        `const Database = require(${JSON.stringify(sqlite)});
        const db = new Database(process.argv[1], { timeout: 50 });
        db.pragma('wal_autocheckpoint = 0');
        const insert = db.prepare('INSERT INTO recovery_log(handle, timestamp) VALUES (?, ?)');
        const prune = db.prepare('DELETE FROM recovery_log WHERE id <= ?');
        let rows = 0;
        let batches = 0;
        const write = db.transaction(() => {
          for (let i = 0; i < 32; i++) insert.run('x'.repeat(4096), String(++rows));
          prune.run(rows - 256);
        });
        function step() {
          write();
          db.pragma(++batches % 2 ? 'wal_checkpoint(PASSIVE)' : 'wal_checkpoint(TRUNCATE)');
          process.send(batches);
          setImmediate(step);
        }
        for (let i = 0; i < 8; i++) write();
        step();`,
        join(project, ".agenthead", "agenthead.db"),
      ],
      { stdio: ["ignore", "ignore", "pipe", "ipc"] },
    );
    let stderr = "";
    let batches = 0;
    child.stderr!.setEncoding("utf8").on("data", (chunk) => (stderr += chunk));
    child.on("message", (count: number) => (batches = count));
    const closed = new Promise<void>((resolve) =>
      child.once("close", () => resolve()),
    );
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("Writer startup timed out")),
          3000,
        );
        child.once("message", () => {
          clearTimeout(timer);
          resolve();
        });
        child.once("error", (error) => {
          clearTimeout(timer);
          reject(error);
        });
        child.once("exit", (code) => {
          clearTimeout(timer);
          reject(new Error(`Writer exited (${code}): ${stderr}`));
        });
      });
      const before = batches;
      // The child keeps writing even during each synchronous integrity_check.
      for (let i = 0; i < 100; i++) {
        expect(EvidenceStore.inspect(project).integrity).toEqual(["ok"]);
        await setImmediate();
      }
      expect(batches).toBeGreaterThan(before);
      expect(child.exitCode, stderr).toBeNull();
      expect(stderr).toBe("");
    } finally {
      child.kill("SIGKILL");
      await closed;
    }
  }, 15_000);

  it("preserves supplied metadata and supports FTS5 phrases and operators", () => {
    const match = store.put({
      ...doc,
      id: "decision-1",
      kind: "decision",
      provenance: "inferred",
      extracted_at: "2026-01-15T20:10:00.000Z",
      content: "A rollback closes the migration window.",
    });
    store.put({
      ...doc,
      content: "A rollback closes the migration testing window.",
    });
    store.put({ ...doc, content: "Schedule a migration window." });
    expect(store.get("decision-1")).toMatchObject({
      kind: "decision",
      extracted_at: "2026-01-15T20:10:00.000Z",
      provenance: "inferred",
    });
    expect(store.searchRaw('"migration window" AND rollback')).toEqual([match]);
    expect(store.search("unrelated")).toEqual([]);
  });

  it.each([
    '"',
    'hello"',
    "(hello",
    "hello AND (",
    "*",
    "- hello",
    "better-sqlite3",
    'say "hello',
    "col:hello",
    "hello NEAR(",
  ])("search never throws on ordinary text: %j", (query) => {
    expect(() => store.search(query)).not.toThrow();
    expect(() => store.searchRaw(query)).toThrow(InvalidQueryError);
  });

  it("search treats NUL bytes as word breaks and searchRaw reports them as InvalidQueryError", () => {
    const match = store.put({ ...doc, content: "the rollback window" });
    const pair = store.put({ ...doc, content: "zebra alpha" });
    expect(store.search("zebra\0alpha")).toEqual([pair]);
    expect(store.search("alpha\0\0zebra")).toEqual([pair]);
    expect(store.search("roll\0back")).toEqual([]);
    expect(store.search("\0rollback\0")).toEqual([match]);
    expect(store.search("\0")).toEqual([]);
    expect(() => store.searchRaw("roll\0back")).toThrow(InvalidQueryError);
    expect(() => store.searchRaw('"roll\0back"')).toThrow(InvalidQueryError);
  });

  it("search matches tokens literally", () => {
    const quoted = store.put({ ...doc, content: 'She said "hello" today' });
    const hyphen = store.put({
      ...doc,
      content: "Uses better-sqlite3 for storage",
    });
    const keyword = store.put({ ...doc, content: "this and that" });
    store.put({ ...doc, content: "unrelated words" });
    expect(store.search('"hello"')).toEqual([quoted]);
    expect(store.search('hello"')).toEqual([quoted]);
    expect(store.search("(hello")).toEqual([quoted]);
    expect(store.search("- hello")).toEqual([quoted]);
    expect(store.search("better-sqlite3")).toEqual([hyphen]);
    // AND is a plain word here, not an operator.
    expect(store.search("hello AND (")).toEqual([]);
    expect(store.search("this AND that")).toEqual([keyword]);
    expect(store.search("*")).toEqual([]);
    expect(store.search("")).toEqual([]);
    expect(new Set(store.searchRaw("hello OR that"))).toEqual(
      new Set([quoted, keyword]),
    );
    expect(store.searchRaw("   ")).toEqual([]);
  });

  it("indexes archived text and retains binary tool output verbatim", () => {
    const rawText = Buffer.from("⚙️  runner checksum failed\r\n");
    const hash = store.archiveRaw(rawText);
    const textResult = store.put({ ...tool, blob_hash: hash });
    expect(textResult).toMatchObject({
      ...tool,
      content: null,
      blob_hash: sha256(rawText),
      content_hash: sha256(rawText),
    });
    const bytes = Buffer.concat([
      Buffer.from("binarymarker"),
      Buffer.from([0, 255, 13, 10, 128]),
    ]);
    const binary = store.put({ ...tool, raw: bytes });
    expect(binary).toMatchObject({
      content: null,
      blob_hash: sha256(bytes),
      content_hash: sha256(bytes),
    });
    store.close();
    store = new EvidenceStore(project);
    expect(store.get(binary.id)).toEqual(binary);
    expect(store.readRaw(sha256(bytes))).toEqual(bytes);
    expect(store.readRaw(hash)).toEqual(rawText);
    expect(store.search("checksum")).toEqual([textResult]);
    expect(store.search("binarymarker")).toEqual([]);
  });

  it("archives raw output before a failed insert and leaves existing evidence intact", () => {
    const existing = store.put({ ...doc, id: "existing" });
    const bytes = Buffer.from([0, 13, 255, 10]);
    expect(() => store.put({ ...tool, id: existing.id, raw: bytes })).toThrow();
    expect(store.readRaw(sha256(bytes))).toEqual(bytes);
    expect(store.get(existing.id)).toEqual(existing);
    expect(store.search("durable")).toEqual([existing]);

    const missing = "0".repeat(64);
    expect(() =>
      store.put({ ...tool, id: "absent", blob_hash: missing }),
    ).toThrow(BlobNotFoundError);
    expect(() =>
      store.put({ ...tool, id: "absent", blob_hash: missing }),
    ).toThrow(`No archived blob with hash ${missing}`);
    expect(store.get("absent")).toBeUndefined();
  });

  it("readRaw reports a missing blob with BlobNotFoundError", () => {
    const missing = "0".repeat(64);
    expect(() => store.readRaw(missing)).toThrow(BlobNotFoundError);
    expect(() => store.readRaw(missing)).toThrow(
      expect.objectContaining({ hash: missing }),
    );
  });

  describe("file sources outside the project", () => {
    let outside: string;
    beforeEach(() => {
      outside = mkdtempSync(join(tmpdir(), "agenthead-outside-"));
      writeFileSync(join(outside, "secret.txt"), "outside secret");
      mkdirSync(join(project, "sub"));
      writeFileSync(join(project, "inside.txt"), "inside");
    });
    afterEach(() =>
      rmSync(outside, { recursive: true, force: true, maxRetries: 10 }),
    );

    const fromFile = (path: string) =>
      ({
        ...doc,
        kind: "source",
        source: { type: "file", path, start_line: 1, end_line: 1 },
      }) as const;

    it.each([
      ["a .. escape", () => "../" + basename(outside) + "/secret.txt"],
      ["a bare .. escape", () => "../secret.txt"],
      ["an absolute path", () => join(outside, "secret.txt")],
      [
        "a symlink to an outside file",
        () => {
          symlinkSync(join(outside, "secret.txt"), join(project, "link.txt"));
          return "link.txt";
        },
      ],
      [
        "a symlink to an outside directory",
        () => {
          symlinkSync(outside, join(project, "linkdir"));
          return "linkdir/secret.txt";
        },
      ],
      ["the project root itself", () => "."],
    ])("rejects %s", (_, makePath) => {
      const path = makePath();
      expect(() => store.put(fromFile(path))).toThrow(OutsideProjectError);
      expect(() => store.put(fromFile(path))).toThrow(
        expect.objectContaining({ name: "OutsideProjectError", path }),
      );
      expect(store.search("durable")).toEqual([]);
    });

    it("accepts paths and symlinks that stay inside the project", () => {
      symlinkSync(join(project, "inside.txt"), join(project, "sub", "link"));
      for (const path of [
        "inside.txt",
        "sub/../inside.txt",
        join(project, "inside.txt"),
        "sub/link",
      ]) {
        expect(store.put(fromFile(path)).source).toMatchObject({ path });
      }
    });
  });

  describe("sources inside .agenthead", () => {
    const fromFile = (path: string) =>
      ({
        ...doc,
        kind: "source",
        source: { type: "file", path, start_line: 1, end_line: 1 },
      }) as const;

    it.each([
      ".agenthead/agenthead.db",
      "./.agenthead/blobs",
      "sub/../.agenthead/agenthead.db",
      ".AGENTHEAD/agenthead.db",
      "via-link/agenthead.db",
      "link-to-db",
    ])("rejects %s", (path) => {
      symlinkSync(join(project, ".agenthead"), join(project, "via-link"));
      symlinkSync(
        join(project, ".agenthead", "agenthead.db"),
        join(project, "link-to-db"),
      );
      mkdirSync(join(project, "sub"));
      const absolute = join(project, path);
      for (const candidate of [path, absolute]) {
        expect(() => store.put(fromFile(candidate))).toThrow(StoreSourceError);
      }
      expect(() => store.markStale(path)).toThrow(StoreSourceError);
      expect(store.search("durable")).toEqual([]);
    });

    it("reports the offending path and still accepts lookalike names", () => {
      expect(() => store.put(fromFile(".agenthead/agenthead.db"))).toThrow(
        expect.objectContaining({
          name: "StoreSourceError",
          path: ".agenthead/agenthead.db",
        }),
      );
      mkdirSync(join(project, "pkg", ".agenthead"), { recursive: true });
      writeFileSync(join(project, "pkg", ".agenthead", "note.txt"), "x");
      writeFileSync(join(project, ".agenthead-notes.md"), "x");
      for (const path of ["pkg/.agenthead/note.txt", ".agenthead-notes.md"]) {
        expect(() => store.put(fromFile(path))).not.toThrow();
      }
    });
  });

  it("reports a missing file source with SourceNotFoundError", () => {
    mkdirSync(join(project, "dir"));
    writeFileSync(join(project, "file.txt"), "x");
    for (const path of [
      "missing.ts",
      "dir/missing.ts",
      "file.txt/below-a-file",
    ]) {
      const input = {
        ...doc,
        kind: "source",
        source: { type: "file", path, start_line: 1, end_line: 1 },
      } as const;
      expect(() => store.put(input)).toThrow(SourceNotFoundError);
      expect(() => store.put(input)).toThrow(
        expect.objectContaining({ name: "SourceNotFoundError", path }),
      );
    }
    expect(store.search("durable")).toEqual([]);
  });

  it("marks older file snapshots stale once and preserves their evidence and search results", () => {
    const path = join(project, "source.ts");
    writeFileSync(path, "line one\nold line two\n");
    const fromFile = {
      ...doc,
      kind: "source",
      content: "line one",
      source: { type: "file", path: "./source.ts", start_line: 1, end_line: 1 },
    } as const;
    const first = store.put(fromFile);
    const otherPath = join(project, "other.ts");
    writeFileSync(otherPath, "other text");
    const other = store.put({
      ...fromFile,
      content: "other text",
      source: { ...fromFile.source, path: otherPath },
    });
    expect(store.markStale(path)).toBe(0);

    // A change outside the extracted range changes the source snapshot.
    writeFileSync(path, "line one\nnew line two\n");
    const current = store.put({
      ...fromFile,
      source: { ...fromFile.source, path },
    });
    expect(store.markStale("source.ts")).toBe(1);
    expect(store.markStale(path)).toBe(0);
    expect(store.get(first.id)).toEqual({ ...first, stale: true });
    expect(store.get(current.id)).toEqual(current);
    expect(store.search('"line one"')).toEqual(
      expect.arrayContaining([{ ...first, stale: true }, current]),
    );
    rmSync(path);
    expect(store.markStale(path)).toBe(1);
    expect(store.get(current.id)).toEqual({ ...current, stale: true });
    expect(store.get(other.id)).toEqual(other);
  });

  describe("staleness by real path", () => {
    const fromFile = (path: string) =>
      ({
        ...doc,
        kind: "source",
        content: "line one",
        source: { type: "file", path, start_line: 1, end_line: 1 },
      }) as const;
    let real: string;
    beforeEach(() => {
      real = join(project, "pkg", "real.ts");
      mkdirSync(join(project, "pkg"));
      writeFileSync(real, "line one\n");
      symlinkSync(real, join(project, "link.ts"));
    });

    it("marks a record added through a symlink when the real path changes", () => {
      const record = store.put(fromFile("link.ts"));
      writeFileSync(real, "line one\nline two\n");
      expect(store.markStale("pkg/real.ts")).toBe(1);
      expect(store.get(record.id)).toMatchObject({ stale: true });
    });

    it("marks a record added by real path when the symlink is named", () => {
      const record = store.put(fromFile("pkg/real.ts"));
      writeFileSync(real, "line one\nline two\n");
      expect(store.markStale("link.ts")).toBe(1);
      expect(store.get(record.id)).toMatchObject({ stale: true });
    });

    it("keeps the source as the caller wrote it", () => {
      const record = store.put(fromFile("link.ts"));
      expect(record.source).toMatchObject({ path: "link.ts" });
    });

    it.each([
      ["hashed", (path: string) => "\0" + sha256(path)],
      ["plain", (path: string) => path],
    ])("still marks rows stored under the requested path (%s)", (_, key) => {
      const record = store.put(fromFile("link.ts"));
      store.close();
      const raw = new Database(join(project, ".agenthead", "agenthead.db"));
      raw
        .prepare("UPDATE evidence SET source_path = ? WHERE id = ?")
        .run(key("link.ts"), record.id);
      raw.close();
      store = new EvidenceStore(project);
      writeFileSync(real, "line one\nline two\n");
      expect(store.markStale("link.ts")).toBe(1);
      expect(store.get(record.id)).toMatchObject({ stale: true });
    });
  });

  it("keeps a record stale even if its source file returns to the old content", () => {
    const path = join(project, "revert.ts");
    writeFileSync(path, "original\n");
    const record = store.put({
      ...doc,
      kind: "source",
      content: "original",
      source: { type: "file", path, start_line: 1, end_line: 1 },
    });
    writeFileSync(path, "changed\n");
    expect(store.markStale(path)).toBe(1);

    // Evidence is immutable: restoring the file must not make the record fresh again.
    writeFileSync(path, "original\n");
    expect(store.markStale(path)).toBe(0);
    expect(store.get(record.id)).toEqual({ ...record, stale: true });
    expect(store.search("original")).toEqual([{ ...record, stale: true }]);
  });
});
