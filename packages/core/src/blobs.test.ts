import { createCipheriv, createHash } from "node:crypto";
import {
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BlobArchive } from "./blobs.js";
import { SecretFilter } from "./secret-filter.js";
import { WorkspaceBoundary } from "./workspace-boundary.js";
import { BlobCorruptedError, BlobNotFoundError } from "./errors.js";

vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    fsyncSync: vi.fn(actual.fsyncSync),
    linkSync: vi.fn(actual.linkSync),
  };
});
const { fsyncSync, linkSync } = await import("node:fs");

/**
 * The same pseudo-random bytes on every run, each with its high bit set. No
 * byte is ASCII, so no secret pattern can match and the filter keeps them all.
 */
function seededBytes(size: number): Buffer {
  const cipher = createCipheriv(
    "aes-128-ctr",
    Buffer.alloc(16, 7),
    Buffer.alloc(16),
  );
  const bytes = cipher.update(Buffer.alloc(size));
  for (let i = 0; i < bytes.length; i++) bytes[i] = bytes[i]! | 0x80;
  return bytes;
}

describe("raw evidence archive", () => {
  let project: string;
  let blobs: string;
  let archive: BlobArchive;
  beforeEach(() => {
    project = mkdtempSync(join(tmpdir(), "agenthead-blobs-"));
    archive = new BlobArchive(
      new WorkspaceBoundary(project),
      new SecretFilter(),
    );
    blobs = join(project, ".agenthead", "blobs");
  });
  afterEach(() =>
    rmSync(project, { recursive: true, force: true, maxRetries: 10 }),
  );

  it.each([
    [
      "binary with NUL and invalid UTF-8",
      () => Uint8Array.of(99, 0, 255, 0, 128, 99).subarray(1, 5),
    ],
    ["5 MiB", () => seededBytes(5 * 1024 * 1024)],
    ["Unicode", () => Buffer.from("café cafe\u0301\r\n🍎 नमस्ते\n", "utf8")],
    ["empty output", () => Buffer.alloc(0)],
  ] as const)("round-trips %s byte-exactly", (_, makeBytes) => {
    const bytes = makeBytes();
    const hash = archive.put(bytes).hash;
    expect(hash).toBe(createHash("sha256").update(bytes).digest("hex"));
    expect(archive.read(hash).equals(bytes)).toBe(true);
    expect(
      readFileSync(join(blobs, hash.slice(0, 2), hash)).equals(bytes),
    ).toBe(true);
  });

  it("reuses the original blob on a second write", () => {
    const bytes = Buffer.from("same bytes");
    const hash = archive.put(bytes).hash;
    const directory = join(blobs, hash.slice(0, 2));
    const blob = join(directory, hash);
    utimesSync(blob, 1, 1);

    expect(archive.put(Buffer.from(bytes)).hash).toBe(hash);
    expect(statSync(blob).mtimeMs).toBe(1000);
    expect(readdirSync(directory)).toEqual([hash]);
  });

  it("rejects malformed digests and reports a missing blob", () => {
    for (const hash of ["../agenthead.db", "A".repeat(64), "0".repeat(63)]) {
      expect(() => archive.read(hash)).toThrow("Invalid SHA-256 digest");
    }
    expect(() => archive.read("0".repeat(64))).toThrow(BlobNotFoundError);
  });

  it("fsyncs the temporary file before linking it into place", () => {
    vi.mocked(fsyncSync).mockClear();
    vi.mocked(linkSync).mockClear();
    archive.put(Buffer.from("durable bytes"));
    expect(fsyncSync).toHaveBeenCalledTimes(1);
    expect(linkSync).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fsyncSync).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(linkSync).mock.invocationCallOrder[0]!,
    );
  });

  it("detects a corrupted blob on read", () => {
    const bytes = Buffer.from("original evidence");
    const hash = archive.put(bytes).hash;
    const blob = join(blobs, hash.slice(0, 2), hash);
    for (const damaged of [
      Buffer.from("original evidencE"),
      Buffer.from("original"),
      Buffer.alloc(0),
    ]) {
      writeFileSync(blob, damaged);
      const failure = (() => {
        try {
          archive.read(hash);
        } catch (error) {
          return error;
        }
      })();
      expect(failure).toBeInstanceOf(BlobCorruptedError);
      expect(failure).toMatchObject({ name: "BlobCorruptedError", hash });
    }
  });

  it("replaces a corrupted blob when the same bytes are archived again", () => {
    const bytes = Buffer.from("original evidence");
    const hash = archive.put(bytes).hash;
    const directory = join(blobs, hash.slice(0, 2));
    writeFileSync(join(directory, hash), "truncated");
    expect(() => archive.read(hash)).toThrow(BlobCorruptedError);

    expect(archive.put(bytes).hash).toBe(hash);
    expect(archive.read(hash).equals(bytes)).toBe(true);
    expect(readdirSync(directory)).toEqual([hash]);
  });
});
