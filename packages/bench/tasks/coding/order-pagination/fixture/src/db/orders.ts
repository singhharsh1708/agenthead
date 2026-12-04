import { readFileSync } from "node:fs";
import { NotFoundError } from "../errors.js";

export interface Order {
  id: string;
  customerId: string;
  status: "pending" | "paid" | "shipped" | "cancelled" | "refunded";
  totalCents: number;
  currency: string;
  /** ISO 8601 UTC timestamp. */
  createdAt: string;
}

export class OrderRepository {
  readonly #orders: Order[];

  constructor(orders: Order[] = []) {
    this.#orders = [...orders];
  }

  static fromFile(path = "data/orders.json"): OrderRepository {
    return new OrderRepository(
      JSON.parse(readFileSync(path, "utf8")) as Order[],
    );
  }

  /** Every order, in insertion order. */
  all(): Order[] {
    return [...this.#orders];
  }

  insert(order: Order): void {
    if (this.#orders.some((existing) => existing.id === order.id))
      throw new Error(`Duplicate order ${order.id}`);
    this.#orders.push(order);
  }

  require(id: string): Order {
    const order = this.#orders.find((candidate) => candidate.id === id);
    if (!order) throw new NotFoundError(`No order ${id}`);
    return order;
  }
}
