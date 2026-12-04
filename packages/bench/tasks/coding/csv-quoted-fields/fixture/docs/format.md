# CSV format

tabula reads CSV as described in RFC 4180, with two relaxations common in
exports from spreadsheets.

- Records end with CRLF or LF. A line break at the very end of the file does
  not start another record, and blank lines between records are skipped.
- Fields are separated by commas, or by another single character passed as
  `delimiter` (semicolons are common in European exports).
- Any field may be enclosed in double quotes. Inside quotes, the delimiter
  and line breaks are part of the field, and a doubled double quote (`""`)
  stands for one literal `"`.
- Spaces are part of a field; nothing is trimmed.

The first record is the header row.
