import process from "node:process";
import { UsageError, type Context } from "./context.js";
import { ingest, init, pack, recover, stats } from "./commands.js";

export const help = `Usage: cortex <command> [options]

  init                                    Create .cortex/ in the current directory
  ingest <file | ->                       Store a file, or piped output, as evidence.
                                          Secrets are redacted first. Piped input is a
                                          tool_output; a file is a source.
                                          Binary evidence is not searchable or packed;
                                          recover it by the returned handle.
      --kind <kind>                       Override the evidence kind
  pack --task "<text>" --budget <tokens>  Print the evidence for a task within a token budget.
                                          The budget counts evidence text only, not the task,
                                          the headers or the omission notes.
  recover <handle>                        Print the original behind a recovery handle
  stats                                   Store size, records by kind, recoveries, tokens saved

Recoveries count core recovery calls from all clients, including failed attempts.

Every command accepts --json for machine-readable output. Errors exit non-zero
(2 for a usage error, 1 otherwise) and print to stderr.
`;

const commands = { init, ingest, pack, recover, stats };

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Run the CLI and return the exit code. */
export async function run(argv: string[], ctx: Context): Promise<number> {
  const [name, ...args] = argv;
  if (name === "--help" || name === "-h" || name === "help") {
    ctx.stdout.write(help);
    return 0;
  }
  const json = args.includes("--json");
  try {
    if (name === undefined) throw new UsageError("Missing command");
    if (!Object.hasOwn(commands, name)) {
      throw new UsageError(`Unknown command ${JSON.stringify(name)}`);
    }
    if (args.includes("--help") || args.includes("-h")) {
      ctx.stdout.write(help);
      return 0;
    }
    await commands[name as keyof typeof commands](args, ctx);
    return 0;
  } catch (error) {
    const message = describe(error);
    const usage = error instanceof UsageError;
    ctx.stderr.write(
      json
        ? JSON.stringify({ error: message }) + "\n"
        : `cortex: ${message}\n` +
            (usage ? "Run `cortex --help` for usage.\n" : ""),
    );
    return usage ? 2 : 1;
  }
}

export function main(argv: string[]): Promise<number> {
  return run(argv, {
    cwd: process.cwd(),
    stdin: process.stdin,
    stdout: process.stdout,
    stderr: process.stderr,
  });
}
