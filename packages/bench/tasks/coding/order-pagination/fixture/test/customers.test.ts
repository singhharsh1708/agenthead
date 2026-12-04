import assert from "node:assert/strict";
import { test } from "node:test";
import { CustomerRepository } from "../src/db/customers.js";
import { listCustomers } from "../src/routes/customers.js";

const repository = new CustomerRepository(
  Array.from({ length: 7 }, (_, index) => ({
    id: `cus_${String(index).padStart(6, "0")}`,
    name: `Customer ${index}`,
    email: `c${index}@example.test`,
    country: index % 2 ? "DE" : "US",
    createdAt: "2026-01-01T00:00:00Z",
  })),
);

test("pages customers by page number", () => {
  const page = listCustomers(repository, { page: "2", pageSize: "3" });
  assert.equal(page.items.length, 3);
  assert.equal(page.total, 7);
});
