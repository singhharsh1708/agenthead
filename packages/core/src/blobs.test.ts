import { createHash, randomBytes } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { archiveRaw, readRaw } from "./blobs.js";

describe("raw evidence archive", () => {
  let project: string;
  let blobs: string;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "cortex-blobs-"));
    blobs = join(project, ".cortex", "blobs");
  });
  afterEach(() => rmSync(project, { recursive: true, force: true }));

  it.each([
    [
      "binary with NUL and invalid UTF-8",
      () => Uint8Array.of(99, 0, 255, 0, 128, 99).subarray(1, 5),
    ],
    ["5 MiB", () => randomBytes(5 * 1024 * 1024)],
    ["Unicode", () => Buffer.from("café cafe\u0301\r\n🍎 नमस्ते\n", "utf8")],
    ["empty output", () => Buffer.alloc(0)],
  ] as const)("round-trips %s byte-exactly", (_, makeBytes) => {
    const bytes = makeBytes();
    const hash = archiveRaw(blobs, bytes);
    expect(hash).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(readRaw(blobs, hash).equals(bytes)).toBe(true);
    expect(
      readFileSync(join(blobs, hash.slice(0, 2), hash)).equals(bytes),
    ).toBe(true);
  });

  it("reuses the original blob on a second write", () => {
    const bytes = Buffer.from("same bytes");
    const hash = archiveRaw(blobs, bytes);
    const directory = join(blobs, hash.slice(0, 2));
    const blob = join(directory, hash);
    utimesSync(blob, 1, 1);

    expect(archiveRaw(blobs, Buffer.from(bytes))).toBe(hash);
    expect(statSync(blob).mtimeMs).toBe(1000);
    expect(readdirSync(directory)).toEqual([hash]);
  });

  it("rejects malformed digests and reports a missing blob", () => {
    for (const hash of ["../cortex.db", "A".repeat(64), "0".repeat(63)]) {
      expect(() => readRaw(blobs, hash)).toThrow("Invalid SHA-256 digest");
    }
    expect(() => readRaw(blobs, "0".repeat(64))).toThrow(
      expect.objectContaining({ code: "ENOENT" }),
    );
  });
});
