# API conventions

## Errors

Errors are JSON `{ "error": { "code": ..., "message": ... } }`. Invalid
parameters are 400 `bad_request`, unknown ids 404 `not_found`.

## Pagination

Every list endpoint takes `limit` and `cursor` and returns
`{ "items": [...], "nextCursor": ... }`.

- `limit` is an integer from 1 to 100; it defaults to 20. Anything else is a 400.
- Items are ordered newest first: by `createdAt` descending, then by `id`
  descending when two items share a timestamp.
- `nextCursor` is an opaque string that fetches the page after this one, or
  `null` on the last page. Clients pass it back unchanged as `cursor`; one
  that cannot be decoded is a 400.
- Cursors point after the last item returned, not at an offset, so items
  created while a client pages through a list do not shift later pages.

Filters, such as `status` on orders, apply before pagination, and a cursor is
only valid with the filters it was issued for.

`/v1/customers` predates these rules and still uses `page` and `pageSize`; it
will move to cursors in v2.
