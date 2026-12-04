import { describe, expect, it } from "vitest";
import { resolveImport } from "./resolve-import.js";
import { parseFile } from "./parser.js";
import type { Import, Language } from "./types.js";

const entry = (source: string, imported = ""): Import => ({
  file: "a.ts",
  line: 1,
  column: 1,
  endLine: 1,
  endColumn: 1,
  source,
  target: null,
  bindings: imported ? [{ imported, local: imported }] : [],
  kind: "import",
});

describe("source import resolution", () => {
  it.each([
    [
      "src/main.ts",
      "typescript",
      "./lib",
      ["src/lib/index.ts"],
      "src/lib/index.ts",
    ],
    ["src/main.mts", "typescript", "./lib.mjs", ["src/lib.mts"], "src/lib.mts"],
    ["src/main.cts", "typescript", "./lib.cjs", ["src/lib.cts"], "src/lib.cts"],
    [
      "src/main.jsx",
      "javascript",
      "./view.jsx",
      ["src/view.tsx"],
      "src/view.tsx",
    ],
    [
      "src/main.ts",
      "typescript",
      "external",
      ["node_modules/external/index.js"],
      null,
    ],
    ["src/main.ts", "typescript", "../../outside", [], null],
    [
      "shop/main.py",
      "python",
      ".helpers",
      ["shop/helpers.py"],
      "shop/helpers.py",
    ],
    [
      "shop/__init__.py",
      "python",
      ".helpers",
      ["shop/helpers.py"],
      "shop/helpers.py",
    ],
    [
      "shop/sub/main.py",
      "python",
      "..helpers",
      ["shop/helpers.py"],
      "shop/helpers.py",
    ],
    ["shop/main.py", "python", "pkg", ["pkg/__init__.py"], "pkg/__init__.py"],
    ["shop/main.py", "python", "external", [], null],
  ] as [string, Language, string, string[], string | null][])(
    "resolves %s importing %s %s",
    (file, language, source, files, target) => {
      expect(resolveImport(file, language, entry(source), new Set(files))).toBe(
        target,
      );
    },
  );

  it("links each from-import binding to its module without reparsing source", async () => {
    const graph = await parseFile(
      "pkg/main.py",
      "from . import first, second\nimport pkg\n",
      "python",
      "hash",
    );
    const files = new Set([
      "pkg/first.py",
      "pkg/second/__init__.py",
      "pkg/__init__.py",
    ]);
    expect(
      graph.imports.map((item) =>
        resolveImport(graph.file, graph.language, item, files),
      ),
    ).toEqual(["pkg/first.py", "pkg/second/__init__.py", "pkg/__init__.py"]);
  });
});
