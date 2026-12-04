import { readFileSync } from "node:fs";
import { NotFoundError } from "../errors.js";

export interface Customer {
  id: string;
  name: string;
  email: string;
  country: string;
  createdAt: string;
}

export class CustomerRepository {
  readonly #customers: Map<string, Customer>;

  constructor(customers: Customer[] = []) {
    this.#customers = new Map(
      customers.map((customer) => [customer.id, customer]),
    );
  }

  static fromFile(path = "data/customers.json"): CustomerRepository {
    return new CustomerRepository(
      JSON.parse(readFileSync(path, "utf8")) as Customer[],
    );
  }

  all(): Customer[] {
    return [...this.#customers.values()].sort((a, b) =>
      a.name.localeCompare(b.name),
    );
  }

  require(id: string): Customer {
    const customer = this.#customers.get(id);
    if (!customer) throw new NotFoundError(`No customer ${id}`);
    return customer;
  }
}
