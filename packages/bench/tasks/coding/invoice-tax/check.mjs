import assert from "node:assert/strict";
import { withWorkspace } from "../ts-harness.mjs";

const half = (numerator, denominator) =>
  Math.floor((2 * numerator + denominator) / (2 * denominator));

const rates = { "US-TX-AUSTIN": 825, "US-CA-SF": 863, GB: 2000, "US-OR": 0 };

function expected(region, lines) {
  let subtotal = 0;
  let discountTotal = 0;
  let taxTotal = 0;
  for (const line of lines) {
    const gross = line.unitPrice * line.quantity;
    const discount = !line.discount
      ? 0
      : line.discount.kind === "percent"
        ? half(gross * line.discount.percent, 100)
        : Math.min(line.discount.amount, gross);
    const tax = line.taxExempt
      ? 0
      : half((gross - discount) * rates[region], 10_000);
    subtotal += gross;
    discountTotal += discount;
    taxTotal += tax;
  }
  return {
    subtotal,
    discountTotal,
    taxTotal,
    total: subtotal - discountTotal + taxTotal,
  };
}

const cases = [
  [
    "US-TX-AUSTIN",
    [
      {
        sku: "TEE",
        description: "Tee",
        unitPrice: 1999,
        quantity: 3,
        discount: { kind: "percent", percent: 15 },
      },
    ],
  ],
  [
    "US-CA-SF",
    [
      {
        sku: "MUG",
        description: "Mug",
        unitPrice: 1250,
        quantity: 4,
        discount: { kind: "fixed", amount: 300 },
      },
      {
        sku: "CAP",
        description: "Cap",
        unitPrice: 2400,
        quantity: 1,
        discount: { kind: "percent", percent: 25 },
      },
      {
        sku: "SHIP",
        description: "Shipping",
        unitPrice: 799,
        quantity: 1,
        taxExempt: true,
      },
    ],
  ],
  [
    "GB",
    [
      { sku: "PIN", description: "Pin", unitPrice: 650, quantity: 5 },
      {
        sku: "BAG",
        description: "Bag",
        unitPrice: 1575,
        quantity: 2,
        discount: { kind: "percent", percent: 10 },
      },
    ],
  ],
  [
    "US-OR",
    [
      {
        sku: "BOOK",
        description: "Notes",
        unitPrice: 999,
        quantity: 2,
        discount: { kind: "percent", percent: 20 },
      },
    ],
  ],
  // A discount larger than the line leaves nothing to tax.
  [
    "US-TX-AUSTIN",
    [
      {
        sku: "PIN",
        description: "Pin",
        unitPrice: 650,
        quantity: 1,
        discount: { kind: "fixed", amount: 900 },
      },
    ],
  ],
];

await withWorkspace(["src/index.ts"], ({ buildInvoice }) => {
  for (const [region, lines] of cases) {
    const invoice = buildInvoice({
      customer: { id: "cus_1", region },
      lines,
      number: "INV-1",
      issuedOn: "2026-01-01",
    });
    const want = expected(region, lines);
    assert.deepEqual(
      {
        subtotal: invoice.subtotal,
        discountTotal: invoice.discountTotal,
        taxTotal: invoice.taxTotal,
        total: invoice.total,
      },
      want,
      `${region} totals`,
    );
    assert.equal(
      invoice.lines.reduce((sum, line) => sum + line.total, 0),
      invoice.total,
    );
  }
  const [line] = buildInvoice({
    customer: { id: "cus_1", region: "US-TX-AUSTIN" },
    lines: cases[0][1],
    number: "INV-2",
    issuedOn: "2026-01-01",
  }).lines;
  assert.equal(line.net, 5097);
  assert.equal(line.tax, 421);
});
