import { foldDuplicates } from "./duplicates.js";

// Common CI, Python logging and clock-only prefixes, optionally bracketed.
const timestamp =
  /^(\[?(?:(\d{4}-\d{2}-\d{2})[T ])?\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\]?)[ \t]/m;
const stackFrame =
  /^(?:[ \t]+at [^\r\n]+(?::\d+:\d+|\((?:<anonymous>|native)\))|[ \t]+File "[^"\r\n]+", line \d+|Traceback \(most recent call last\):)/m;
const npmLine = /^npm (?:info|warn|error|ERR!|http|verbose|sill) /im;

export function isLog(text: string): boolean {
  return timestamp.test(text) || stackFrame.test(text) || npmLine.test(text);
}

export function foldLogs(text: string): string {
  if (!isLog(text)) return text;
  const lines = text.split(/(?<=\n)/);
  const output: string[] = [];
  let previousStamp: string | undefined;
  let previousDate: string | undefined;
  for (let i = 0; i < lines.length;) {
    const line = lines[i]!;
    const match = timestamp.exec(line);
    if (match?.index !== 0) {
      output.push(line);
      previousStamp = previousDate = undefined;
      i++;
      continue;
    }
    const stamp = match[1]!;
    const date = match[2];
    const message = line.slice(match[0].length).replace(/\r?\n$/, "");
    let end = i + 1;
    while (end < lines.length) {
      const another = timestamp.exec(lines[end]!);
      if (
        another?.index !== 0 ||
        lines[end]!.slice(another[0].length).replace(/\r?\n$/, "") !== message
      )
        break;
      end++;
    }
    let prefix = match[0];
    if (stamp === previousStamp) {
      prefix = "  ";
    } else if (date && date === previousDate) {
      prefix = prefix.replace(/\d{4}-\d{2}-\d{2}[T ]/, "");
    }
    const count = end === i + 1 ? "" : ` [×${end - i}]`;
    const ending = /\r?\n$/.exec(lines[end - 1]!)?.[0] ?? "";
    output.push(prefix + message + count + ending);
    // The view shows the first timestamp of a run. Only abbreviate the next
    // timestamp against a prefix that the reader has actually seen.
    previousStamp = stamp;
    previousDate = date;
    i = end;
  }
  // Adjacent equal frame sequences also cover Python source and caret lines
  // that belong to a frame, as well as mutually recursive Node frames.
  return foldDuplicates(output.join(""));
}
