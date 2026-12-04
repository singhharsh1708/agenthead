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
