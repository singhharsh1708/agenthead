# ledgerline

Invoice and credit note generation for small merchants. Amounts are integer
cents everywhere; nothing in the library uses floating-point money.

```ts
import { buildInvoice, toCents } from "ledgerline";

const invoice = buildInvoice({
  customer: { id: "cus_204", region: "US-TX-AUSTIN" },
  lines: [
    {
      sku: "MUG-01",
      description: "Mug",
      unitPrice: toCents("12.50"),
      quantity: 2,
    },
  ],
});
console.log(invoice.total);
```

## Modules

- `money` parses and formats amounts and holds the rounding helpers.
- `tax` holds the tax table for the regions we sell to.
- `discount` applies percentage and fixed discounts to a line.
- `invoice` prices lines and builds invoices.
- `render` turns invoices into plain text or HTML.
- `numbering` hands out invoice numbers.
- `customer` and `locale` describe who is billed and how amounts are shown.

See `docs/rounding.md` before changing how any amount is computed.
