import { symlinkSync } from "../../../test/helpers.js";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EvidenceStore,
  StorageSymlinkError,
  WorkspaceBoundary,
} from "@agenthead/core";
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
    directory = mkdtempSync(join(tmpdir(), "agenthead-graph-"));
    project = join(directory, "repo");
    cpSync(fixture, project, {
      recursive: true,
      filter: (path) => !path.includes(".agenthead"),
    });
    stores = [];
  });
  afterEach(() => {
    for (const store of stores) store.close();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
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
      changes: {
        added: [
          "py/shop/__init__.py",
          "py/shop/app.py",
          "py/shop/helpers.py",
          "ts/legacy.cjs",
          "ts/main.ts",
          "ts/math.ts",
          "ts/view.tsx",
        ],
        changed: [],
        removed: [],
      },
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

  it("finds the definition or reference name at a position", async () => {
    const store = open();
    await store.index();
    // ts/main.ts line 2: `const result = twice(3);`
    expect(store.nameAt("ts/main.ts", 2, 7)).toBe("result");
    expect(store.nameAt("ts/main.ts", 2, 16)).toBe("twice");
    expect(store.nameAt(join(project, "ts/main.ts"), 2, 21)).toBe("twice");
    expect(store.nameAt("ts/main.ts", 2, 22)).toBeUndefined();
    expect(store.nameAt("ts/main.ts", 1, 1)).toBeUndefined();
    expect(store.nameAt("missing.ts", 1, 1)).toBeUndefined();
    expect(() => store.nameAt("../outside.ts", 1, 1)).toThrow();
  });

  it("persists across reopen and reuses >=95% of unchanged files without rewriting rows", async () => {
    const store = open();
    await store.index();
    const snapshot = store.snapshot();
    const db = new Database(join(project, ".agenthead/graph.db"));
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
      changes: { added: [], changed: [], removed: [] },
    });
    expect(reopened.snapshot()).toEqual(snapshot);
    expect(db.prepare("SELECT * FROM graph_entries ORDER BY id").all()).toEqual(
      changes,
    );
    db.close();
  });

  it("reads later commits through an existing read-only connection and rejects writes", async () => {
    const writer = open();
    await writer.index();
    const reader = open({ readonly: true });
    expect(reader.definitions("added")).toEqual([]);
    writeFileSync(join(project, "added.ts"), "export const added = 1;\n");
    await writer.index();
    expect(reader.definitions("added")).toHaveLength(1);
    writeFileSync(join(project, "added.ts"), "export const added = 2;\n");
    await expect(reader.index()).rejects.toThrow(/readonly/);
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
    expect(result).toMatchObject({
      parsedFiles: 1,
      reusedFiles: 6,
      changes: { added: [], changed: ["ts/math.ts"], removed: [] },
    });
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
      changes: {
        added: ["ts/renamed.ts"],
        changed: [],
        removed: ["ts/math.ts"],
      },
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
      changes: { added: ["ts/math.ts"], changed: [], removed: [] },
    });
    expect(store.importers("ts/math.ts")).toEqual([
      "ts/legacy.cjs",
      "ts/main.ts",
    ]);
  });

  it("relinks absolute Python imports when the package chain changes", async () => {
    mkdirSync(join(project, "python/pkg/sub"), { recursive: true });
    writeFileSync(join(project, "python/pkg/__init__.py"), "");
    writeFileSync(join(project, "python/pkg/sub/__init__.py"), "");
    writeFileSync(
      join(project, "python/pkg/helpers.py"),
      "def helper(): pass\n",
    );
    writeFileSync(
      join(project, "python/pkg/sub/app.py"),
      "import pkg.helpers\n",
    );
    const store = open();
    await store.index();
    expect(store.importers("python/pkg/helpers.py")).toEqual([
      "python/pkg/sub/app.py",
    ]);
    rmSync(join(project, "python/pkg/sub/__init__.py"));
    expect(await store.index()).toMatchObject({
      parsedFiles: 0,
      reusedFiles: 10,
      removedFiles: 1,
    });
    expect(store.imports("python/pkg/sub/app.py")[0]!.target).toBeNull();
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
    mkdirSync(join(project, ".agenthead"));
    symlinkSync(
      join(directory, "target"),
      join(project, ".agenthead/graph.db-wal"),
    );
    expect(() => open()).toThrow(StorageSymlinkError);
    rmSync(join(project, ".agenthead"), { recursive: true });
    symlinkSync(directory, join(project, ".agenthead"));
    expect(() => open()).toThrow(StorageSymlinkError);
  });

  it("skips generated directories and minified JavaScript at any depth", async () => {
    for (const parent of ["", "nested"]) {
      for (const name of ["build", ".next", "out", "coverage"]) {
        const path = join(project, parent, name);
        mkdirSync(path, { recursive: true });
        writeFileSync(join(path, "hidden.ts"), "const hidden = 1;\n");
      }
      writeFileSync(
        join(project, parent, "bundle.min.js"),
        "const minified = 1;\n",
      );
    }
    mkdirSync(join(project, "src"));
    writeFileSync(
      join(project, "src/building.ts"),
      "export const building = 1;\n",
    );
    writeFileSync(join(project, "bundle.js"), "const bundled = 1;\n");
    const store = open();
    expect(await store.index()).toMatchObject({ totalFiles: 9 });
    expect(store.definitions("hidden")).toEqual([]);
    expect(store.definitions("minified")).toEqual([]);
    expect(store.definitions("building")).toHaveLength(1);
    expect(store.definitions("bundled")).toHaveLength(1);
  });

  it("rolls back a failed index and retries changed files", async () => {
    const store = open();
    await store.index();
    const snapshot = store.snapshot();
    writeFileSync(join(project, "ts/main.ts"), "const changed = 1;\n");
    writeFileSync(join(project, "z.py"), "# unreadable source\n");
    const read = vi
      .spyOn(WorkspaceBoundary.prototype, "readSource")
      .mockImplementation((file) => {
        if (file === "z.py") throw new Error("Read failed");
        return readFileSync(join(project, file));
      });
    try {
      await expect(store.index()).rejects.toThrow("Read failed");
      expect(store.snapshot()).toEqual(snapshot);
    } finally {
      read.mockRestore();
    }
    rmSync(join(project, "z.py"));
    expect(await store.index()).toMatchObject({
      parsedFiles: 1,
      reusedFiles: 6,
    });
  });

  it("reports Latin-1 and NUL-containing files while indexing valid sources", async () => {
    writeFileSync(
      join(project, "latin1.py"),
      Buffer.from("# café\n", "latin1"),
    );
    writeFileSync(join(project, "nul.py"), "def hidden(): pass\n\0");
    const store = open();
    expect(await store.index()).toMatchObject({
      totalFiles: 9,
      parsedFiles: 7,
      filesWithErrors: ["latin1.py", "nul.py"],
    });
    expect(store.snapshot()).toHaveLength(7);
    expect(store.definitions("hidden")).toEqual([]);
    expect(store.definitions("double", "ts/math.ts")).toHaveLength(1);
    expect(await store.index()).toMatchObject({
      parsedFiles: 0,
      reusedFiles: 7,
      filesWithErrors: ["latin1.py", "nul.py"],
    });
  });

  it.each([
    Buffer.from("# café\n", "latin1"),
    Buffer.from("def double(): pass\n\0"),
  ])(
    "removes stale entries for invalid source bytes and relinks after repair (%j)",
    async (bytes) => {
      const store = open();
      await store.index();
      const file = "py/shop/helpers.py";
      const path = join(project, file);
      const original = readFileSync(path);
      writeFileSync(path, bytes);
      expect(await store.index()).toMatchObject({
        parsedFiles: 0,
        reusedFiles: 6,
        removedFiles: 1,
        filesWithErrors: [file],
        changes: { added: [], changed: [], removed: [file] },
      });
      expect(store.definitions("double", file)).toEqual([]);
      expect(store.importers(file)).toEqual([]);
      expect(
        store.imports("py/shop/app.py").every((item) => item.target === null),
      ).toBe(true);
      writeFileSync(path, original);
      expect(await store.index()).toMatchObject({
        parsedFiles: 1,
        reusedFiles: 6,
        filesWithErrors: [],
      });
      expect(store.importers(file)).toEqual([
        "py/shop/__init__.py",
        "py/shop/app.py",
      ]);
    },
  );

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
    const db = new Database(join(project, ".agenthead/graph.db"));
    db.prepare(
      "UPDATE graph_files SET parser_version = 'older-extractor'",
    ).run();
    db.close();
    const result = await store.index();
    expect(result).toMatchObject({
      parsedFiles: 7,
      reusedFiles: 0,
      changes: { added: [], removed: [] },
    });
    // Same bytes, but their entries were replaced.
    expect(result.changes.changed).toHaveLength(7);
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

it.each(["javascript", "typescript"] as const)(
  "records CJS bindings in %s",
  async (language) => {
    const graph = await parseFile(
      "legacy.cjs",
      [
        'const { double, add: sum, base = 1, scale: factor = 2 } = require("./math");',
        'const math = require("./math");',
        'require("./side-effect");',
        'consume(require("./math"));',
        'const lazy = import("./math");',
      ].join("\n"),
      language,
      "hash",
    );
    expect(graph.hasErrors).toBe(false);
    expect(graph.imports.map((item) => item.bindings)).toEqual([
      [
        { imported: "double", local: "double" },
        { imported: "add", local: "sum" },
        { imported: "base", local: "base" },
        { imported: "scale", local: "factor" },
      ],
      [{ imported: "*", local: "math" }],
      [],
      [],
      [],
    ]);
  },
);
