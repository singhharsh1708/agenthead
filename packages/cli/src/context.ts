import { existsSync } from "node:fs";
import { join } from "node:path";
import { parseArgs, type ParseArgsOptionsConfig } from "node:util";
import { EvidenceStore } from "@agenthead/core";

export interface Writable {
  write(chunk: string | Uint8Array): unknown;
  isTTY?: boolean;
}

export interface Context {
  /** The project root: every command works on `.agenthead/` under this directory. */
  cwd: string;
  stdin: AsyncIterable<Uint8Array> & { isTTY?: boolean };
  stdout: Writable;
  stderr: Writable;
  /** Start pins the MCP executable so clients can launch it after npx exits. */
  mcpCommand?: string;
}

/** The command line was wrong. Reported with exit code 2. */
export class UsageError extends Error {
  override readonly name = "UsageError";
}

/** The command was valid but could not be completed. Reported with exit code 1. */
export class CommandError extends Error {
  override readonly name = "CommandError";
}

export const databaseFile = join(".agenthead", "agenthead.db");

export function parse<const O extends ParseArgsOptionsConfig>(
  args: string[],
  options: O,
) {
  try {
    return parseArgs({
      args,
      options: { json: { type: "boolean" }, ...options },
      allowPositionals: true,
    });
  } catch (error) {
    throw new UsageError((error as Error).message);
  }
}

/** Open the project's existing store. Never creates one: only `init` does. */
export function openStore(ctx: Context): EvidenceStore {
  if (!existsSync(join(ctx.cwd, databaseFile))) {
    throw new CommandError(
      `No agenthead store in ${ctx.cwd}. Run \`agenthead init\` first.`,
    );
  }
  return new EvidenceStore(ctx.cwd);
}

/** Print `data` as one JSON line when `json` is set, otherwise `text`. */
export function emit(
  ctx: Context,
  json: boolean | undefined,
  data: unknown,
  text: string,
): void {
  ctx.stdout.write(json ? JSON.stringify(data) + "\n" : text + "\n");
}
