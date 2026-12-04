import {
  appendFileSync,
  existsSync,
  lstatSync,
  readFileSync,
  readdirSync,
} from "node:fs";
import { join } from "node:path";

/**
 * What the store itself does not track: how often context was packed and
 * recovered, and the tokens that compressed views saved. Counts only, so the
 * ledger holds nothing that needs the secret filter.
 */
export type LedgerEvent =
  | { type: "pack"; usedTokens: number; savedTokens: number; omitted: number }
  | { type: "recover" };

export interface LedgerTotals {
  packs: number;
  recoveries: number;
  tokensSaved: number;
}

const ledgerFile = ".cortex/cli-events.jsonl";

function refuseSymlink(path: string): void {
  if (existsSync(path) && lstatSync(path).isSymbolicLink()) {
    throw new Error(`${path} is a symbolic link; refusing to follow it`);
  }
}

export function recordEvent(cwd: string, event: LedgerEvent): void {
  const path = join(cwd, ledgerFile);
  refuseSymlink(join(cwd, ".cortex"));
  refuseSymlink(path);
  appendFileSync(
    path,
    JSON.stringify({ at: new Date().toISOString(), ...event }) + "\n",
  );
}

export function readTotals(cwd: string): LedgerTotals {
  const totals: LedgerTotals = { packs: 0, recoveries: 0, tokensSaved: 0 };
  const path = join(cwd, ledgerFile);
  if (!existsSync(path)) return totals;
  refuseSymlink(path);
  for (const line of readFileSync(path, "utf8").split("\n")) {
    if (!line) continue;
    let event: LedgerEvent;
    try {
      event = JSON.parse(line) as LedgerEvent;
    } catch {
      continue; // A torn final line from a crashed run must not break stats.
    }
    if (event.type === "pack") {
      totals.packs++;
      totals.tokensSaved += event.savedTokens;
    } else if (event.type === "recover") {
      totals.recoveries++;
    }
  }
  return totals;
}

/** Bytes under a directory, without following symbolic links. */
export function directorySize(path: string): number {
  let total = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    total += entry.isDirectory() ? directorySize(child) : lstatSync(child).size;
  }
  return total;
}
