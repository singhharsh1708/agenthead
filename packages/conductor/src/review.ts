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

/** Parse only the final verdict; never accept a quoted or earlier SHIP. */
export function parseReview(output: string): Review {
  const lines = output.trim().split(/\r?\n/);
  const verdict = /^VERDICT: (SHIP|BLOCK)$/.exec(lines.pop() ?? "")?.[1];
  if (!verdict || lines.some((line) => /^VERDICT:/.test(line))) {
    throw new Error(
      "Review must end with exactly one VERDICT: SHIP or VERDICT: BLOCK line",
    );
  }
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
  return { verdict: verdict as Review["verdict"], findings: text, checks };
}
