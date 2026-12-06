import type { Context } from "./context.js";

/** No default consent: EOF, empty input and non-terminals all decline. */
export async function confirmSetup(
  ctx: Context,
  question: string,
): Promise<boolean> {
  if (!ctx.stdin.isTTY || !ctx.stdout.isTTY) return false;
  ctx.stderr.write(`${question} [y/N] `);
  let answer = "";
  for await (const chunk of ctx.stdin) {
    answer += Buffer.from(chunk).toString("utf8");
    if (/[\r\n]/.test(answer)) break;
  }
  return /^y(?:es)?$/i.test(answer.trim());
}
