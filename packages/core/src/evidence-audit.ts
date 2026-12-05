import { createHash } from "node:crypto";
import Database from "better-sqlite3";

interface TableSnapshot {
  key: string;
  maxId: bigint | null;
  hash: string;
}

export interface EvidenceRowsSnapshot {
  schema: string;
  tables: Map<string, TableSnapshot>;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

/** Read a consistent view without migrating, checkpointing or writing the store.
 * With a baseline, hash only rows at or below its per-table append boundary.
 */
export function snapshotEvidenceRows(
  path: string,
  baseline?: EvidenceRowsSnapshot,
): EvidenceRowsSnapshot {
  const db = new Database(path, { readonly: true, fileMustExist: true });
  try {
    return db.transaction(() => {
      const schema = JSON.stringify(
        db
          .prepare(
            "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
          )
          .raw()
          .all(),
      );
      const tables = new Map<string, TableSnapshot>();
      // FTS virtual/shadow tables and sqlite_sequence are mutable indexes and
      // counters. Audit their source rows, rather than index pages changed by put.
      const names = db
        .prepare<[], { name: string }>(
          "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all();
      for (const { name } of names) {
        const table = quote(name);
        const columns = db
          .prepare<[], { name: string; type: string }>(
            `PRAGMA table_info(${table})`,
          )
          .all();
        // Evidence IDs are content hashes; evidence and composite-key tables
        // use their monotonic rowid instead of a textual/nonexistent id.
        const key = columns.some(
          ({ name, type }) => name === "id" && type === "INTEGER",
        )
          ? "id"
          : "rowid";
        const previous = baseline?.tables.get(name);
        const maxId = previous
          ? previous.maxId
          : (db
              .prepare<[], bigint | null>(`SELECT MAX(${key}) FROM ${table}`)
              .safeIntegers()
              .pluck()
              .get() ?? null);
        const digest = createHash("sha256");
        if (maxId !== null) {
          const rows = db
            .prepare<[bigint], unknown[]>(
              `SELECT ${key}, * FROM ${table} WHERE ${key} <= ? ORDER BY ${key}`,
            )
            .raw()
            .safeIntegers()
            .iterate(maxId);
          for (const row of rows) {
            digest.update(
              JSON.stringify(
                row.map((value) =>
                  Buffer.isBuffer(value)
                    ? ["blob", value.toString("hex")]
                    : [typeof value, value === null ? null : String(value)],
                ),
              ) + "\n",
            );
          }
        }
        tables.set(name, { key, maxId, hash: digest.digest("hex") });
      }
      return { schema, tables };
    })();
  } finally {
    db.close();
  }
}
