import { Readable } from "node:stream";
import { terminal, confirmationCode, resetTerminal } from "./terminal.js";
import { run } from "../../cli/src/cli.js";
import {
  ApprovalRequired,
  type ApprovalOptions,
  type ApprovalRequest,
} from "../src/audit.js";

/** Exercise the real human-facing command with controlled terminal streams. */
export async function authorise(
  root: string,
  id: string,
  stdinTTY = true,
  stdoutTTY = true,
) {
  resetTerminal();
  terminal.reply = (output, input) =>
    input.write(`${confirmationCode(output)}\n`);
  let stdout = "";
  let stderr = "";
  const code = await run(["security", "approve", id], {
    cwd: root,
    stdin: Object.assign(Readable.from([]), { isTTY: stdinTTY }),
    stdout: {
      isTTY: stdoutTTY,
      write: (chunk) => {
        stdout += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}

export async function withApprovals<T>(
  root: string,
  execute: (options: ApprovalOptions) => Promise<T>,
  accept: (request: ApprovalRequest) => boolean = () => true,
): Promise<T> {
  let options: ApprovalOptions = {};
  // Remediation execution and patch application are separate requests.
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      return await execute(options);
    } catch (error) {
      if (!(error instanceof ApprovalRequired) || !accept(error.request))
        throw error;
      const result = await authorise(root, error.request.id);
      if (result.code !== 0) throw new Error(result.stderr, { cause: error });
      options = { approve: error.request.id };
    }
  }
  throw new Error("Unexpected additional approval request");
}
