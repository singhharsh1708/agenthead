/** Money is always an integer number of cents. */
export type Cents = number;

/** Parse a decimal string such as "19.99" or "-3.5" into cents. */
export function toCents(amount: string): Cents {
  const match = /^(-)?(\d+)(?:\.(\d{1,2}))?$/.exec(amount.trim());
  if (!match) throw new SyntaxError(`Not an amount: ${amount}`);
  const [, sign, whole, fraction = ""] = match;
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  return sign ? -cents : cents;
}

/**
 * Divide and round half-up (away from zero) to an integer, exactly, for the
 * integer numerators money code produces.
 */
export function divideHalfUp(numerator: number, denominator: number): number {
  if (!Number.isSafeInteger(numerator) || !Number.isSafeInteger(denominator))
    throw new RangeError("divideHalfUp needs safe integers");
  if (denominator <= 0) throw new RangeError("Denominator must be positive");
  const magnitude = Math.floor(
    (2 * Math.abs(numerator) + denominator) / (2 * denominator),
  );
  return numerator < 0 ? -magnitude : magnitude;
}

export function formatCents(cents: Cents, currency = "USD"): string {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  const whole = Math.floor(absolute / 100).toLocaleString("en-US");
  const fraction = String(absolute % 100).padStart(2, "0");
  return `${sign}${currency === "USD" ? "$" : `${currency} `}${whole}.${fraction}`;
}

export function sumCents(values: readonly Cents[]): Cents {
  return values.reduce((total, value) => total + value, 0);
}
