import type { Invoice } from "../invoice.js";
import { formatCents } from "../money.js";

const escapes: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

function escape(text: string): string {
  return text.replace(/[&<>"']/g, (character) => escapes[character]!);
}

export function renderHtml(invoice: Invoice): string {
  const rows = invoice.lines
    .map(
      (line) =>
        `<tr><td>${escape(line.sku)}</td><td>${escape(line.description)}</td>` +
        `<td>${line.quantity}</td><td>${formatCents(line.total)}</td></tr>`,
    )
    .join("");
  return (
    `<table class="invoice" data-number="${escape(invoice.number)}">` +
    `<tbody>${rows}</tbody>` +
    `<tfoot><tr><td colspan="3">Total</td><td>${formatCents(invoice.total)}</td></tr></tfoot>` +
    `</table>`
  );
}
