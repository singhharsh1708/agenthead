# Importing

A schema maps header names to column types: `string`, `number`, `integer`,
`boolean` (true/false, yes/no, 1/0) and `date` (ISO `YYYY-MM-DD`). Columns not
in the schema are ignored; schema columns missing from the header are an
error for the whole file.

Rows that fail coercion are not imported. Each failure is reported with its
row number (the header is row 1) and column, so a file can be fixed and
re-imported. `tabula import --strict` stops at the first failure instead.
