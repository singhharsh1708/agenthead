import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EvidenceStore, StorageSymlinkError } from "@atelyohq/cortex-core";
import { GraphStore } from "./index.js";
import { parseFile } from "./parser.js";

const fixture = fileURLToPath(
  new URL("../test-fixtures/repo", import.meta.url),
);
const expected: unknown = JSON.parse(
  readFileSync(
    new URL("../test-fixtures/expected.json", import.meta.url),
    "utf8",
  ),
);

describe("project code graph", () => {
  let directory: string;
  let project: string;
  let stores: GraphStore[];
  const open = (options = {}) => {
    const store = new GraphStore(project, options);
    stores.push(store);
    return store;
  };
  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "cortex-graph-"));
    project = join(directory, "repo");
    cpSync(fixture, project, {
      recursive: true,
      filter: (path) => !path.includes(".cortex"),
    });
    stores = [];
  });
  afterEach(() => {
    for (const store of stores) store.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("matches the hand-checked TS, TSX, JavaScript and Python graph", async () => {
    const store = open();
    expect(await store.index()).toEqual({
      totalFiles: 7,
      parsedFiles: 7,
      reusedFiles: 0,
      removedFiles: 0,
      reusePercentage: 0,
      filesWithErrors: [],
    });
    const snapshot = store.snapshot();
    expect(
      snapshot.map((graph) => ({
        file: graph.file,
        symbols: graph.symbols.map((x) => [
          x.qualifiedName,
          x.kind,
          x.line,
          x.column,
        ]),
        imports: graph.imports.map((x) => [x.source, x.target, x.bindings]),
        calls: graph.calls.map((x) => [
          x.callee,
          x.caller,
          x.kind,
          x.line,
          x.column,
        ]),
        references: graph.references.map((x) => [x.name, x.line, x.column]),
      })),
    ).toEqual(expected);
    // End positions are exclusive and cover exactly the recorded spelling.
    for (const graph of snapshot) {
      expect(graph.hash).toMatch(/^[a-f0-9]{64}$/);
      const lines = readFileSync(join(project, graph.file), "utf8").split("\n");
      for (const item of [
        ...graph.symbols,
        ...graph.references,
        ...graph.calls,
      ]) {
        expect(item.endLine).toBe(item.line);
        expect(
          lines[item.line - 1]!.slice(item.column - 1, item.endColumn - 1),
        ).toBe("callee" in item ? item.callee : item.name);
      }
    }
  });

  it("queries definitions, references, calls and importers deterministically", async () => {
    const store = open();
    await store.index();
    expect(store.definitions("double").map((x) => x.file)).toEqual([
      "py/shop/helpers.py",
      "ts/legacy.cjs",
      "ts/math.ts",
    ]);
    expect(store.definitions("double", "ts/math.ts")).toHaveLength(1);
    expect(store.references("twice").map((x) => [x.file, x.line])).toEqual([
      ["py/shop/app.py", 6],
      ["ts/main.ts", 2],
    ]);
    expect(store.references("double")).toHaveLength(4);
    expect(store.calls("double")).toHaveLength(4);
    expect(store.importers("ts/math.ts")).toEqual([
      "ts/legacy.cjs",
      "ts/main.ts",
    ]);
    expect(store.importers(join(project, "py/shop/helpers.py"))).toEqual([
      "py/shop/__init__.py",
      "py/shop/app.py",
    ]);
    expect(store.definitions("x' OR 1=1 --")).toEqual([]);
    expect(store.references("unknown")).toEqual([]);
    expect(() => store.importers("../outside.py")).toThrow();
  });

  it("persists across reopen and reuses >=95% of unchanged files without rewriting rows", async () => {
    const store = open();
    await store.index();
    const snapshot = store.snapshot();
    const db = new Database(join(project, ".cortex/graph.db"));
    const changes = db.prepare("SELECT * FROM graph_entries ORDER BY id").all();
    store.close();
    stores.pop();
    // Content, not modification time, determines reuse.
    utimesSync(join(project, "ts/main.ts"), new Date(0), new Date(0));
    const reopened = open();
    const result = await reopened.index();
    expect(result.reusePercentage).toBeGreaterThanOrEqual(95);
    expect(result).toMatchObject({
      totalFiles: 7,
      parsedFiles: 0,
      reusedFiles: 7,
      reusePercentage: 100,
    });
    expect(reopened.snapshot()).toEqual(snapshot);
    expect(db.prepare("SELECT * FROM graph_entries ORDER BY id").all()).toEqual(
      changes,
    );
    db.close();
  });

  it("parses only changed content even if its size and mtime are unchanged", async () => {
    const store = open();
    await store.index();
    const file = join(project, "ts/math.ts");
    writeFileSync(
      file,
      readFileSync(file, "utf8").replaceAll("double", "triple"),
    );
    utimesSync(file, new Date(0), new Date(0));
    const result = await store.index();
    expect(result).toMatchObject({ parsedFiles: 1, reusedFiles: 6 });
    expect(result.reusePercentage).toBeCloseTo(600 / 7);
    expect(store.definitions("double", "ts/math.ts")).toEqual([]);
    expect(store.definitions("triple", "ts/math.ts")).toHaveLength(1);
    expect(store.calls("double", "ts/math.ts")).toEqual([]);
    expect(store.references("triple", "ts/math.ts")).toHaveLength(1);
  });

  it("removes deleted/renamed files and relinks reused importers after file inventory changes", async () => {
    const store = open();
    await store.index();
    renameSync(join(project, "ts/math.ts"), join(project, "ts/renamed.ts"));
    expect(await store.index()).toMatchObject({
      parsedFiles: 1,
      reusedFiles: 6,
      removedFiles: 1,
    });
    expect(store.imports("ts/main.ts")[0]!.target).toBeNull();
    expect(store.importers("ts/renamed.ts")).toEqual([]);
    expect(store.definitions("double", "ts/math.ts")).toEqual([]);
    writeFileSync(
      join(project, "ts/math.ts"),
      "export const replacement = 1;\n",
    );
    expect(await store.index()).toMatchObject({
      parsedFiles: 1,
      reusedFiles: 7,
    });
    expect(store.importers("ts/math.ts")).toEqual([
      "ts/legacy.cjs",
      "ts/main.ts",
    ]);
  });

  it("honours exclusions and safe file symlinks without following directory cycles", async () => {
    for (const path of [
      ".env.local",
      "node_modules/pkg",
      ".git",
      "private",
      "__pycache__",
    ]) {
      mkdirSync(join(project, path), { recursive: true });
      writeFileSync(join(project, path, "hidden.ts"), "function hidden() {}\n");
    }
    writeFileSync(join(directory, "outside.py"), "def outside(): pass\n");
    symlinkSync(join(directory, "outside.py"), join(project, "escape.py"));
    symlinkSync(".env.local/hidden.ts", join(project, "secret.ts"));
    symlinkSync("ts", join(project, "alias"));
    symlinkSync("ts/math.ts", join(project, "alias.ts"));
    symlinkSync(".", join(project, "cycle"));
    symlinkSync("gone.ts", join(project, "dangling.ts"));
    const store = open({ excludedPaths: [/^private\//g] });
    expect(await store.index()).toMatchObject({
      totalFiles: 7,
      parsedFiles: 7,
    });
    expect(store.definitions("hidden")).toEqual([]);
    expect(store.definitions("outside")).toEqual([]);
    expect(store.importers("alias.ts")).toEqual([
      "ts/legacy.cjs",
      "ts/main.ts",
    ]);
    const strict = open({ excludedPaths: [/^ts\//, /^private\//] });
    expect(strict.snapshot()).toHaveLength(3);
    expect(strict.definitions("double")).toHaveLength(1);
    expect(await strict.index()).toMatchObject({
      totalFiles: 3,
      reusedFiles: 3,
      removedFiles: 4,
    });
  });

  it("refuses storage redirects, including SQLite sidecars", () => {
    mkdirSync(join(project, ".cortex"));
    symlinkSync(
      join(directory, "target"),
      join(project, ".cortex/graph.db-wal"),
    );
    expect(() => open()).toThrow(StorageSymlinkError);
    rmSync(join(project, ".cortex"), { recursive: true });
    symlinkSync(directory, join(project, ".cortex"));
    expect(() => open()).toThrow(StorageSymlinkError);
  });

  it("rolls back a failed index and retries changed files", async () => {
    const store = open();
    await store.index();
    const snapshot = store.snapshot();
    writeFileSync(join(project, "ts/main.ts"), "const changed = 1;\n");
    writeFileSync(join(project, "z.py"), Buffer.from([0xff, 0x00]));
    await expect(store.index()).rejects.toThrow(/UTF-8/);
    expect(store.snapshot()).toEqual(snapshot);
    rmSync(join(project, "z.py"));
    expect(await store.index()).toMatchObject({
      parsedFiles: 1,
      reusedFiles: 6,
    });
  });

  it("reports recoverable syntax errors and indexes other valid files", async () => {
    writeFileSync(join(project, "broken.py"), "def broken(:\n  pass\n");
    const store = open();
    expect(await store.index()).toMatchObject({
      filesWithErrors: ["broken.py"],
    });
    expect(store.definitions("double", "ts/math.ts")).toHaveLength(1);
    expect(await store.index()).toMatchObject({
      parsedFiles: 0,
      reusedFiles: 8,
      filesWithErrors: ["broken.py"],
    });
  });

  it("invalidates cached extraction when its version changes", async () => {
    const store = open();
    await store.index();
    const db = new Database(join(project, ".cortex/graph.db"));
    db.prepare(
      "UPDATE graph_files SET parser_version = 'older-extractor'",
    ).run();
    db.close();
    expect(await store.index()).toMatchObject({
      parsedFiles: 7,
      reusedFiles: 0,
    });
  });

  it("keeps graph storage separate from evidence and handles empty projects", async () => {
    rmSync(project, { recursive: true });
    mkdirSync(project);
    const evidence = new EvidenceStore(project);
    evidence.put({
      id: "note",
      kind: "doc",
      content: "keep this",
      source: { type: "url", url: "https://example.com" },
      provenance: "observed",
      produced_by: "test",
      task_id: "t",
    });
    try {
      const graph = open();
      expect(await graph.index()).toMatchObject({
        totalFiles: 0,
        parsedFiles: 0,
        reusePercentage: 100,
      });
      expect(evidence.get("note")?.content).toBe("keep this");
    } finally {
      evidence.close();
    }
  });
});

it("extracts syntax rather than mentions in strings/comments and preserves Unicode positions", async () => {
  const graph = await parseFile(
    "sample.ts",
    '// fake()\nconst text = "fake()"; const café = () => real(text);\n',
    "typescript",
    "hash",
  );
  expect(graph.calls.map((x) => [x.name, x.caller])).toEqual([
    ["real", "café"],
  ]);
  expect(graph.references.map((x) => x.name)).toEqual(["real", "text"]);
});

it("extracts ESM aliases, re-exports, TS import-equals and literal dynamic imports", async () => {
  const graph = await parseFile(
    "imports.ts",
    [
      'import Default, { type Item, parse as read } from "./a.js";',
      'import * as tools from "./tools";',
      'import legacy = require("./legacy");',
      'export { parse as run } from "./a.js";',
      'export * from "./tools";',
      'const loaded = import("./lazy");',
      "const dynamic = import(variable);",
      "const { x: renamed, y = 1 } = value;",
      'const note = "import fake from bad"; // require("bad")',
    ].join("\n"),
    "typescript",
    "hash",
  );
  expect(graph.hasErrors).toBe(false);
  expect(
    graph.imports.map((entry) => [entry.kind, entry.source, entry.bindings]),
  ).toEqual([
    [
      "import",
      "./a.js",
      [
        { imported: "default", local: "Default" },
        { imported: "Item", local: "Item" },
        { imported: "parse", local: "read" },
      ],
    ],
    ["import", "./tools", [{ imported: "*", local: "tools" }]],
    ["require", "./legacy", [{ imported: "*", local: "legacy" }]],
    ["export", "./a.js", [{ imported: "parse", local: "run" }]],
    ["export", "./tools", []],
    ["dynamic", "./lazy", []],
  ]);
  expect(graph.symbols.map((entry) => entry.name)).toEqual([
    "loaded",
    "dynamic",
    "renamed",
    "y",
    "note",
  ]);
  expect(
    graph.references.some((entry) =>
      ["fake", "renamed", "Item", "x"].includes(entry.name),
    ),
  ).toBe(false);
});

it("handles Python decorated/async definitions, nested calls and import aliases", async () => {
  const graph = await parseFile(
    "app.py",
    [
      "import os.path as paths, sys",
      "from ..helpers import parse as read",
      "@decorate",
      "async def run(value: str):",
      "    def nested(*args, **kwargs):",
      "        return read(value)",
      "    return nested()",
    ].join("\n"),
    "python",
    "hash",
  );
  expect(graph.hasErrors).toBe(false);
  expect(graph.symbols.map((entry) => entry.qualifiedName)).toEqual([
    "run",
    "run.nested",
  ]);
  expect(graph.calls.map((entry) => [entry.name, entry.caller])).toEqual([
    ["read", "run.nested"],
    ["nested", "run"],
  ]);
  expect(graph.imports.map((entry) => [entry.source, entry.bindings])).toEqual([
    ["os.path", [{ imported: "os.path", local: "paths" }]],
    ["sys", [{ imported: "sys", local: "sys" }]],
    ["..helpers", [{ imported: "parse", local: "read" }]],
  ]);
  expect(graph.references.map((entry) => entry.name)).toEqual([
    "decorate",
    "str",
    "read",
    "value",
    "nested",
  ]);
});
