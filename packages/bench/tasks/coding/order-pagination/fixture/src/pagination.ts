/** Opaque cursors: base64url-encoded JSON, so clients cannot rely on their shape. */
export function encodeCursor(
  position: Record<string, string | number>,
): string {
  return Buffer.from(JSON.stringify(position), "utf8").toString("base64url");
}

/** The position inside a cursor, or undefined when it cannot be decoded. */
export function decodeCursor(cursor: string): unknown {
  try {
    if (!/^[A-Za-z0-9_-]+$/.test(cursor)) return undefined;
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return undefined;
  }
}

export interface OffsetPage<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

/** Page-number pagination, kept for /v1/customers until v2. */
export function paginateOffset<T>(
  items: readonly T[],
  page: number,
  pageSize: number,
): OffsetPage<T> {
  const start = (page - 1) * pageSize;
  return {
    items: items.slice(start, start + pageSize),
    page,
    pageSize,
    total: items.length,
  };
}
