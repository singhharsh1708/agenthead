import { randomInt } from "node:crypto";
import { closeSync, openSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { isatty, ReadStream } from "node:tty";

/** Terminal friction only: a process running as the same OS user can drive a PTY. */
export async function confirmSecurityRequest(
  action: "approve" | "deny",
  request: Record<string, unknown>,
): Promise<boolean> {
  let fd: number | undefined;
  let input: ReadStream | undefined;
  try {
    // Never read stdin or send the challenge to stdout/stderr or persistent state.
    fd = openSync("/dev/tty", "r+");
    if (!isatty(fd)) return false;
    input = new ReadStream(fd);
    const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789";
    const code = Array.from(
      { length: 6 },
      () => alphabet[randomInt(alphabet.length)],
    ).join("");
    return await new Promise<boolean>((resolve) => {
      const lines = createInterface({ input: input!, crlfDelay: Infinity });
      let finished = false;
      const timer = setTimeout(() => finish(false), 60_000);
      function finish(confirmed: boolean) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        lines.close();
        resolve(confirmed);
      }
      lines.once("line", (line) => finish(line === code));
      lines.once("close", () => finish(false));
      lines.once("error", () => finish(false));
      input!.once("error", () => finish(false));
      input!.once("close", () => finish(false));
      try {
        // JSON escaping prevents request data from injecting terminal controls.
        writeSync(
          fd!,
          `Review security request to ${action}:\n${JSON.stringify(request, null, 2)}\nConfirmation code: ${code}\nType the code exactly within 60 seconds to ${action}: `,
        );
      } catch {
        finish(false);
      }
    });
  } catch {
    return false;
  } finally {
    if (input) input.destroy();
    else if (fd !== undefined) closeSync(fd);
  }
}
