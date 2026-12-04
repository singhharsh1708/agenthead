import type { ColumnType } from "./schema.js";

export type Value = string | number | boolean | null;

export class CoercionError extends Error {
  override readonly name = "CoercionError";
}

const truthy = new Set(["true", "yes", "1"]);
const falsy = new Set(["false", "no", "0"]);

/** Convert one field to its column's type. Empty fields become null. */
export function coerce(field: string, type: ColumnType): Value {
  if (field === "") return null;
  switch (type) {
    case "string":
      return field;
    case "number": {
      const value = Number(field.replace(/,(?=\d{3}\b)/g, ""));
      if (!Number.isFinite(value))
        throw new CoercionError(`not a number: ${field}`);
      return value;
    }
    case "integer": {
      if (!/^-?\d+$/.test(field))
        throw new CoercionError(`not an integer: ${field}`);
      return Number(field);
    }
    case "boolean": {
      const lower = field.toLowerCase();
      if (truthy.has(lower)) return true;
      if (falsy.has(lower)) return false;
      throw new CoercionError(`not a boolean: ${field}`);
    }
    case "date": {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(field) || Number.isNaN(Date.parse(field)))
        throw new CoercionError(`not a date: ${field}`);
      return field;
    }
  }
}
