# orderdesk-api

The back-office API behind the orderdesk dashboard. It keeps its data in
memory, loaded from `data/` at start-up, which is enough for the demo and for
tests; production swaps the repositories for Postgres ones.

```sh
npm run build && npm start
curl 'localhost:8080/v1/orders?status=paid&limit=50'
```

API conventions (errors, pagination, ids) are in `docs/api.md`.
