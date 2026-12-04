# Authentication

Pass `auth: { token, refresh }` to send `Authorization: Bearer <token>`.
`refresh` is called when the token is within `refreshSkewMs` (default 30 s)
of its expiry, or after a 401. Concurrent requests share one refresh.

A refresh that fails rejects every request waiting on it with `AuthError`.
Tokens are never logged; `describeAuth()` shows only the expiry.
