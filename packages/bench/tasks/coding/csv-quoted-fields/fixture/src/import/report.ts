import type { ImportResult } from "./importer.js";

export function formatReport(file: string, result: ImportResult): string {
  const lines = [
    `${file}: ${result.records.length} imported, ${result.problems.length} problem(s)`,
  ];
  for (const problem of result.problems.slice(0, 50))
    lines.push(`  row ${problem.row}, ${problem.column}: ${problem.message}`);
  if (result.problems.length > 50)
    lines.push(`  ... and ${result.problems.length - 50} more`);
  return lines.join("\n");
}
