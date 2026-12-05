import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  checkGrammarHashes,
  compareInventory,
  dependencyCatalog,
  noticeInventory,
  runtimeInventory,
} from "./check-notices.mjs";

const workspaceNames = new Set(["@singhharsh1708/cortex-core"]);
const dependency = (version = "1.0.0", license = "MIT") => ({
  version,
  license,
});

describe("runtime notice drift", () => {
  it("walks nested runtime closures, ignores workspace names, and deduplicates versions", () => {
    const tree = {
      dependencies: {
        "@singhharsh1708/cortex-core": {
          version: "0.0.0",
          dependencies: { alpha: dependency(), optionalPeer: {} },
        },
        beta: {
          ...dependency(),
          dependencies: { alpha: dependency("2.0.0", "Apache-2.0") },
        },
        alpha: dependency(),
      },
    };
    expect([...runtimeInventory(tree, workspaceNames)]).toEqual([
      ["alpha@1.0.0", "MIT"],
      ["beta@1.0.0", "MIT"],
      ["alpha@2.0.0", "Apache-2.0"],
    ]);
  });

  it("expands npm's shallow deduped workspace and package nodes by installed path", () => {
    const workspace = {
      version: "0.0.0",
      path: "/workspaces/core",
      dependencies: { alpha: { ...dependency(), path: "/node_modules/alpha" } },
    };
    const tree = {
      dependencies: {
        consumer: {
          ...dependency(),
          path: "/node_modules/consumer",
          dependencies: {
            "@singhharsh1708/cortex-core": {
              version: "0.0.0",
              path: "/workspaces/core",
            },
          },
        },
        "@singhharsh1708/cortex-core": workspace,
        alpha: {
          ...dependency(),
          path: "/node_modules/alpha",
          dependencies: { beta: dependency() },
        },
      },
    };
    expect([
      ...runtimeInventory(
        tree.dependencies.consumer,
        workspaceNames,
        dependencyCatalog(tree),
      ),
    ]).toEqual([
      ["alpha@1.0.0", "MIT"],
      ["beta@1.0.0", "MIT"],
    ]);
  });

  it("compares only the runtime table, including scoped packages and SPDX expressions", () => {
    const text =
      "# Notices\n\n## Runtime inventory\n\n| Locked component | Licence |\n| --- | --- |\n| `@scope/a@1.0.0` | (MIT OR Apache-2.0) |\n| `b@2.0.0` | ISC |\n\n## Fixtures\n\n| `fixture@1.0.0` | MIT |\n";
    const actual = new Map([
      ["@scope/a@1.0.0", "(MIT OR Apache-2.0)"],
      ["b@2.0.0", "ISC"],
    ]);
    expect(compareInventory(actual, noticeInventory(text))).toEqual([]);
    expect(
      noticeInventory(
        text.replace("Runtime inventory", "Runtime dependency decisions"),
      ),
    ).toEqual(actual);
    expect(() => noticeInventory("# Empty")).toThrow(
      "Missing runtime inventory",
    );
  });

  it("fails on added/removed dependencies, changed versions and changed licences", () => {
    expect(
      compareInventory(
        new Map([
          ["alpha@2.0.0", "MIT"],
          ["beta@1.0.0", "Apache-2.0"],
        ]),
        new Map([
          ["alpha@1.0.0", "MIT"],
          ["beta@1.0.0", "MIT"],
        ]),
      ),
    ).toEqual([
      "Missing runtime notice: alpha@2.0.0",
      "Licence drift: beta@1.0.0 (installed Apache-2.0; notice MIT)",
      "Obsolete runtime notice: alpha@1.0.0",
    ]);
  });

  it.each([
    { problems: ["missing required dependency"] },
    { dependencies: { missing: { missing: true } } },
    { dependencies: { unlicensed: { version: "1.0.0" } } },
    { dependencies: { invalid: { ...dependency(), invalid: true } } },
  ])("rejects incomplete or invalid npm trees", (tree) => {
    expect(() => runtimeInventory(tree, workspaceNames)).toThrow();
  });
});

describe("bundled grammar drift", () => {
  let directory;
  afterEach(() => {
    if (directory) rmSync(directory, { recursive: true, force: true });
  });
  const digest = (text) => createHash("sha256").update(text).digest("hex");
  function fixture() {
    directory = mkdtempSync(join(tmpdir(), "cortex-notice-check-"));
    writeFileSync(join(directory, "tree-sitter-typescript.wasm"), "grammar");
    writeFileSync(join(directory, "tree-sitter.js"), "binding");
    return (
      `## Tree-sitter distribution and grammar artifacts\n\nThe JavaScript binding \`wasm/tree-sitter.js\` has SHA-256 \`${digest("binding")}\`.\n\n| Artifact | SHA-256 |\n| --- | --- |\n| \`tree-sitter-typescript.wasm\` | \`${digest("grammar")}\` |\n\n### Upstream licences\n\n` +
      [
        ["typescript", "typescript", "0.23.2", 2017],
        ["tsx", "typescript", "0.23.2", 2017],
        ["javascript", "javascript", "0.25.0", 2014],
        ["python", "python", "0.25.0", 2016],
      ]
        .map(
          ([grammar, upstream, version, year]) =>
            `| \`${grammar}\` | [LICENSE](https://github.com/tree-sitter/tree-sitter-${upstream}/blob/v${version}/LICENSE) | Copyright (c) ${year} Max Brunsfeld |`,
        )
        .join("\n") +
      "\n"
    );
  }

  it("accepts matching bindings, grammars and all four upstream credits", () => {
    expect(
      checkGrammarHashes(
        (directory = mkdtempSync(join(tmpdir(), "cortex-empty-notice-"))),
        "# Empty",
      ),
    ).toEqual(["Missing Tree-sitter artifact inventory"]);
    rmSync(directory, { recursive: true });
    const notice = fixture();
    expect(checkGrammarHashes(directory, notice)).toEqual([]);
  });

  it("fails when a grammar or binding changes, is added or removed", () => {
    const notice = fixture();
    writeFileSync(join(directory, "tree-sitter-typescript.wasm"), "tampered");
    writeFileSync(join(directory, "tree-sitter-new.wasm"), "new grammar");
    rmSync(join(directory, "tree-sitter.js"));
    expect(checkGrammarHashes(directory, notice)).toEqual(
      expect.arrayContaining([
        "Grammar hash drift or missing notice: tree-sitter-typescript.wasm",
        "Grammar hash drift or missing notice: tree-sitter-new.wasm",
        "Obsolete grammar notice: tree-sitter.js",
      ]),
    );
  });

  it("fails when a hash row or upstream credit is removed", () => {
    const notice = fixture();
    expect(
      checkGrammarHashes(
        directory,
        notice
          .replace(/^\| `tree-sitter-typescript.wasm`.*\n/m, "")
          .replace(/^\| `tsx`.*\n/m, ""),
      ),
    ).toEqual([
      "Grammar hash drift or missing notice: tree-sitter-typescript.wasm",
      "Missing upstream LICENSE credit: tsx",
    ]);
  });

  it.each([2017, 2014, 2016])(
    "fails when an inline %s copyright is removed",
    (year) => {
      const notice = fixture().replaceAll(
        `Copyright (c) ${year} Max Brunsfeld`,
        "",
      );
      expect(checkGrammarHashes(directory, notice)).toEqual(
        year === 2017
          ? [
              "Missing upstream LICENSE credit: typescript",
              "Missing upstream LICENSE credit: tsx",
            ]
          : [
              `Missing upstream LICENSE credit: ${year === 2014 ? "javascript" : "python"}`,
            ],
      );
    },
  );
});
