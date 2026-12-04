const hunkHeader = /^@@ -\d+(?:,(\d+))? \+\d+(?:,(\d+))? @@/;

export function isDiff(text: string): boolean {
  return (
    /^diff --git /m.test(text) ||
    /^--- [^\n]+\n\+\+\+ [^\n]+\n@@ -\d/m.test(text)
  );
}

// Keep context next to edits. In long additions or deletions, show both ends.
function previewRun(
  lines: string[],
  start: number,
  end: number,
  keepFirst: number,
  keepLast: number,
  label: string,
): string {
  const from = start + keepFirst;
  const to = end - keepLast;
  if (to - from > 1) {
    const eol = lines[to - 1]!.match(/\r?\n$/)?.[0] ?? "";
    const marker = `[… ${to - from} ${label} lines omitted]${eol}`;
    if (marker.length < lines.slice(from, to).join("").length) {
      return (
        lines.slice(start, from).join("") +
        marker +
        lines.slice(to, end).join("")
      );
    }
  }
  return lines.slice(start, end).join("");
}

export function foldDiff(text: string): string {
  if (!isDiff(text)) return text;
  const lines = text.split(/(?<=\n)/);
  if (lines.length < 24) return text;
  const view: string[] = [];
  for (let i = 0; i < lines.length;) {
    const line = lines[i++]!;
    view.push(line);
    const header = hunkHeader.exec(line);
    if (!header) continue;
    let oldLines = Number(header[1] ?? 1);
    let newLines = Number(header[2] ?? 1);
    const hunkStart = i;
    // Respect the ranges so a subsequent file header cannot join a run of edits.
    while (i < lines.length && (oldLines > 0 || newLines > 0)) {
      const prefix = lines[i]![0];
      if (lines[i]!.startsWith("\\ No newline at end of file")) {
        view.push(lines[i++]!);
        continue;
      }
      if (prefix !== " " && prefix !== "+" && prefix !== "-") break;
      const available =
        prefix === "+"
          ? newLines
          : prefix === "-"
            ? oldLines
            : Math.min(oldLines, newLines);
      const start = i;
      while (i - start < available && lines[i]?.[0] === prefix) i++;
      const count = i - start;
      if (!count) break;
      if (prefix !== "+") oldLines -= count;
      if (prefix !== "-") newLines -= count;
      if (prefix === " ") {
        view.push(
          previewRun(
            lines,
            start,
            i,
            start === hunkStart ? 0 : 1,
            oldLines || newLines ? 1 : 0,
            "context",
          ),
        );
      } else {
        view.push(
          previewRun(
            lines,
            start,
            i,
            3,
            3,
            prefix === "+" ? "added" : "deleted",
          ),
        );
      }
    }
  }
  return view.join("");
}
