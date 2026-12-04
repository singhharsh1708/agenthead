export interface ParseOptions {
  /** Field separator; a comma unless the file says otherwise. */
  delimiter?: string;
}

/** Split CSV text into rows of fields, following RFC 4180 quoting. Blank lines are skipped. */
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
  let row: string[] = [];
  let field = "";
  let quoted = false;
  let started = false;
  const endRow = () => {
    if (started || row.length > 0) {
      row.push(field);
      rows.push(row);
    }
    row = [];
    field = "";
    started = false;
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index]!;
    if (quoted) {
      if (character !== '"') field += character;
      else if (text[index + 1] === '"') {
        field += '"';
        index++;
      } else quoted = false;
    } else if (character === '"') {
      quoted = true;
      started = true;
    } else if (character === delimiter) {
      row.push(field);
      field = "";
      started = true;
    } else if (character === "\n" || character === "\r") {
      if (character === "\r" && text[index + 1] === "\n") index++;
      endRow();
    } else {
      field += character;
      started = true;
    }
  }
  endRow();
  return rows;
}
