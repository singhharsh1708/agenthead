import { divideHalfUp, type Cents } from "./money.js";

/** Sales tax and VAT rates in basis points, by billing region. */
export const taxRates: Readonly<Record<string, number>> = Object.freeze({
  "US-TX-AUSTIN": 825,
  "US-TX-HOUSTON": 825,
  "US-CA-SF": 863,
  "US-CA-LA": 950,
  "US-NY-NYC": 888,
  "US-WA-SEATTLE": 1035,
  "US-OR": 0,
  "US-MT": 0,
  CA: 500,
  GB: 2000,
  DE: 1900,
  FR: 2000,
  IE: 2300,
  NL: 2100,
});

export function rateFor(region: string): number {
  const rate = taxRates[region];
  if (rate === undefined) throw new Error(`No tax rate for region ${region}`);
  return rate;
}

/** Tax on an amount at the region's rate, rounded half-up to the cent. */
export function taxOn(amount: Cents, region: string): Cents {
  return divideHalfUp(amount * rateFor(region), 10_000);
}
