import { readFile } from "node:fs/promises";
import { importRows } from "./import/importer.js";
import { formatReport } from "./import/report.js";
import { schemaFor } from "./import/schema.js";

export async function main(args: string[]): Promise<number> {
  const [command, file, flag, schemaName] = args;
  if (command !== "import" || !file || flag !== "--schema" || !schemaName) {
    process.stderr.write("usage: tabula import <file.csv> --schema <name>\n");
    return 2;
  }
  const result = importRows(
    await readFile(file, "utf8"),
    schemaFor(schemaName),
  );
  process.stdout.write(formatReport(file, result) + "\n");
  return result.problems.length === 0 ? 0 : 1;
}
