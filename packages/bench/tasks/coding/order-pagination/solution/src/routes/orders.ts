import type { Order, OrderRepository } from "../db/orders.js";
import { BadRequestError } from "../errors.js";
import { decodeCursor, encodeCursor } from "../pagination.js";
import { parseIntParam } from "../validate.js";

export interface ListOrdersQuery {
  status?: string;
  limit?: string;
  cursor?: string;
}

export interface OrderPage {
  items: Order[];
  nextCursor: string | null;
}

const statuses = new Set([
  "pending",
  "paid",
  "shipped",
  "cancelled",
  "refunded",
]);

function newestFirst(
  a: Pick<Order, "createdAt" | "id">,
  b: Pick<Order, "createdAt" | "id">,
): number {
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

/** GET /v1/orders */
export function listOrders(
  repository: OrderRepository,
  query: ListOrdersQuery,
): OrderPage {
  if (query.status !== undefined && !statuses.has(query.status))
    throw new BadRequestError(`Unknown status ${query.status}`);
  const limit = parseIntParam("limit", query.limit, {
    min: 1,
    max: 100,
    fallback: 20,
  });
  let after: { createdAt: string; id: string } | undefined;
  if (query.cursor !== undefined) {
    const decoded = decodeCursor(query.cursor) as
      { createdAt?: unknown; id?: unknown } | undefined;
    if (
      typeof decoded?.createdAt !== "string" ||
      typeof decoded.id !== "string"
    )
      throw new BadRequestError("Invalid cursor");
    after = { createdAt: decoded.createdAt, id: decoded.id };
  }
  const sorted = repository
    .all()
    .filter(
      (order) => query.status === undefined || order.status === query.status,
    )
    .sort(newestFirst)
    .filter((order) => after === undefined || newestFirst(after, order) < 0);
  const items = sorted.slice(0, limit);
  const last = items.at(-1);
  return {
    items,
    nextCursor:
      sorted.length > limit && last
        ? encodeCursor({ createdAt: last.createdAt, id: last.id })
        : null,
  };
}

/** GET /v1/orders/:id */
export function getOrder(repository: OrderRepository, id: string): Order {
  return repository.require(id);
}
