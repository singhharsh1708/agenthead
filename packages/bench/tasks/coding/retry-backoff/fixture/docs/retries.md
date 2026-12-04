# Retries

A request that fails is retried at most `maxRetries` times (default 5).

## What is retried

- Network errors and 502, 503 and 504 responses, for idempotent methods:
  GET, HEAD, OPTIONS, PUT and DELETE.
- 429 Too Many Requests, for every method, since the server did not act on
  the request.

POST and PATCH are not retried on other failures, as the server may already
have acted on them.

## How long to wait

Before retry number n (the first retry is n = 1) the client waits

    min(maxDelayMs, baseDelayMs * factor^(n - 1))

and then applies the policy's jitter, which never lengthens a delay. With the
default policy (`baseDelayMs` 200, `factor` 2, `maxDelayMs` 5000) the waits are
200, 400, 800, 1600 and 3200 ms.

If the response carries `Retry-After`, in seconds or as an HTTP date, that
replaces the computed delay for this retry, without jitter, but it is still
capped at `maxDelayMs`: an upstream asking for an hour does not stall a
request handler for an hour.
