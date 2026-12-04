# fetchkit

A small HTTP client for services that talk to flaky upstreams.

- Retries with exponential backoff, honouring `Retry-After` (`docs/retries.md`).
- An in-memory ETag cache for GET requests (`docs/caching.md`).
- Bearer tokens that refresh themselves before they expire (`docs/auth.md`).

```ts
import { HttpClient } from "fetchkit";

const client = new HttpClient({ baseUrl: "https://api.example.com" });
const response = await client.request("GET", "/v1/orders", undefined);
```

The transport and the sleep function are injectable, which is how the tests
run without a network or real timers.
