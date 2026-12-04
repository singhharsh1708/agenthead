import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { BlobCorruptedError, EvidenceStore } from "./index.js";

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
    project = mkdtempSync(join(tmpdir(), "cortex-recovery-"));
    store = new EvidenceStore(project);
  });
  afterEach(() => {
    store.close();
    rmSync(project, { recursive: true, force: true });
  });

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
    expect(() => store.recover("../cortex.db")).toThrow(
      "Invalid recovery handle",
    );
    const hash = record.content_hash;
    writeFileSync(
      join(project, ".cortex", "blobs", hash.slice(0, 2), hash),
      "statUs",
    );
    expect(() => store.recover(handle.replace(/:6$/, ":2"))).toThrow(
      BlobCorruptedError,
    );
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
    const { handle } = store.getOriginal(record.id);
    expect(handle).not.toBe(oldHandle);
    expect(store.recover(handle).toString()).toBe(
      "message: [REDACTED:internal]",
    );
  });
});
