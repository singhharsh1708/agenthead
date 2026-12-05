export type Language = "typescript" | "tsx" | "javascript" | "python";

/** One-based lines and columns; end is exclusive. Columns count UTF-16 units. */
export interface Location {
  file: string;
  line: number;
  column: number;
  endLine: number;
  endColumn: number;
}

export interface SymbolDefinition extends Location {
  name: string;
  qualifiedName: string;
  /** Tree-sitter declaration header; absent on local bindings and older caches. */
  outline?: { signature: string; depth: number };
  kind:
    | "function"
    | "class"
    | "method"
    | "variable"
    | "interface"
    | "type"
    | "enum";
}

export interface Import extends Location {
  /** Literal module specifier, including Python's relative dots. */
  source: string;
  /** Null for external, dynamic or otherwise unresolved modules. */
  target: string | null;
  bindings: { imported: string; local: string }[];
  kind: "import" | "export" | "require" | "dynamic";
}

export interface Call extends Location {
  name: string;
  callee: string;
  caller: string | null;
  kind: "call" | "new";
}

/** Syntactic name occurrence, excluding declaration names, comments and strings. */
export interface Reference extends Location {
  name: string;
}

export interface FileGraph {
  file: string;
  language: Language;
  hash: string;
  hasErrors: boolean;
  symbols: SymbolDefinition[];
  imports: Import[];
  calls: Call[];
  references: Reference[];
}

export interface IndexReport {
  totalFiles: number;
  parsedFiles: number;
  reusedFiles: number;
  removedFiles: number;
  /** 0–100; an empty project is 100% reused. */
  reusePercentage: number;
  filesWithErrors: string[];
  /**
   * What this run changed in the graph, each list sorted: files it added,
   * files whose entries it replaced and files it removed.
   */
  changes: { added: string[]; changed: string[]; removed: string[] };
}
