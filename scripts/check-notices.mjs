import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

/** npm prints a dependency's children once globally, then emits shallow deduped nodes. */
export function dependencyCatalog(tree) {
  const catalog = new Map();
  function visit(node) {
    if (node.path) {
      const previous = catalog.get(node.path);
      catalog.set(node.path, {
        ...previous,
        ...node,
        dependencies: { ...previous?.dependencies, ...node.dependencies },
      });
    }
    for (const dependency of Object.values(node.dependencies ?? {}))
      visit(dependency);
  }
  visit(tree);
  return catalog;
}

/** npm omits uninstalled optional peers as empty objects; npm itself validates required deps. */
export function runtimeInventory(
  tree,
  workspaces,
  catalog = dependencyCatalog(tree),
) {
  const inventory = new Map();
  const visited = new Set();
  function walk(node) {
    if (
      node.problems?.length ||
      node.missing ||
      node.invalid ||
      node.extraneous
    )
      throw new Error("npm reports an invalid runtime dependency tree");
    for (const [alias, dependency] of Object.entries(node.dependencies ?? {})) {
      if (!dependency.version && Object.keys(dependency).length === 0) continue;
      if (!dependency.version)
        throw new Error(`No installed version for ${alias}`);
      const expanded = catalog.get(dependency.path) ?? dependency;
      const name = expanded.name ?? alias;
      if (!workspaces.has(name)) {
        if (typeof expanded.license !== "string")
          throw new Error(
            `Missing installed licence for ${name}@${dependency.version}`,
          );
        const component = `${name}@${dependency.version}`;
        if (
          inventory.has(component) &&
          inventory.get(component) !== expanded.license
        )
          throw new Error(`Conflicting installed licences for ${component}`);
        inventory.set(component, expanded.license);
      }
      const identity = dependency.path ?? dependency;
      if (!visited.has(identity)) {
        visited.add(identity);
        walk(expanded);
      }
    }
  }
  walk(tree);
  return inventory;
}

/** Read the human-maintained runtime table, excluding fixture and build-tool tables. */
export function noticeInventory(notice) {
  const section = notice.match(
    /^## Runtime (?:inventory|dependency decisions)\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m,
  )?.[1];
  if (section === undefined)
    throw new Error("Missing runtime inventory in THIRD_PARTY_NOTICES");
  const inventory = new Map();
  for (const match of section.matchAll(/^\|\s*`([^`]+)`\s*\|\s*([^|]+)\|/gm)) {
    if (inventory.has(match[1]))
      throw new Error(`Duplicate notice for ${match[1]}`);
    inventory.set(match[1], match[2].trim());
  }
  return inventory;
}

export function compareInventory(actual, recorded) {
  const errors = [];
  for (const [component, license] of actual) {
    if (!recorded.has(component))
      errors.push(`Missing runtime notice: ${component}`);
    else if (recorded.get(component) !== license)
      errors.push(
        `Licence drift: ${component} (installed ${license}; notice ${recorded.get(component)})`,
      );
  }
  for (const component of recorded.keys())
    if (!actual.has(component))
      errors.push(`Obsolete runtime notice: ${component}`);
  return errors;
}

export function checkGrammarHashes(directory, notice) {
  const section = notice.match(
    /^## Tree-sitter distribution and grammar artifacts\s*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m,
  )?.[1];
  if (section === undefined) return ["Missing Tree-sitter artifact inventory"];
  const recorded = new Map();
  for (const row of section.matchAll(
    /^\|\s*`([^`]+\.wasm)`\s*\|.*?`([a-f0-9]{64})`/gm,
  )) {
    if (recorded.has(row[1]))
      throw new Error(`Duplicate grammar hash: ${row[1]}`);
    recorded.set(row[1], row[2]);
  }
  const binding = section.match(
    /JavaScript binding `wasm\/([^`]+)` has SHA-256 `([a-f0-9]{64})`/,
  );
  if (binding) recorded.set(binding[1], binding[2]);
  const actual = new Map(
    readdirSync(directory)
      .filter((name) => name.endsWith(".wasm") || name === "tree-sitter.js")
      .map((name) => [
        name,
        createHash("sha256")
          .update(readFileSync(join(directory, name)))
          .digest("hex"),
      ]),
  );
  const errors = [];
  for (const [name, hash] of actual)
    if (recorded.get(name) !== hash)
      errors.push(`Grammar hash drift or missing notice: ${name}`);
  for (const name of recorded.keys())
    if (!actual.has(name)) errors.push(`Obsolete grammar notice: ${name}`);
  // These four grammars are the ones loaded by parser.ts. Links are checked locally, never fetched.
  for (const [grammar, upstream, tag, year] of [
    ["typescript", "typescript", "0.23.2", 2017],
    ["tsx", "typescript", "0.23.2", 2017],
    ["javascript", "javascript", "0.25.0", 2014],
    ["python", "python", "0.25.0", 2016],
  ]) {
    const row = section
      .split("\n")
      .find((line) => line.startsWith(`| \`${grammar}\``));
    if (
      !row?.includes(
        `https://github.com/tree-sitter/tree-sitter-${upstream}/blob/v${tag}/LICENSE`,
      ) ||
      !row.includes(`Copyright (c) ${year} Max Brunsfeld`)
    )
      errors.push(`Missing upstream LICENSE credit: ${grammar}`);
  }
  return errors;
}

export function checkNotices(root) {
  const directories = readdirSync(join(root, "packages"), {
    withFileTypes: true,
  })
    .filter((entry) => entry.isDirectory())
    .map((entry) => join(root, "packages", entry.name));
  const manifests = directories.map((directory) =>
    JSON.parse(readFileSync(join(directory, "package.json"), "utf8")),
  );
  const workspaces = new Set(manifests.map((manifest) => manifest.name));
  const tree = JSON.parse(
    execFileSync("npm", ["ls", "--omit=dev", "--all", "--json", "--long"], {
      cwd: root,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 10 * 1024 * 1024,
    }),
  );
  const require = createRequire(join(root, "packages/graph/package.json"));
  const wasm = join(
    dirname(require.resolve("@vscode/tree-sitter-wasm/package.json")),
    "wasm",
  );
  const targets = [
    { directory: root, tree },
    ...directories.map((directory, index) => {
      const name = manifests[index].name;
      const workspace = tree.dependencies?.[name];
      if (!workspace) throw new Error(`npm omitted workspace ${name}`);
      return { directory, tree: workspace };
    }),
  ];
  const errors = [];
  const catalog = dependencyCatalog(tree);
  for (const target of targets) {
    const file = join(target.directory, "THIRD_PARTY_NOTICES.md");
    const notice = readFileSync(file, "utf8");
    const actual = runtimeInventory(target.tree, workspaces, catalog);
    const drift = compareInventory(actual, noticeInventory(notice));
    if (
      [...actual.keys()].some((name) =>
        name.startsWith("@vscode/tree-sitter-wasm@"),
      )
    )
      drift.push(...checkGrammarHashes(wasm, notice));
    errors.push(...drift.map((error) => `${file}: ${error}`));
  }
  return { errors, components: runtimeInventory(tree, workspaces).size };
}

if (
  process.argv[1] &&
  resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  try {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
    const { errors, components } = checkNotices(root);
    if (errors.length) throw new Error(errors.join("\n"));
    process.stdout.write(
      `Notices match ${components} runtime components and bundled grammar hashes.\n`,
    );
  } catch (error) {
    process.stderr.write(
      `${error.message}\nUpdate THIRD_PARTY_NOTICES after reviewing dependency/grammar changes.\n`,
    );
    process.exitCode = 1;
  }
}
