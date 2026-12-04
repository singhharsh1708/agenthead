export interface StringifyOptions {
  delimiter?: string;
  lineBreak?: "\n" | "\r\n";
}

function quote(field: string, delimiter: string): string {
  return field.includes(delimiter) || /["\r\n]/.test(field)
    ? `"${field.replaceAll('"', '""')}"`
    : field;
}

/** Write rows as CSV, quoting only the fields that need it. */
export function stringifyCsv(
  rows: readonly (readonly string[])[],
  options: StringifyOptions = {},
): string {
  const delimiter = options.delimiter ?? ",";
  const lineBreak = options.lineBreak ?? "\r\n";
  return (
    rows
      .map((row) => row.map((field) => quote(field, delimiter)).join(delimiter))
      .join(lineBreak) + lineBreak
  );
}
