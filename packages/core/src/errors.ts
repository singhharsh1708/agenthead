/** The FTS5 query passed to `searchRaw` could not be parsed. */
export class InvalidQueryError extends Error {
  override readonly name = "InvalidQueryError";
  constructor(
    readonly query: string,
    cause: unknown,
  ) {
    super(
      `Invalid FTS5 query ${JSON.stringify(query)}: ${errorMessage(cause)}`,
      {
        cause,
      },
    );
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** A stored blob's bytes no longer hash to its name. */
export class BlobCorruptedError extends Error {
  override readonly name = "BlobCorruptedError";
  constructor(readonly hash: string) {
    super(`Blob ${hash} is corrupted: its contents do not match its SHA-256`);
  }
}

/** A file source resolves to a location outside the project root. */
export class OutsideProjectError extends Error {
  override readonly name = "OutsideProjectError";
  constructor(readonly path: string) {
    super(`Source file ${JSON.stringify(path)} is outside the project`);
  }
}

/** A file source is inside `.cortex/`, where the store keeps its own database and blobs. */
export class StoreSourceError extends Error {
  override readonly name = "StoreSourceError";
  constructor(readonly path: string) {
    super(
      `Source file ${JSON.stringify(path)} is inside the evidence store (.cortex/)`,
    );
  }
}

/** A source path or its symlink target matches a credential-file exclusion. */
export class ExcludedPathError extends Error {
  override readonly name = "ExcludedPathError";
  constructor(readonly path: string) {
    super(`Source file ${JSON.stringify(path)} is excluded`);
  }
}

/** An archive or database path contains a symlink below the project root. */
export class StorageSymlinkError extends Error {
  override readonly name = "StorageSymlinkError";
  constructor(readonly path: string) {
    super(`Storage path ${JSON.stringify(path)} contains a symbolic link`);
  }
}

/** A file source does not exist. */
export class SourceNotFoundError extends Error {
  override readonly name = "SourceNotFoundError";
  constructor(readonly path: string) {
    super(`Source file ${JSON.stringify(path)} does not exist`);
  }
}

/** Evidence references a blob_hash that has not been archived. */
export class BlobNotFoundError extends Error {
  override readonly name = "BlobNotFoundError";
  constructor(readonly hash: string) {
    super(
      `No archived blob with hash ${hash}; call archiveRaw first or put raw bytes`,
    );
  }
}
