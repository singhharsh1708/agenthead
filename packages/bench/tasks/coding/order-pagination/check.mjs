import assert from "node:assert/strict";
import { withWorkspace } from "../ts-harness.mjs";

const statuses = ["pending", "paid", "shipped", "cancelled", "refunded"];
const orders = Array.from({ length: 137 }, (_, index) => ({
  id: `ord_${String((index * 7919) % 100_000).padStart(6, "0")}`,
  customerId: "cus_000001",
  status: statuses[index % statuses.length],
  totalCents: 1000 + index,
  currency: "USD",
  // Many orders share a timestamp, so the id must break ties.
  createdAt: `2026-03-${String(1 + (index % 9)).padStart(2, "0")}T10:00:00Z`,
}));
const newestFirst = (a, b) =>
  a.createdAt !== b.createdAt
    ? a.createdAt < b.createdAt
      ? 1
      : -1
    : a.id < b.id
      ? 1
      : -1;

await withWorkspace(
  ["src/index.ts"],
  ({ OrderRepository, listOrders, BadRequestError }) => {
    function pageThrough(repository, query, size) {
      const seen = [];
      let cursor;
      for (let pages = 0; pages < 50; pages++) {
        const page = listOrders(repository, { ...query, limit: size, cursor });
        assert.ok(page.items.length <= Number(size ?? 20));
        seen.push(...page.items.map((order) => order.id));
        if (page.nextCursor === null) return seen;
        assert.equal(typeof page.nextCursor, "string");
        assert.equal(page.items.length, Number(size ?? 20));
        cursor = page.nextCursor;
      }
      throw new Error("pagination did not end");
    }
    const repository = new OrderRepository(orders);
    const expected = [...orders].sort(newestFirst).map((order) => order.id);
    assert.deepEqual(pageThrough(repository, {}, "25"), expected);
    assert.deepEqual(pageThrough(repository, {}, undefined), expected);
    assert.equal(listOrders(repository, {}).items.length, 20);
    assert.equal(listOrders(repository, { limit: "100" }).items.length, 100);
    const paid = [...orders]
      .filter((order) => order.status === "paid")
      .sort(newestFirst)
      .map((order) => order.id);
    assert.deepEqual(pageThrough(repository, { status: "paid" }, "4"), paid);
    const last = listOrders(repository, {
      limit: "100",
      cursor: listOrders(repository, { limit: "100" }).nextCursor,
    });
    assert.equal(last.items.length, 37);
    assert.equal(last.nextCursor, null);
    const exact = new OrderRepository(orders.slice(0, 40));
    assert.equal(listOrders(exact, { limit: "40" }).nextCursor, null);

    // New orders do not shift the pages after a cursor.
    const live = new OrderRepository(orders);
    const first = listOrders(live, { limit: "10" });
    live.insert({
      ...orders[0],
      id: "ord_999999",
      createdAt: "2026-12-31T23:59:59Z",
    });
    const second = listOrders(live, { limit: "10", cursor: first.nextCursor });
    assert.deepEqual(
      second.items.map((order) => order.id),
      expected.slice(10, 20),
    );

    for (const query of [
      { limit: "0" },
      { limit: "101" },
      { limit: "ten" },
      { cursor: "not a cursor" },
      { cursor: "e30" },
    ]) {
      assert.throws(
        () => listOrders(repository, query),
        (error) => error instanceof BadRequestError,
        JSON.stringify(query),
      );
    }
  },
);
