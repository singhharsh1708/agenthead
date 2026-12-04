import type Database from "better-sqlite3";

export const schemaVersion = 1;

export function migrate(db: Database.Database): void {
  db.transaction(() => {
    const version = db.pragma("user_version", { simple: true }) as number;
    if (version < 0 || version > schemaVersion)
      throw new Error(`Unsupported graph database version ${version}`);
    if (version === 0) {
      db.exec(`
        CREATE TABLE graph_files (
          path TEXT PRIMARY KEY,
          hash TEXT NOT NULL,
          language TEXT NOT NULL,
          parser_version TEXT NOT NULL,
          has_errors INTEGER NOT NULL CHECK (has_errors IN (0, 1))
        ) STRICT;
        CREATE TABLE graph_entries (
          id INTEGER PRIMARY KEY,
          file TEXT NOT NULL REFERENCES graph_files(path) ON DELETE CASCADE,
          kind TEXT NOT NULL CHECK (kind IN ('symbol', 'import', 'call', 'reference')),
          name TEXT NOT NULL,
          target TEXT,
          data TEXT NOT NULL
        ) STRICT;
        CREATE INDEX graph_entry_name ON graph_entries(kind, name, file);
        CREATE INDEX graph_entry_file ON graph_entries(file);
        CREATE INDEX graph_import_target ON graph_entries(target) WHERE kind = 'import';
      `);
      db.pragma(`user_version = ${schemaVersion}`);
    }
  }).immediate();
}
