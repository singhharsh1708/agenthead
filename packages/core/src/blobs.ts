import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  existsSync,
  linkSync,
  mkdirSync,
  openSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

export function archiveRaw(blobsDir: string, bytes: Uint8Array): string {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const directory = join(blobsDir, hash.slice(0, 2));
  const destination = join(directory, hash);
  if (existsSync(destination)) return hash;

  mkdirSync(directory, { recursive: true });
  const temporary = join(directory, `.${randomUUID()}.tmp`);
  const fd = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(fd, bytes);
    // Publish the complete file atomically, even when two writers race.
    try {
      linkSync(temporary, destination);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
  } finally {
    closeSync(fd);
    unlinkSync(temporary);
  }
  return hash;
}

export function readRaw(blobsDir: string, hash: string): Buffer {
  if (!/^[0-9a-f]{64}$/.test(hash)) throw new Error("Invalid SHA-256 digest");
  return readFileSync(join(blobsDir, hash.slice(0, 2), hash));
}
