import { divideHalfUp, type Cents } from "./money.js";

export type Discount =
  | { kind: "percent"; percent: number; code?: string }
  | { kind: "fixed"; amount: Cents; code?: string };

/** The discount on one line's gross amount, in cents. */
export function discountFor(gross: Cents, discount?: Discount): Cents {
  if (!discount) return 0;
  if (discount.kind === "percent") {
    if (
      !Number.isInteger(discount.percent) ||
      discount.percent < 0 ||
      discount.percent > 100
    )
      throw new RangeError("Percent discounts are whole numbers from 0 to 100");
    return divideHalfUp(gross * discount.percent, 100);
  }
  if (!Number.isSafeInteger(discount.amount) || discount.amount < 0)
    throw new RangeError("Fixed discounts are non-negative whole cents");
  return Math.min(discount.amount, gross);
}

export function describeDiscount(discount: Discount): string {
  const label = discount.code ? ` (${discount.code})` : "";
  return discount.kind === "percent"
    ? `${discount.percent}% off${label}`
    : `${(discount.amount / 100).toFixed(2)} off${label}`;
}
