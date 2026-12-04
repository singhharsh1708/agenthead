import { createServer } from "node:http";
import { CustomerRepository } from "./db/customers.js";
import { OrderRepository } from "./db/orders.js";
import { ApiError } from "./errors.js";
import { listCustomers } from "./routes/customers.js";
import { getOrder, listOrders } from "./routes/orders.js";

const orders = OrderRepository.fromFile();
const customers = CustomerRepository.fromFile();

const server = createServer((request, response) => {
  const url = new URL(request.url ?? "/", "http://localhost");
  const query = Object.fromEntries(url.searchParams);
  const send = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json" });
    response.end(JSON.stringify(body));
  };
  try {
    if (url.pathname === "/healthz") return send(200, { ok: true });
    if (url.pathname === "/v1/orders")
      return send(200, listOrders(orders, query));
    if (url.pathname.startsWith("/v1/orders/"))
      return send(200, getOrder(orders, url.pathname.slice(11)));
    if (url.pathname === "/v1/customers")
      return send(200, listCustomers(customers, query));
    send(404, { error: { code: "not_found", message: "No such route" } });
  } catch (error) {
    if (error instanceof ApiError) return send(error.status, error);
    send(500, { error: { code: "internal", message: "Internal error" } });
  }
});

server.listen(Number(process.env.PORT ?? 8080));
