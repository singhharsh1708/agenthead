# tabula

Turns CSV exports from spreadsheets, banks and shop back offices into typed
records, with a report of the rows it could not import.

```sh
tabula import fixtures/customers.csv --schema customer
```

The CSV dialect is described in `docs/format.md`; how columns are typed and
validated is in `docs/importing.md`.
