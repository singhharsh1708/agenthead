import { createHash } from "node:crypto";
import Database from "better-sqlite3";

interface TableSnapshot {
  key: string;
  maxId: bigint | null;
  hash: string;
  freshIds?: Set<bigint>;
}

export interface EvidenceRowsSnapshot {
  schema: string;
  tables: Map<string, TableSnapshot>;
}

const quote = (name: string) => `"${name.replaceAll('"', '""')}"`;

// Only AgentHead's documented task updates may rewrite existing memory fields.
// Keep unknown columns, identity fields and every other table hashed.
const mutableTaskColumns = new Set([
  "title",
  "status",
  "notes",
  "updated_at",
  "links",
]);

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
      const schema = JSON.stringify({
        userVersion: db.pragma("user_version", { simple: true }),
        applicationId: db.pragma("application_id", { simple: true }),
        objects: db
          .prepare(
            "SELECT type, name, tbl_name, sql FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
          )
          .raw()
          .all(),
      });
      const tables = new Map<string, TableSnapshot>();
      // FTS virtual/shadow tables and sqlite_sequence are mutable indexes and
      // counters. Audit their source rows, rather than index pages changed by put.
      // Includes security_audit and security_findings, with no mutable columns.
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
        const freshIds =
          name === "evidence"
            ? (previous?.freshIds ?? new Set<bigint>())
            : undefined;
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
            const audited = row.flatMap((value, index) => {
              const column = columns[index - 1]?.name;
              if (
                name === "memory_tasks" &&
                mutableTaskColumns.has(column ?? "")
              )
                return [];
              if (name === "evidence" && column === "stale") {
                const id = row[0] as bigint;
                if (!previous && value === 0n) freshIds!.add(id);
                // Normalize only 0 -> 1. Already-stale evidence cannot become
                // fresh again, and other stale values remain audited.
                if (previous?.freshIds?.has(id) && value === 1n) value = 0n;
              }
              return [
                Buffer.isBuffer(value)
                  ? ["blob", value.toString("hex")]
                  : [typeof value, value === null ? null : String(value)],
              ];
            });
            digest.update(JSON.stringify(audited) + "\n");
          }
        }
        tables.set(name, { key, maxId, hash: digest.digest("hex"), freshIds });
      }
      return { schema, tables };
    })();
  } finally {
    db.close();
  }
}
