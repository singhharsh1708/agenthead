# gatekeeper

The gateway in front of our internal APIs. It checks API keys, routes
requests to upstream services and applies per-client rate limits.

- Routing table: `routes.json`
- Limits: `docs/limits.md`
- API keys: `docs/keys.md`

Everything that depends on time takes a `Clock`, so tests use `FakeClock`
instead of sleeping.
