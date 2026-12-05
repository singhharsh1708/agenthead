import { copyFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Database from "better-sqlite3";

/** Inspect a private copy so even SQLite's WAL sidecars cannot alter the source. */
export function openDatabaseSnapshot(file: string): {
  database: Database.Database;
  close(): void;
} {
  const directory = mkdtempSync(join(tmpdir(), "agenthead-sqlite-inspect-"));
  const copy = join(directory, "snapshot.db");
  try {
    copyFileSync(file, copy);
    for (const suffix of ["-wal", "-journal"]) {
      try {
        copyFileSync(file + suffix, copy + suffix);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    const database = new Database(copy, {
      readonly: true,
      fileMustExist: true,
    });
    return {
      database,
      close() {
        try {
          database.close();
        } finally {
          rmSync(directory, { recursive: true, force: true });
        }
      },
    };
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}
