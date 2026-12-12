import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  fsyncSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { SecretFilter } from "./secret-filter.js";
import type { WorkspaceBoundary } from "./workspace-boundary.js";
import { BlobCorruptedError, BlobNotFoundError } from "./errors.js";

export function sha256(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

function inspect(
  path: string,
  hash: string,
): "intact" | "missing" | "corrupted" {
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return "missing";
    throw error;
  }
  return sha256(bytes) === hash ? "intact" : "corrupted";
}

function writeBlob(
  boundary: WorkspaceBoundary,
  hash: string,
  bytes: Buffer,
): void {
  const destination = boundary.resolveStorage(blobPath(hash));
  const directory = dirname(destination);
  const state = inspect(destination, hash);
  if (state === "intact") return;

  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    fsyncSync(fd);
    // Publish the complete file atomically, even when two writers race.
    if (state === "corrupted") {
      renameSync(temporary, destination);
    } else {
      try {
        linkSync(temporary, destination);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
        // Another writer got there first; make sure what it left is sound.
        if (inspect(destination, hash) === "corrupted") {
          renameSync(temporary, destination);
        }
      }
    }
  } finally {
    closeSync(fd);
    rmSync(temporary, { force: true });
  }
}

function blobPath(hash: string): string {
  return join(".agenthead", "blobs", hash.slice(0, 2), hash);
}

function readBlob(boundary: WorkspaceBoundary, hash: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid SHA-256 digest");
  let bytes: Buffer;
  try {
    bytes = readFileSync(boundary.resolveStorage(blobPath(hash)));
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT" || code === "ENOTDIR") {
      throw new BlobNotFoundError(hash);
    }
    throw error;
  }
  if (sha256(bytes) !== hash) throw new BlobCorruptedError(hash);
  return bytes;
}

/** Blob names, archived bytes and FTS text all describe the same filtered snapshot. */
export class BlobArchive {
  private readonly safeSnapshots = new Set<string>();
  constructor(
    private readonly boundary: WorkspaceBoundary,
    private readonly filter: SecretFilter,
  ) {}

  put(raw: Uint8Array) {
    const bytes = this.filter.redactBytes(raw);
    const hash = sha256(bytes);
    writeBlob(this.boundary, hash, bytes);
    return { hash, bytes };
  }

  /** Invalidate redaction decisions whenever the store's secret policy grows. */
  policyChanged(): void {
    this.safeSnapshots.clear();
  }

  read(hash: string): Buffer {
    // Verify disk bytes every time; only repeat filtering after a policy change.
    const bytes = readBlob(this.boundary, hash);
    if (this.safeSnapshots.has(hash)) return bytes;
    const filtered = this.filter.redactBytes(bytes);
    if (filtered.equals(bytes)) this.safeSnapshots.add(hash);
    return filtered;
  }

  reference(hash: string) {
    // An earlier store or a different filter configuration may have written this blob.
    const bytes = this.read(hash);
    const safeHash = sha256(bytes);
    if (safeHash !== hash) writeBlob(this.boundary, safeHash, bytes);
    return { hash: safeHash, bytes };
  }
}
