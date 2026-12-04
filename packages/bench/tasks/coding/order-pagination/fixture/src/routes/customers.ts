import type { Customer, CustomerRepository } from "../db/customers.js";
import { paginateOffset, type OffsetPage } from "../pagination.js";
import { parseIntParam } from "../validate.js";

/** GET /v1/customers (page-number pagination until v2). */
export function listCustomers(
  repository: CustomerRepository,
  query: { page?: string; pageSize?: string; country?: string },
): OffsetPage<Customer> {
  const page = parseIntParam("page", query.page, {
    min: 1,
    max: 10_000,
    fallback: 1,
  });
  const pageSize = parseIntParam("pageSize", query.pageSize, {
    min: 1,
    max: 200,
    fallback: 50,
  });
  const customers = repository
    .all()
    .filter(
      (customer) =>
        query.country === undefined || customer.country === query.country,
    );
  return paginateOffset(customers, page, pageSize);
}
