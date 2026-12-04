import type { Customer } from "./customer.js";
import { discountFor, type Discount } from "./discount.js";
import type { Cents } from "./money.js";
import { nextInvoiceNumber } from "./numbering.js";
import { taxOn } from "./tax.js";

export interface LineInput {
  sku: string;
  description: string;
  unitPrice: Cents;
  quantity: number;
  discount?: Discount;
  /** Exempt lines carry no tax, for example shipping in some regions. */
  taxExempt?: boolean;
}

export interface Line extends LineInput {
  gross: Cents;
  discountAmount: Cents;
  net: Cents;
  tax: Cents;
  total: Cents;
}

export interface InvoiceInput {
  customer: Pick<Customer, "id" | "region">;
  lines: LineInput[];
  number?: string;
  issuedOn?: string;
}

export interface Invoice {
  number: string;
  customerId: string;
  region: string;
  issuedOn: string;
  lines: Line[];
  subtotal: Cents;
  discountTotal: Cents;
  taxTotal: Cents;
  total: Cents;
}

function validate(line: LineInput): void {
  if (!Number.isSafeInteger(line.unitPrice) || line.unitPrice < 0)
    throw new RangeError(`Line ${line.sku}: unit price must be whole cents`);
  if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0)
    throw new RangeError(
      `Line ${line.sku}: quantity must be a positive integer`,
    );
}

/** Price one line: its discount, then tax, both in whole cents. */
export function priceLine(input: LineInput, region: string): Line {
  validate(input);
  const gross = input.unitPrice * input.quantity;
  const discountAmount = discountFor(gross, input.discount);
  const net = gross - discountAmount;
  const tax = input.taxExempt ? 0 : taxOn(gross, region);
  return { ...input, gross, discountAmount, net, tax, total: net + tax };
}

export function buildInvoice(input: InvoiceInput): Invoice {
  if (input.lines.length === 0)
    throw new Error("An invoice needs at least one line");
  const { region } = input.customer;
  const lines = input.lines.map((line) => priceLine(line, region));
  const sum = (pick: (line: Line) => Cents) =>
    lines.reduce((total, line) => total + pick(line), 0);
  return {
    number: input.number ?? nextInvoiceNumber(),
    customerId: input.customer.id,
    region,
    issuedOn: input.issuedOn ?? new Date().toISOString().slice(0, 10),
    lines,
    subtotal: sum((line) => line.gross),
    discountTotal: sum((line) => line.discountAmount),
    taxTotal: sum((line) => line.tax),
    total: sum((line) => line.total),
  };
}
