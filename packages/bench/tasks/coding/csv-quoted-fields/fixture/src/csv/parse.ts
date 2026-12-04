export interface ParseOptions {
  /** Field separator; a comma unless the file says otherwise. */
  delimiter?: string;
}

function unquote(field: string): string {
  return field.length >= 2 && field.startsWith('"') && field.endsWith('"')
    ? field.slice(1, -1)
    : field;
}

/** Split CSV text into rows of fields. Blank lines are skipped. */
export function parseCsv(text: string, options: ParseOptions = {}): string[][] {
  const delimiter = options.delimiter ?? ",";
  if (
    delimiter.length !== 1 ||
    delimiter === '"' ||
    delimiter === "\n" ||
    delimiter === "\r"
  )
    throw new Error(`Unsupported delimiter ${JSON.stringify(delimiter)}`);
  const rows: string[][] = [];
  for (const line of text.split(/\r?\n/)) {
    if (line === "") continue;
    rows.push(line.split(delimiter).map(unquote));
  }
  return rows;
}
