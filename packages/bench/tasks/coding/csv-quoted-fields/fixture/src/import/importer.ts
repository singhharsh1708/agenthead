import { parseCsv, type ParseOptions } from "../csv/parse.js";
import { coerce, CoercionError, type Value } from "./coerce.js";
import type { Schema } from "./schema.js";

export interface ImportProblem {
  row: number;
  column: string;
  message: string;
}

export interface ImportResult {
  records: Record<string, Value>[];
  problems: ImportProblem[];
}

export function importRows(
  text: string,
  schema: Schema,
  options: ParseOptions = {},
): ImportResult {
  const [header, ...rows] = parseCsv(text, options);
  if (!header) return { records: [], problems: [] };
  const missing = Object.keys(schema).filter(
    (column) => !header.includes(column),
  );
  if (missing.length > 0)
    throw new Error(`Missing columns: ${missing.join(", ")}`);
  const records: Record<string, Value>[] = [];
  const problems: ImportProblem[] = [];
  rows.forEach((fields, index) => {
    const record: Record<string, Value> = {};
    let ok = true;
    for (const [column, type] of Object.entries(schema)) {
      const field = fields[header.indexOf(column)] ?? "";
      try {
        record[column] = coerce(field, type);
      } catch (error) {
        if (!(error instanceof CoercionError)) throw error;
        problems.push({ row: index + 2, column, message: error.message });
        ok = false;
      }
    }
    if (ok) records.push(record);
  });
  return { records, problems };
}
