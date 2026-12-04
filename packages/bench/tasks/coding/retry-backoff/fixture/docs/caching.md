# Caching

GET responses with an `ETag` are kept in memory, keyed by URL. The next GET
for the same URL sends `If-None-Match`; a 304 reuses the cached body.

Entries are dropped after `cache.maxEntries` (default 500), least recently
used first. Responses with `Cache-Control: no-store` are never cached, and
`private` responses are cached only when the client is created with
`cache.private: true`.

The cache is per client. Two clients for the same host do not share entries.
