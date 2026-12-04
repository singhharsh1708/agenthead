import type { Order, OrderRepository } from "../db/orders.js";
import { BadRequestError } from "../errors.js";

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

/** GET /v1/orders */
export function listOrders(
  repository: OrderRepository,
  query: ListOrdersQuery,
): OrderPage {
  if (query.status !== undefined && !statuses.has(query.status))
    throw new BadRequestError(`Unknown status ${query.status}`);
  const items = repository
    .all()
    .filter(
      (order) => query.status === undefined || order.status === query.status,
    );
  return { items, nextCursor: null };
}

/** GET /v1/orders/:id */
export function getOrder(repository: OrderRepository, id: string): Order {
  return repository.require(id);
}
