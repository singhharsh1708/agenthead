import { stripVTControlCharacters } from "node:util";

// Match reporter output on an uncolored copy. Retained lines keep their bytes.
const runnerHeader =
  /^[ \t]*(?:RUN[ \t]+v\d|Test Suites:|Test Files[ \t]+\d|Tests:[ \t]*\d|={2,}[ \t]*test session starts|(?:PASS|FAIL)[ \t]+\S|\S+\.py::\S)/m;

export function isTestOutput(text: string): boolean {
  return runnerHeader.test(stripVTControlCharacters(text));
}

const suiteHeader = /^ ?(?:PASS|FAIL)\s+\S/;
const detailHeader =
  /^[\s⎯─=-]*(?:Failed (?:Tests|Suites)|Unhandled Errors|FAILURES|ERRORS|short test summary info|warnings summary)\b/;

function passingLine(line: string): boolean {
  if (/^\s*[✓✔]\s+/.test(line)) {
    // A green suite can contain skipped tests or pending cases.
    return !/\|\s*\d+ (?:failed|skipped|todo)\b/i.test(line);
  }
  if (/^ ?PASS\s+\S/.test(line)) return true;
  if (/^\S+\.py::/.test(line)) {
    return /\sPASSED(?:\s+\[\s*\d+%\])?$/.test(line);
  }
  // Non-verbose pytest uses one dot per passing test. Mixed rows carry outcomes.
  return /^\S+\.py\s+\.+(?:\s+\[\s*\d+%\])?$/.test(line);
}

export function foldTestOutput(text: string): string {
  const lines = text.split(/(?<=\n)/);
  const output: string[] = [];
  let runStart = 0;
  let jestDiagnostic = false;
  for (let i = 0; i <= lines.length; i++) {
    const line = stripVTControlCharacters(lines[i] ?? "").trimEnd();
    if (suiteHeader.test(line)) jestDiagnostic = false;
    if (/^\s*●\s/.test(line)) jestDiagnostic = true;
    if (!jestDiagnostic && passingLine(line)) continue;

    if (i > runStart) {
      const original = lines.slice(runStart, i).join("");
      const ending = original.match(/\r?\n$/)?.[0] ?? "";
      const count = i - runStart;
      const marker = `[${count} passing ${count === 1 ? "line" : "lines"}]${ending}`;
      output.push(marker.length < original.length ? marker : original);
    }
    if (i === lines.length) break;
    if (detailHeader.test(line)) {
      // Failure reports can contain arbitrary assertion text, including pass marks.
      output.push(lines.slice(i).join(""));
      break;
    }
    output.push(lines[i]!);
    runStart = i + 1;
  }
  return output.join("");
}
