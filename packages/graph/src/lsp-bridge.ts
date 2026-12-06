import { isUtf8 } from "node:buffer";
import {
  accessSync,
  constants,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  statSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  delimiter,
  extname,
  isAbsolute,
  join,
  sep,
} from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import {
  agentLaunch,
  binaryCandidates,
  type WorkspaceBoundary,
} from "@agenthead/core";
import type { GraphStore } from "./graph-store.js";
import {
  LspClient,
  LspError,
  type LspFailure as ClientFailure,
} from "./lsp-client.js";
import type { IndexReport, Location } from "./types.js";

/** Why the graph answered: the server was configured off, or it failed. */
export type LspFailure = ClientFailure | "disabled";

export interface LspServerConfig {
  /** An absolute path, or a bare name to look up on PATH. */
  command: string;
  args?: readonly string[];
}

export interface LspBridgeOptions {
  /** TypeScript and JavaScript files. Default: `typescript-language-server --stdio` from PATH. */
  typescript?: LspServerConfig | false;
  /** Python files. Default: `pyright-langserver --stdio` from PATH. */
  python?: LspServerConfig | false;
  /** Milliseconds allowed for a server to answer `initialize`. Default 30,000. */
  startupTimeoutMs?: number;
  /** Milliseconds allowed for each request. Default 30,000. */
  timeoutMs?: number;
}

/** A one-based line and UTF-16 column, as in graph locations. */
export interface LspPosition {
  file: string;
  line: number;
  column: number;
}

export type LspResult =
  | { source: "lsp"; locations: Location[] }
  | { source: "graph"; reason: LspFailure; locations: Location[] };

type Family = "typescript" | "python";
interface Server {
  client: LspClient;
  capabilities: Record<string, unknown>;
  /** Files sent with didOpen, by project-relative path. */
  documents: Map<string, { uri: string; version: number; text: string }>;
}

const defaults: Record<Family, LspServerConfig> = {
  typescript: { command: "typescript-language-server", args: ["--stdio"] },
  python: { command: "pyright-langserver", args: ["--stdio"] },
};
// typescript-language-server options: no automatic type acquisition, which
// downloads @types packages, and no syntax server, which answers while the
// project loads but knows only the open files.
const initializationOptions: Record<Family, unknown> = {
  typescript: {
    disableAutomaticTypingAcquisition: true,
    tsserver: { useSyntaxServer: "never" },
  },
  python: undefined,
};
const languageIds: Record<string, string> = {
  ".ts": "typescript",
  ".mts": "typescript",
  ".cts": "typescript",
  ".tsx": "typescriptreact",
  ".js": "javascript",
  ".mjs": "javascript",
  ".cjs": "javascript",
  ".jsx": "javascriptreact",
  ".py": "python",
};

function familyOf(file: string): Family | undefined {
  const languageId = languageIds[extname(file).toLowerCase()];
  if (!languageId) return undefined;
  return languageId === "python" ? "python" : "typescript";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isIndex(value: unknown): value is number {
  return (
    Number.isInteger(value) &&
    (value as number) >= 0 &&
    (value as number) < 2 ** 31
  );
}

type Range = Record<"start" | "end", { line: number; character: number }>;
function isRange(value: unknown): value is Range {
  if (!isRecord(value) || !isRecord(value.start) || !isRecord(value.end))
    return false;
  const { start, end } = value;
  return (
    isIndex(start.line) &&
    isIndex(start.character) &&
    isIndex(end.line) &&
    isIndex(end.character) &&
    (end.line > start.line ||
      (end.line === start.line && end.character >= start.character))
  );
}

function plain({ file, line, column, endLine, endColumn }: Location): Location {
  return { file, line, column, endLine, endColumn };
}

function compare(a: Location, b: Location): number {
  return (
    (a.file < b.file ? -1 : a.file > b.file ? 1 : 0) ||
    a.line - b.line ||
    a.column - b.column ||
    a.endLine - b.endLine ||
    a.endColumn - b.endColumn
  );
}

/**
 * Look a bare command up on PATH. Relative entries are skipped, as are
 * directories and executables that resolve inside the project, so the
 * executable is never one the project provides.
 */
function findOnPath(name: string, root: string): string | undefined {
  const folded = root.toLowerCase();
  const inside = (path: string) =>
    path.toLowerCase() === folded ||
    path.toLowerCase().startsWith(folded.endsWith(sep) ? folded : folded + sep);
  for (const candidate of binaryCandidates(
    name,
    {
      ...process.env,
      PATH: (process.env.PATH ?? "")
        .split(delimiter)
        .filter(isAbsolute)
        .join(delimiter),
    },
    process.cwd(),
  )) {
    const entry = dirname(candidate);
    if (!isAbsolute(entry)) continue;
    try {
      const directory = realpathSync.native(entry);
      const path = realpathSync.native(candidate);
      if (inside(directory) || inside(path) || !statSync(path).isFile())
        continue;
      accessSync(path, constants.X_OK);
      const launch = agentLaunch(path, [], process.env, root);
      if (
        launch.command === process.execPath &&
        launch.args[0] &&
        inside(realpathSync.native(launch.args[0]))
      )
        continue;
      return path;
    } catch {
      // Not in this entry.
    }
  }
  return undefined;
}

/**
 * The caller's environment without relative PATH entries, which would resolve
 * inside the project: the server runs in the project root. Its temporary
 * directory is `temporary`, under the names Node, Python and Windows read.
 */
function serverEnvironment(temporary: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const path = process.env.PATH ?? "";
  const replaced = ["PATH", "TMPDIR", "TMP", "TEMP"];
  for (const key of Object.keys(env))
    if (replaced.includes(key.toUpperCase())) delete env[key];
  env.PATH = path
    .split(delimiter)
    .filter((entry) => isAbsolute(entry))
    .join(delimiter);
  env.TMPDIR = env.TMP = env.TEMP = temporary;
  return env;
}

/**
 * Bridge options from `AGENTHEAD_LSP`, the switch the CLI and the MCP server read.
 * Language servers can run code from the project, so they are off unless it is
 * `on`. Unset, empty or `off` turns both off; any other value throws, so a
 * misspelt setting is noticed rather than read either way.
 */
export function lspOptionsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): LspBridgeOptions {
  const setting = env.AGENTHEAD_LSP ?? "";
  if (setting === "on") return {};
  if (setting === "" || setting === "off")
    return { typescript: false, python: false };
  throw new Error(
    `AGENTHEAD_LSP must be on or off, got ${JSON.stringify(setting)}`,
  );
}

/**
 * Definitions and references from a language server when one is available and
 * healthy, otherwise from the graph's name matches. Every location a server
 * returns is checked against the graph's workspace boundary.
 */
export class LspBridge {
  private readonly boundary: WorkspaceBoundary;
  private readonly configs: Record<Family, LspServerConfig | false>;
  private readonly startupTimeoutMs: number;
  private readonly timeoutMs: number;
  private readonly servers = new Map<Family, Promise<Server | LspFailure>>();
  /** The servers' temporary directory: made for the first, removed by close(). */
  private temporary: string | undefined;
  private closed = false;

  constructor(
    private readonly graph: GraphStore,
    options: LspBridgeOptions = {},
  ) {
    this.boundary = graph.boundary;
    this.startupTimeoutMs = options.startupTimeoutMs ?? 30_000;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    // setTimeout fires at once for delays above 2^31 - 1.
    for (const [name, value] of Object.entries({
      startupTimeoutMs: this.startupTimeoutMs,
      timeoutMs: this.timeoutMs,
    }))
      if (!isIndex(value) || value === 0)
        throw new RangeError(`${name} must be an integer from 1 to 2^31 - 1`);
    this.configs = {
      typescript: options.typescript ?? defaults.typescript,
      python: options.python ?? defaults.python,
    };
    for (const config of Object.values(this.configs)) {
      if (
        config &&
        (!config.command ||
          (!isAbsolute(config.command) && /[\\/]/.test(config.command)) ||
          [config.command, ...(config.args ?? [])].some((part) =>
            part.includes("\0"),
          ))
      )
        throw new TypeError(
          "A language server command must be an absolute path or a bare name, without NUL",
        );
    }
  }

  /** Where the symbol at a position is declared. */
  definitions(at: LspPosition): Promise<LspResult> {
    return this.query(
      at,
      "textDocument/definition",
      "definitionProvider",
      {},
      (name) => this.graph.definitions(name),
      false,
    );
  }

  /** Uses of the symbol at a position, without its declaration. */
  references(at: LspPosition): Promise<LspResult> {
    return this.query(
      at,
      "textDocument/references",
      "referencesProvider",
      { context: { includeDeclaration: false } },
      (name) => this.graph.references(name),
      true,
    );
  }

  /**
   * Tell the running servers which files an index run added, changed or
   * removed, with `workspace/didChangeWatchedFiles`, so that they read those
   * files again. Pass it the report of every `graph.index()` while the bridge
   * is open. A server that has not started yet reads the files when it does.
   */
  filesChanged({ changes }: IndexReport): void {
    if (this.closed) return;
    // FileChangeType: 1 created, 2 changed, 3 deleted.
    const events = [
      ...changes.added.map((file) => ({ file, type: 1 })),
      ...changes.changed.map((file) => ({ file, type: 2 })),
      ...changes.removed.map((file) => ({ file, type: 3 })),
    ];
    for (const [family, pending] of this.servers) {
      const found = events.flatMap(({ file, type }) => {
        if (familyOf(file) !== family) return [];
        let path: string;
        try {
          path = this.boundary.resolveSource(file).absolutePath;
        } catch {
          // Now outside the project or excluded: nothing to tell.
          return [];
        }
        // The graph also drops a file that is still there, such as one that
        // is no longer UTF-8.
        const kind = type === 3 && existsSync(path) ? 2 : type;
        return [{ uri: pathToFileURL(path).href, type: kind }];
      });
      if (found.length)
        void pending.then((server) => {
          if (typeof server !== "string")
            server.client.notify("workspace/didChangeWatchedFiles", {
              changes: found,
            });
        });
    }
  }

  /**
   * Shut down every server this bridge started and remove their temporary
   * directory. Later queries throw.
   */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all(
      [...this.servers.values()].map(async (pending) => {
        const server = await pending;
        if (typeof server !== "string")
          await server.client.stop(this.timeoutMs);
      }),
    );
    if (this.temporary)
      rmSync(this.temporary, { recursive: true, force: true, maxRetries: 10 });
  }

  private async query(
    at: LspPosition,
    method: string,
    capability: string,
    params: Record<string, unknown>,
    fallback: (name: string) => Location[],
    seed: boolean,
  ): Promise<LspResult> {
    if (this.closed) throw new Error("The LSP bridge is closed");
    if (!isIndex(at.line) || !isIndex(at.column) || !at.line || !at.column)
      throw new RangeError("A position needs a one-based line and column");
    // Throws for paths outside the project or excluded, as graph queries do.
    const { absolutePath, relativePath } = this.boundary.resolveSource(at.file);
    const file = relativePath.split(sep).join("/");
    const family = familyOf(file);
    const name = this.graph.nameAt(file, at.line, at.column);
    let reason: LspFailure = "unavailable";
    if (family) {
      const server = await this.server(family);
      // A server searches only the files it knows: those it has listed so far
      // (pyright lists them in the background) or, without a tsconfig, the
      // open ones. So references first open every file that can refer to the
      // name.
      const files = [file];
      if (seed && name !== undefined && typeof server !== "string")
        files.push(
          ...this.seeds(name, family).filter((other) => other !== file),
        );
      if (typeof server === "string") reason = server;
      else if (server.capabilities[capability] && this.sync(server, files)) {
        try {
          const result = await server.client.request(
            method,
            {
              textDocument: { uri: pathToFileURL(absolutePath).href },
              position: { line: at.line - 1, character: at.column - 1 },
              ...params,
            },
            this.timeoutMs,
          );
          return { source: "lsp", locations: this.locations(result) };
        } catch (error) {
          reason = error instanceof LspError ? error.reason : "crashed";
          // A late request was cancelled and an error answer was an answer:
          // the server stays. The client stopped one that hung or exited, and
          // fails every later request; forget it and the files it had open.
          if (server.client.stopped)
            this.servers.set(family, Promise.resolve(reason));
        }
      }
    }
    // A Python name never refers to a TypeScript or JavaScript symbol.
    return {
      source: "graph",
      reason,
      locations:
        name === undefined
          ? []
          : fallback(name)
              .filter((entry) => familyOf(entry.file) === family)
              .map(plain),
    };
  }

  /** Files where the graph records `name`, and importers of those defining it. */
  private seeds(name: string, family: Family): string[] {
    const files = new Set(
      this.graph.references(name).map((entry) => entry.file),
    );
    for (const file of new Set(
      this.graph.definitions(name).map((entry) => entry.file),
    )) {
      files.add(file);
      for (const importer of this.graph.importers(file)) files.add(importer);
    }
    return [...files].filter((file) => familyOf(file) === family).sort();
  }

  private server(family: Family): Promise<Server | LspFailure> {
    let server = this.servers.get(family);
    if (!server) {
      server = this.start(family);
      this.servers.set(family, server);
    }
    return server;
  }

  private async start(family: Family): Promise<Server | LspFailure> {
    const config = this.configs[family];
    if (!config) return "disabled";
    const root = this.boundary.root;
    const command = isAbsolute(config.command)
      ? config.command
      : findOnPath(config.command, root);
    if (!command) return "unavailable";
    let client: LspClient | undefined;
    try {
      // Private to the user, outside the project, and gone after close(),
      // with whatever a killed server left in it.
      this.temporary ??= mkdtempSync(join(tmpdir(), "agenthead-lsp-servers-"));
      client = new LspClient(
        command,
        config.args ?? [],
        root,
        serverEnvironment(this.temporary),
      );
      const rootUri = pathToFileURL(root).href;
      const result = await client.request(
        "initialize",
        {
          processId: process.pid,
          clientInfo: { name: "agenthead" },
          rootUri,
          // pyright reads its workspace from these, not from rootUri.
          workspaceFolders: [{ uri: rootUri, name: basename(root) }],
          capabilities: {
            general: { positionEncodings: ["utf-16"] },
            // Sent by filesChanged; servers cannot register their own watchers.
            workspace: {
              didChangeWatchedFiles: { dynamicRegistration: false },
            },
            textDocument: {
              synchronization: { dynamicRegistration: false },
              definition: { dynamicRegistration: false, linkSupport: true },
              references: { dynamicRegistration: false },
            },
          },
          initializationOptions: initializationOptions[family],
        },
        this.startupTimeoutMs,
      );
      const capabilities =
        isRecord(result) && isRecord(result.capabilities)
          ? result.capabilities
          : {};
      // Columns are UTF-16 code units, the only encoding the client offers.
      if ((capabilities.positionEncoding ?? "utf-16") !== "utf-16") {
        client.kill();
        return "unavailable";
      }
      client.notify("initialized", {});
      return { client, capabilities, documents: new Map() };
    } catch (error) {
      client?.kill();
      // spawn can throw at once. That, like an error answer to initialize,
      // means the server did not start.
      if (!(error instanceof LspError) || error.reason === "error")
        return "unavailable";
      return error.reason;
    }
  }

  /**
   * Bring the server's copy of every file it was given up to date, then open
   * those of `files` it has not seen. A server reads an open file from the
   * client, never from disk, so an unsynced copy would answer from old text.
   * False if `files[0]`, the queried file, cannot be read as UTF-8; other
   * files that cannot be read are left out.
   */
  private sync(server: Server, files: readonly string[]): boolean {
    for (const [open, document] of server.documents) {
      const text = this.read(open);
      if (text === undefined) {
        server.documents.delete(open);
        server.client.notify("textDocument/didClose", {
          textDocument: { uri: document.uri },
        });
      } else if (text !== document.text) {
        document.version++;
        document.text = text;
        server.client.notify("textDocument/didChange", {
          textDocument: { uri: document.uri, version: document.version },
          contentChanges: [{ text }],
        });
      }
    }
    for (const [index, file] of files.entries()) {
      if (server.documents.has(file)) continue;
      const text = this.read(file);
      if (text === undefined) {
        if (index === 0) return false;
        continue;
      }
      const uri = pathToFileURL(
        this.boundary.resolveSource(file).absolutePath,
      ).href;
      server.documents.set(file, { uri, version: 1, text });
      server.client.notify("textDocument/didOpen", {
        textDocument: {
          uri,
          languageId: languageIds[extname(file).toLowerCase()],
          version: 1,
          text,
        },
      });
    }
    return true;
  }

  /** A file's text, read through the boundary; undefined if gone or not UTF-8. */
  private read(file: string): string | undefined {
    try {
      const bytes = this.boundary.readSource(file);
      return isUtf8(bytes) ? bytes.toString("utf8") : undefined;
    } catch {
      return undefined;
    }
  }

  /** File locations inside the boundary, canonical, deduplicated and sorted. */
  private locations(result: unknown): Location[] {
    const found = new Map<string, Location>();
    // Many locations share a file; check each URI once.
    const files = new Map<string, string | undefined>();
    const items = Array.isArray(result) ? result : result ? [result] : [];
    for (const item of items) {
      if (!isRecord(item)) continue;
      // A LocationLink's selection range is the declared name.
      const [uri, range] =
        item.targetUri === undefined
          ? [item.uri, item.range]
          : [item.targetUri, item.targetSelectionRange ?? item.targetRange];
      if (typeof uri !== "string" || !isRange(range)) continue;
      if (!files.has(uri)) {
        try {
          files.set(
            uri,
            this.boundary
              .resolveSource(fileURLToPath(uri))
              .relativePath.split(sep)
              .join("/"),
          );
        } catch {
          // Not a file URL, outside the project, excluded or unresolvable.
          files.set(uri, undefined);
        }
      }
      const file = files.get(uri);
      if (file === undefined) continue;
      const location = {
        file,
        line: range.start.line + 1,
        column: range.start.character + 1,
        endLine: range.end.line + 1,
        endColumn: range.end.character + 1,
      };
      found.set(JSON.stringify(location), location);
    }
    return [...found.values()].sort(compare);
  }
}
