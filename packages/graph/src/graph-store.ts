import { isUtf8 } from "node:buffer";
import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, sep } from "node:path";
import Database from "better-sqlite3";
import {
  ExcludedPathError,
  OutsideProjectError,
  StoreSourceError,
  WorkspaceBoundary,
  openDatabaseSnapshot,
  type GraphSignals,
  type WorkspaceBoundaryOptions,
} from "@agenthead/core";
import { migrate, schemaVersion } from "./migrations.js";
import { createGraphSignals } from "./graph-signals.js";
import { languageFor, parseFile } from "./parser.js";
import { resolveImport } from "./resolve-import.js";
import type {
  Call,
  FileGraph,
  Import,
  IndexReport,
  Reference,
  SymbolDefinition,
} from "./types.js";

// Bump when extraction or grammar versions change, even if schema is unchanged.
const parserVersion = "@vscode/tree-sitter-wasm@0.3.1/extractor-3";
const ignored =
  /(?:^|\/)(?:\.git|node_modules|dist|build|\.next|out|coverage|__pycache__|\.venv|venv)(?:\/|$)|\.min\.js$/i;
type Entry = SymbolDefinition | Import | Call | Reference;
type Kind = "symbol" | "import" | "call" | "reference";
interface FileRow {
  path: string;
  hash: string;
  language: FileGraph["language"];
  parser_version: string;
  has_errors: number;
}

/** One durable, rebuildable syntactic graph per project. */
export class GraphStore {
  /** The project root and exclusions every query applies, including generated directories. */
  readonly boundary: WorkspaceBoundary;
  private readonly db: Database.Database;
  private readonly inspection?: ReturnType<typeof openDatabaseSnapshot>;
  private indexing = false;

  constructor(
    project: string,
    options: WorkspaceBoundaryOptions & { readonly?: boolean } = {},
  ) {
    this.boundary = new WorkspaceBoundary(project, {
      excludedPaths: [ignored, ...(options.excludedPaths ?? [])],
    });
    const database = ".agenthead/graph.db";
    const path = this.boundary.resolveStorage(database);
    for (const suffix of ["-journal", "-wal", "-shm"])
      this.boundary.resolveStorage(database + suffix);
    if (!options.readonly) mkdirSync(dirname(path), { recursive: true });
    if (options.readonly) {
      this.inspection = openDatabaseSnapshot(path);
      this.db = this.inspection.database;
    } else this.db = new Database(path);
    try {
      if (options.readonly) {
        const version = this.db.pragma("user_version", { simple: true });
        if (version !== schemaVersion)
          throw new Error(`Unsupported graph database version ${version}`);
      } else {
        this.db.pragma("foreign_keys = ON");
        this.db.pragma("journal_mode = WAL");
        migrate(this.db);
      }
    } catch (error) {
      if (this.inspection) this.inspection.close();
      else this.db.close();
      throw error;
    }
  }

  /** Hash every permitted source; parse only new, changed or version-invalid files. */
  async index(): Promise<IndexReport> {
    if (this.indexing) throw new Error("Indexing is already in progress");
    this.indexing = true;
    try {
      const previous = new Map(this.fileRows().map((row) => [row.path, row]));
      const files = this.boundary
        .listSourceFiles()
        .filter((file) => languageFor(file));
      const present = new Set(files);
      const changed: FileGraph[] = [];
      const errors: string[] = [];
      let reusedFiles = 0;
      // Stage before entering a synchronous SQLite transaction. Failed reads or
      // parser failures leave the previous graph intact, including its hashes.
      for (const file of files) {
        const bytes = this.boundary.readSource(file);
        if (!isUtf8(bytes) || bytes.includes(0)) {
          errors.push(file);
          // Drop stale entries and keep imports from linking to skipped files.
          present.delete(file);
          continue;
        }
        const hash = createHash("sha256").update(bytes).digest("hex");
        const old = previous.get(file);
        if (old?.hash === hash && old.parser_version === parserVersion) {
          reusedFiles++;
          if (old.has_errors) errors.push(file);
        } else {
          const graph = await parseFile(
            file,
            bytes.toString("utf8"),
            languageFor(file)!,
            hash,
          );
          changed.push(graph);
          if (graph.hasErrors) errors.push(file);
        }
      }
      const removed = [...previous.keys()].filter((file) => !present.has(file));
      this.db
        .transaction(() => {
          const remove = this.db.prepare(
            "DELETE FROM graph_files WHERE path = ?",
          );
          for (const file of removed) remove.run(file);
          for (const graph of changed) {
            remove.run(graph.file);
            this.db
              .prepare("INSERT INTO graph_files VALUES (?, ?, ?, ?, ?)")
              .run(
                graph.file,
                graph.hash,
                graph.language,
                parserVersion,
                Number(graph.hasErrors),
              );
            this.insert("symbol", graph.symbols);
            this.insert("import", graph.imports);
            this.insert("call", graph.calls);
            this.insert("reference", graph.references);
          }
          // Targets can change when files are added/deleted, even if importers are
          // unchanged. Relink stored imports without reparsing their source files.
          const imports = this.db
            .prepare<
              [],
              { id: number; data: string; language: FileGraph["language"] }
            >(
              `
          SELECT e.id, e.data, f.language FROM graph_entries e
          JOIN graph_files f ON f.path = e.file WHERE e.kind = 'import'
        `,
            )
            .all();
          const update = this.db.prepare(
            "UPDATE graph_entries SET target = ?, data = ? WHERE id = ?",
          );
          for (const row of imports) {
            const entry = JSON.parse(row.data) as Import;
            const target = resolveImport(
              entry.file,
              row.language,
              entry,
              present,
            );
            if (target !== entry.target)
              update.run(target, JSON.stringify({ ...entry, target }), row.id);
          }
        })
        .immediate();
      return {
        totalFiles: files.length,
        parsedFiles: changed.length,
        reusedFiles,
        removedFiles: removed.length,
        reusePercentage: files.length
          ? (100 * reusedFiles) / files.length
          : 100,
        filesWithErrors: errors,
        changes: {
          added: changed
            .filter((graph) => !previous.has(graph.file))
            .map((graph) => graph.file),
          changed: changed
            .filter((graph) => previous.has(graph.file))
            .map((graph) => graph.file),
          removed,
        },
      };
    } finally {
      this.indexing = false;
    }
  }

  private fileRows(): FileRow[] {
    return this.db
      .prepare<[], FileRow>("SELECT * FROM graph_files ORDER BY path")
      .all();
  }

  /** Compare source hashes and parser versions without updating the index. */
  freshness(): { files: number; stale: string[]; filesWithErrors: string[] } {
    const integrity = this.db.pragma("integrity_check", { simple: true });
    if (integrity !== "ok") throw new Error("Graph integrity_check failed");
    const previous = new Map(this.fileRows().map((row) => [row.path, row]));
    const files = this.boundary
      .listSourceFiles()
      .filter((file) => languageFor(file));
    const stale = new Set(previous.keys());
    for (const file of files) {
      const row = previous.get(file);
      const hash = createHash("sha256")
        .update(this.boundary.readSource(file))
        .digest("hex");
      if (row?.hash === hash && row.parser_version === parserVersion)
        stale.delete(file);
      else stale.add(file);
    }
    return {
      files: files.length,
      stale: [...stale].sort(),
      filesWithErrors: [...previous.values()]
        .filter((row) => row.has_errors)
        .map((row) => row.path),
    };
  }

  private insert(kind: Kind, entries: Entry[]): void {
    const insert = this.db.prepare(
      "INSERT INTO graph_entries(file, kind, name, target, data) VALUES (?, ?, ?, ?, ?)",
    );
    for (const entry of entries)
      insert.run(
        entry.file,
        kind,
        "source" in entry ? entry.source : entry.name,
        null,
        JSON.stringify(entry),
      );
  }

  private allowed(file: string): boolean {
    try {
      this.boundary.resolveSource(file);
      return true;
    } catch (error) {
      if (
        error instanceof ExcludedPathError ||
        error instanceof OutsideProjectError ||
        error instanceof StoreSourceError
      )
        return false;
      throw error;
    }
  }

  private entries<T extends Entry>(
    kind: Kind,
    name?: string,
    file?: string,
  ): T[] {
    const clauses = ["kind = ?"];
    const params = [kind as string];
    if (name !== undefined) {
      clauses.push("name = ?");
      params.push(name);
    }
    if (file !== undefined) {
      clauses.push("file = ?");
      params.push(this.normalize(file));
    }
    return this.db
      .prepare<string[], { data: string }>(
        `SELECT data FROM graph_entries WHERE ${clauses.join(" AND ")} ORDER BY file, id`,
      )
      .all(...params)
      .map((row) => JSON.parse(row.data) as T)
      .filter((entry) => this.allowed(entry.file));
  }

  private normalize(file: string): string {
    return this.boundary.resolveSource(file).relativePath.split(sep).join("/");
  }

  definitions(name: string, file?: string): SymbolDefinition[] {
    return this.entries("symbol", name, file);
  }

  references(name: string, file?: string): Reference[] {
    return this.entries("reference", name, file);
  }

  calls(name?: string, file?: string): Call[] {
    return this.entries("call", name, file);
  }

  /** The name of the definition or reference whose range holds a one-based position, end included. */
  nameAt(file: string, line: number, column: number): string | undefined {
    return this.db
      .prepare<[string], { data: string }>(
        "SELECT data FROM graph_entries WHERE file = ? AND kind IN ('symbol', 'reference') ORDER BY id",
      )
      .all(this.normalize(file))
      .map((row) => JSON.parse(row.data) as SymbolDefinition | Reference)
      .find(
        (entry) =>
          entry.line === line &&
          entry.column <= column &&
          column <= entry.endColumn,
      )?.name;
  }

  imports(file?: string): Import[] {
    return this.entries<Import>("import", undefined, file).map((entry) => ({
      ...entry,
      target: entry.target && this.allowed(entry.target) ? entry.target : null,
    }));
  }

  /** Unique, sorted importer paths, including re-exports and literal require/import. */
  importers(file: string): string[] {
    const target = this.normalize(file);
    return this.db
      .prepare<[string], { file: string }>(
        "SELECT DISTINCT file FROM graph_entries WHERE kind = 'import' AND target = ? ORDER BY file",
      )
      .all(target)
      .map((row) => row.file)
      .filter((path) => this.allowed(path));
  }

  /** A deterministic full snapshot, useful for inspection and fixture verification. */
  snapshot(): FileGraph[] {
    return this.db.transaction(() =>
      this.fileRows()
        .filter((row) => this.allowed(row.path))
        .map((row) => ({
          file: row.path,
          hash: row.hash,
          language: row.language,
          hasErrors: Boolean(row.has_errors),
          symbols: this.entries<SymbolDefinition>(
            "symbol",
            undefined,
            row.path,
          ),
          imports: this.imports(row.path),
          calls: this.calls(undefined, row.path),
          references: this.entries<Reference>("reference", undefined, row.path),
        })),
    )();
  }

  /** Detached ranking snapshot; usable after closing this store. */
  signals(): GraphSignals {
    return createGraphSignals(this.snapshot(), (file) => this.normalize(file));
  }

  close(): void {
    if (this.indexing) throw new Error("Cannot close while indexing");
    if (this.inspection) this.inspection.close();
    else this.db.close();
  }
}
