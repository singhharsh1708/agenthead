export interface Customer {
  id: string;
  name: string;
  email: string;
  region: string;
  locale: string;
  /** Net payment terms in days. */
  terms: 0 | 15 | 30 | 45;
  vatNumber?: string;
}

const emailPattern = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export function validateCustomer(customer: Customer): string[] {
  const problems: string[] = [];
  if (!customer.id.startsWith("cus_")) problems.push("id must start with cus_");
  if (!customer.name.trim()) problems.push("name is required");
  if (!emailPattern.test(customer.email)) problems.push("email is invalid");
  if (
    customer.vatNumber &&
    !/^[A-Z]{2}[0-9A-Z]{2,12}$/.test(customer.vatNumber)
  )
    problems.push("VAT number is malformed");
  return problems;
}

export function dueDate(
  issuedOn: string,
  customer: Pick<Customer, "terms">,
): string {
  const date = new Date(`${issuedOn}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + customer.terms);
  return date.toISOString().slice(0, 10);
}
