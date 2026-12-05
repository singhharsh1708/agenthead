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

/** A file source is inside `.agenthead/`, where the store keeps its own database and blobs. */
export class StoreSourceError extends Error {
  override readonly name = "StoreSourceError";
  constructor(readonly path: string) {
    super(
      `Source file ${JSON.stringify(path)} is inside the evidence store (.agenthead/)`,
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

/** A recovery handle's archived original no longer exists. */
export class RecoveryNotFoundError extends Error {
  override readonly name = "RecoveryNotFoundError";
  constructor(
    readonly handle: string,
    options?: ErrorOptions,
  ) {
    super(
      `Original for recovery handle ${JSON.stringify(handle)} is missing from the archive`,
      options,
    );
  }
}

/**
 * Project memory refused a text field that looks like a credential or model
 * reasoning. The message names the field and the detectors, never the value.
 */
export class ForbiddenContentError extends Error {
  override readonly name = "ForbiddenContentError";
  constructor(
    readonly field: string,
    readonly reason: "credential" | "model-reasoning",
    readonly types: readonly string[],
  ) {
    super(
      `Refusing to store ${field}: it looks like ${
        reason === "credential" ? "a credential" : "model reasoning"
      } (${types.join(", ")}). Project memory never stores credentials or model reasoning.`,
    );
  }
}

/** A decision, task or linked evidence id does not exist in this project. */
export class UnknownRecordError extends Error {
  override readonly name = "UnknownRecordError";
  constructor(
    readonly kind: "decision" | "task" | "evidence",
    readonly id: string,
  ) {
    super(`No ${kind} ${JSON.stringify(id)} in this project`);
  }
}

/** A recovery handle no longer identifies the exact bytes that can be returned. */
export class RecoveryStaleError extends Error {
  override readonly name = "RecoveryStaleError";
  constructor(
    readonly handle: string,
    readonly reason: "integrity" | "secret-policy",
    options?: ErrorOptions,
  ) {
    super(
      reason === "integrity"
        ? `Original for recovery handle ${JSON.stringify(handle)} is stale: its contents do not match its SHA-256`
        : `Original for recovery handle ${JSON.stringify(handle)} is stale under the current secret policy; obtain a new handle`,
      options,
    );
  }
}
