# Reports

`stockroom.reports` builds the nightly stock report: on-hand and available
stock per SKU, the value of stock at cost, and SKUs below their reorder
point. Values use the cost price from the SKU catalogue (`data/skus.csv`).

The report is plain text so it can be mailed as is. `--csv` writes the same
rows as CSV for the buyers' spreadsheet.
