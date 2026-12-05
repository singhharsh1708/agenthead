export interface ReviewCheck {
  command: string;
  exitCode: number;
  output: string;
}

export interface Review {
  verdict: "SHIP" | "BLOCK";
  findings: string;
  checks: ReviewCheck[];
}

/** Only one exact, final verdict line is a reviewer's verdict. */
export function reviewerVerdict(output: string): Review["verdict"] | undefined {
  const lines = output.trim().split(/\r?\n/);
  const finalLine = lines.at(-1) ?? "";
  const verdict = /^VERDICT: (SHIP|BLOCK)$/.exec(finalLine)?.[1];
  return verdict && !lines.slice(0, -1).some((line) => /^VERDICT:/.test(line))
    ? (verdict as Review["verdict"])
    : undefined;
}

/** Parse only the final verdict; never accept a quoted or earlier SHIP. */
export function parseReview(output: string): Review {
  const lines = output.trim().split(/\r?\n/);
  const verdict = reviewerVerdict(output);
  if (!verdict)
    return {
      verdict: "BLOCK",
      findings: `${output.trim()}\nno valid VERDICT line`.trim(),
      checks: [],
    };
  lines.pop();
  const checks: ReviewCheck[] = [];
  const findings: string[] = [];
  for (const line of lines) {
    if (!line.startsWith("CHECK: ")) {
      findings.push(line);
      continue;
    }
    let check: ReviewCheck;
    try {
      check = JSON.parse(line.slice(7)) as ReviewCheck;
      if (
        !check ||
        typeof check.command !== "string" ||
        !check.command.trim() ||
        !Number.isSafeInteger(check.exitCode) ||
        typeof check.output !== "string"
      )
        throw new Error();
    } catch {
      throw new Error(
        "Invalid CHECK: report; expected command, integer exitCode and string output",
      );
    }
    checks.push(check);
  }
  const text = findings.join("\n").trim();
  if (!text) throw new Error("Review must include findings before the verdict");
  return {
    verdict,
    findings: text,
    checks,
  };
}
