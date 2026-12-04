let counter = 0;
let prefix = "INV";

export function setInvoicePrefix(value: string): void {
  if (!/^[A-Z]{2,6}$/.test(value))
    throw new Error("Prefixes are 2-6 capital letters");
  prefix = value;
}

/** Next number in this process, such as INV-000042. */
export function nextInvoiceNumber(): string {
  counter += 1;
  return `${prefix}-${String(counter).padStart(6, "0")}`;
}

export function resetNumbering(): void {
  counter = 0;
}
