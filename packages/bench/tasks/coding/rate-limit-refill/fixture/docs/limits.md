# Rate limits

Each client gets a token bucket per route group. A bucket holds at most
`capacity` tokens and starts full. Every request spends one token (bulk
endpoints spend more); a request that finds too few tokens gets 429 with a
`Retry-After` header.

Buckets refill continuously at `rate` tokens per second: after 0.3 s, a bucket
with a rate of 5 has gained 1.5 tokens, and the half token counts towards the
next request. A bucket never holds more than `capacity`, however long the
client has been idle, so bursts are bounded by `capacity`.

| Group    | Capacity | Rate (per second) |
| -------- | -------- | ----------------- |
| default  | 10       | 5                 |
| search   | 20       | 10                |
| bulk     | 5        | 0.5               |
| webhooks | 50       | 25                |
