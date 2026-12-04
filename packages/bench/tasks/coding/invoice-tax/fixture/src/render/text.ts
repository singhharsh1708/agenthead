import type { Invoice } from "../invoice.js";
import { formatCents } from "../money.js";

export function renderText(invoice: Invoice): string {
  const rows = invoice.lines.map((line) => {
    const amount = formatCents(line.total).padStart(12);
    return `${line.quantity} x ${line.description.padEnd(30).slice(0, 30)} ${amount}`;
  });
  return [
    `Invoice ${invoice.number} (${invoice.issuedOn})`,
    `Customer ${invoice.customerId}, region ${invoice.region}`,
    "",
    ...rows,
    "",
    `Subtotal ${formatCents(invoice.subtotal)}`,
    `Discounts -${formatCents(invoice.discountTotal)}`,
    `Tax ${formatCents(invoice.taxTotal)}`,
    `Total ${formatCents(invoice.total)}`,
  ].join("\n");
}
