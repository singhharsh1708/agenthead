import { BadRequestError } from "./errors.js";

export interface IntRange {
  min: number;
  max: number;
  fallback: number;
}

/** Parse an optional integer query parameter, or throw a 400. */
export function parseIntParam(
  name: string,
  value: string | undefined,
  range: IntRange,
): number {
  if (value === undefined) return range.fallback;
  if (!/^-?\d+$/.test(value))
    throw new BadRequestError(`${name} must be an integer`);
  const parsed = Number(value);
  if (parsed < range.min || parsed > range.max)
    throw new BadRequestError(
      `${name} must be between ${range.min} and ${range.max}`,
    );
  return parsed;
}

export function requireId(prefix: string, value: string): string {
  if (!new RegExp(`^${prefix}_[0-9a-z]{6,}$`).test(value))
    throw new BadRequestError(`Expected a ${prefix} id`);
  return value;
}
