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
