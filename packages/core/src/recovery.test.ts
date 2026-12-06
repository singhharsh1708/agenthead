import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  BlobCorruptedError,
  BlobNotFoundError,
  EvidenceStore,
  RecoveryNotFoundError,
  RecoveryStaleError,
} from "./index.js";

const metadata = {
  source: { type: "command", command: "runner", exit_code: 1 },
  provenance: "executed",
  produced_by: "runner",
  task_id: "recovery",
} as const;

describe("evidence recovery", () => {
  let project: string;
  let store: EvidenceStore;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "agenthead-recovery-"));
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    vi.useRealTimers();
    store.close();
    rmSync(project, { recursive: true, force: true, maxRetries: 10 });
  });

  function recoveryLog() {
    const db = new Database(join(project, ".agenthead", "agenthead.db"), {
      readonly: true,
    });
    try {
      return db
        .prepare(
          "SELECT handle, compressor, task_id, timestamp FROM recovery_log ORDER BY id",
        )
        .all();
    } finally {
      db.close();
    }
  }

  it("gives identical stored bytes the same durable handle", () => {
    const text = "\uFEFFcafé\r\n🍎\nlast line";
    const bytes = Buffer.from(text);
    const inline = store.put({ ...metadata, kind: "doc", content: text });
    const blob = store.put({ ...metadata, kind: "tool_output", raw: bytes });
    const { handle } = store.getOriginal(inline.id);
    expect(store.getOriginal(blob.id).handle).toBe(handle);
    expect(handle).toBe(`sha256:${blob.blob_hash}:0:${bytes.length}`);
    store.close();
    store = new EvidenceStore(project);
    expect(store.recover(handle)).toEqual(bytes);
    expect(store.getOriginal(inline.id).handle).toBe(handle);
    expect(store.get(inline.id)).toEqual(inline);
  });

  it("supports byte ranges and empty snapshots", () => {
    const bytes = Buffer.from([0, 255, 128, 13, 10]);
    const record = store.put({ ...metadata, kind: "tool_output", raw: bytes });
    expect(store.recover(`sha256:${record.blob_hash}:1:3`)).toEqual(
      bytes.subarray(1, 3),
    );
    const empty = store.put({ ...metadata, kind: "doc", content: "" });
    expect(store.recover(store.getOriginal(empty.id).handle)).toEqual(
      Buffer.alloc(0),
    );
  });

  it("validates handles and detects damage outside the requested range", () => {
    const record = store.put({ ...metadata, kind: "doc", content: "status" });
    const { handle } = store.getOriginal(record.id);
    for (const range of [
      "0:7",
      "3:2",
      "0:1.5",
      "-1:3",
      "0:9007199254740993",
      "0:2:4",
    ]) {
      expect(() =>
        store.recover(`sha256:${record.content_hash}:${range}`),
      ).toThrow();
    }
    expect(() => store.recover("../agenthead.db")).toThrow(
      "Invalid recovery handle",
    );
    const hash = record.content_hash;
    writeFileSync(
      join(project, ".agenthead", "blobs", hash.slice(0, 2), hash),
      "statUs",
    );
    expect(() => store.recover(handle.replace(/:6$/, ":2"))).toThrow(
      expect.objectContaining({
        name: "RecoveryStaleError",
        reason: "integrity",
        handle: handle.replace(/:6$/, ":2"),
        cause: expect.any(BlobCorruptedError),
      }),
    );
    expect(() => store.recover(handle)).toThrow(RecoveryStaleError);
  });

  it("raises a typed error when the original has been removed", () => {
    const record = store.put({ ...metadata, kind: "doc", content: "original" });
    const { handle } = store.getOriginal(record.id);
    rmSync(
      join(
        project,
        ".agenthead",
        "blobs",
        record.content_hash.slice(0, 2),
        record.content_hash,
      ),
    );
    expect(() => store.recover(handle)).toThrow(RecoveryNotFoundError);
    expect(() => store.recover(handle)).toThrow(
      expect.objectContaining({
        handle,
        message: expect.stringContaining("missing from the archive"),
        cause: expect.any(BlobNotFoundError),
      }),
    );
    expect(store.recoveryStats()).toEqual({
      byCompressor: [{ compressor: null, count: 2 }],
      byTask: [{ taskId: null, count: 2 }],
    });
  });

  it("declines to issue an immediately unrecoverable handle", () => {
    store.close();
    store = new EvidenceStore(project, {
      secretFilter: {
        patterns: [{ type: "internal", pattern: /X|(?<=\])x/g }],
      },
    });
    const record = store.put({
      ...metadata,
      kind: "tool_output",
      raw: Buffer.from("Xxxxx"),
    });
    expect(() => store.getOriginal(record.id)).toThrow(
      "unstable under the current secret policy",
    );
  });

  it("issues new handles when a stronger policy changes the readable snapshot", () => {
    const text = "message: legacy-value";
    const record = store.put({
      ...metadata,
      kind: "tool_output",
      raw: Buffer.from(text),
    });
    const oldHandle = store.getOriginal(record.id).handle;
    store.close();
    store = new EvidenceStore(project, {
      secretFilter: {
        patterns: [{ type: "internal", pattern: /legacy-value/ }],
      },
    });
    expect(() => store.recover(oldHandle)).toThrow("current secret policy");
    expect(() => store.recover(oldHandle)).toThrow(RecoveryStaleError);
    expect(() => store.recover(oldHandle)).toThrow(
      expect.objectContaining({ handle: oldHandle, reason: "secret-policy" }),
    );
    const { handle } = store.getOriginal(record.id);
    expect(handle).not.toBe(oldHandle);
    expect(store.recover(handle).toString()).toBe(
      "message: [REDACTED:internal]",
    );
  });

  it("durably logs every call with optional labels and the call time", () => {
    const timestamp = "2026-12-04T12:30:00.123Z";
    vi.useFakeTimers();
    vi.setSystemTime(new Date(timestamp));
    const record = store.put({ ...metadata, kind: "doc", content: "original" });
    const { handle } = store.getOriginal(record.id);
    store.recover(handle, { taskId: "task-1", compressor: "duplicates" });
    vi.setSystemTime(new Date("2026-12-04T12:31:00.456Z"));
    store.recover(handle);
    expect(() => store.recover("bad-handle", { taskId: "task-2" })).toThrow(
      TypeError,
    );
    expect(() =>
      store.recover(handle.replace(/:8$/, ":9"), { compressor: "diffs" }),
    ).toThrow(RangeError);

    const later = "2026-12-04T12:31:00.456Z";
    const expected = [
      { handle, compressor: "duplicates", task_id: "task-1", timestamp },
      { handle, compressor: null, task_id: null, timestamp: later },
      {
        handle: "bad-handle",
        compressor: null,
        task_id: "task-2",
        timestamp: later,
      },
      {
        handle: handle.replace(/:8$/, ":9"),
        compressor: "diffs",
        task_id: null,
        timestamp: later,
      },
    ];
    expect(recoveryLog()).toEqual(expected);
    store.close();
    store = new EvidenceStore(project);
    expect(recoveryLog()).toEqual(expected);
  });

  it("counts repeated, failed and unlabeled calls per compressor and task across reopens", () => {
    expect(store.recoveryStats()).toEqual({ byCompressor: [], byTask: [] });
    const record = store.put({ ...metadata, kind: "doc", content: "original" });
    const { handle } = store.getOriginal(record.id);
    store.recover(handle, { compressor: "logs", taskId: "task-a" });
    store.recover(handle, { compressor: "logs", taskId: "task-b" });
    store.recover(handle, { compressor: "diffs", taskId: "task-a" });
    store.recover(handle);
    expect(() =>
      store.recover("invalid", { compressor: "logs", taskId: "task-a" }),
    ).toThrow();
    const expected = {
      byCompressor: [
        { compressor: null, count: 1 },
        { compressor: "diffs", count: 1 },
        { compressor: "logs", count: 3 },
      ],
      byTask: [
        { taskId: null, count: 1 },
        { taskId: "task-a", count: 3 },
        { taskId: "task-b", count: 1 },
      ],
    };
    expect(store.recoveryStats()).toEqual(expected);
    expect(store.recoveryStats()).toEqual(expected);
    store.close();
    store = new EvidenceStore(project);
    expect(store.recoveryStats()).toEqual(expected);
    expect(recoveryLog()).toHaveLength(5);
  });

  it("shares stats between store connections while keeping projects independent", () => {
    const other = new EvidenceStore(project);
    const separate = new EvidenceStore(join(project, "separate"));
    try {
      const hash = store.archiveRaw(Buffer.from("original"));
      const handle = `sha256:${hash}:0:8`;
      store.recover(handle, { compressor: "logs", taskId: "task" });
      other.recover(handle, { compressor: "logs", taskId: "task" });
      expect(store.recoveryStats()).toEqual({
        byCompressor: [{ compressor: "logs", count: 2 }],
        byTask: [{ taskId: "task", count: 2 }],
      });
      expect(other.recoveryStats()).toEqual(store.recoveryStats());
      expect(separate.recoveryStats()).toEqual({
        byCompressor: [],
        byTask: [],
      });
    } finally {
      other.close();
      separate.close();
    }
  });

  it("filters recovery metadata and invalid handles before logging them", () => {
    expect(() =>
      store.recover("password=FakePass1", {
        compressor: "password=FakePass2",
        taskId: "password=FakePass3",
      }),
    ).toThrow(TypeError);
    expect(recoveryLog()).toEqual([
      {
        handle: "password=[REDACTED:credential]",
        compressor: "password=[REDACTED:credential]",
        task_id: "password=[REDACTED:credential]",
        timestamp: expect.any(String),
      },
    ]);
    expect(store.recoveryStats()).toEqual({
      byCompressor: [
        { compressor: "password=[REDACTED:credential]", count: 1 },
      ],
      byTask: [{ taskId: "password=[REDACTED:credential]", count: 1 }],
    });
  });

  it("combines historical stats labels redacted by a stronger read policy", () => {
    const hash = store.archiveRaw(Buffer.from("original"));
    const handle = `sha256:${hash}:0:8`;
    for (const label of ["worker-east", "worker-west", "worker-east"]) {
      store.recover(handle, { compressor: label, taskId: label });
    }
    store.close();
    store = new EvidenceStore(project, {
      secretFilter: {
        patterns: [{ type: "internal", pattern: /worker-(east|west)/ }],
      },
    });
    expect(store.recoveryStats()).toEqual({
      byCompressor: [{ compressor: "[REDACTED:internal]", count: 3 }],
      byTask: [{ taskId: "[REDACTED:internal]", count: 3 }],
    });
  });
});
