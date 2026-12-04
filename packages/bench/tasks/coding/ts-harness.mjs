// Loads the TypeScript in the current directory (the attempt's workspace) for
// a hidden check: each .ts file is transpiled into a temporary directory
// outside the workspace, so the check leaves no files behind for the agent.
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { cwd } from "node:process";
import { pathToFileURL } from "node:url";
import ts from "typescript";

async function sources(root, directory = root) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await sources(root, path)));
    else if (entry.name.endsWith(".ts") && !entry.name.endsWith(".d.ts"))
      files.push(relative(root, path));
  }
  return files;
}

// A relative import may name the .ts file, the emitted .js file, or neither.
function fixSpecifiers(code, exists) {
  return code.replace(
    /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(["'])(\.{1,2}\/[^"']*)\2/g,
    (match, prefix, quote, specifier) => {
      const base = specifier.replace(/\.(ts|js)$/, "");
      const target = exists(base)
        ? `${base}.js`
        : exists(`${base}/index`)
          ? `${base}/index.js`
          : specifier;
      return `${prefix}${quote}${target}${quote}`;
    },
  );
}

/** Import modules of the workspace, such as "src/index.ts", then clean up. */
export async function withWorkspace(entries, test) {
  const root = cwd();
  const out = await mkdtemp(join(tmpdir(), "bench-ts-check-"));
  try {
    const files = await sources(root);
    for (const file of files) {
      const exists = (base) =>
        files.includes(join(dirname(file), `${base}.ts`));
      const { outputText } = ts.transpileModule(
        await readFile(join(root, file), "utf8"),
        {
          fileName: file,
          compilerOptions: {
            module: ts.ModuleKind.ESNext,
            target: ts.ScriptTarget.ES2022,
          },
        },
      );
      const target = join(out, file.replace(/\.ts$/, ".js"));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, fixSpecifiers(outputText, exists));
    }
    await writeFile(join(out, "package.json"), '{ "type": "module" }\n');
    const modules = [];
    for (const entry of entries) {
      const path = join(out, entry.replace(/\.ts$/, ".js"));
      modules.push(await import(pathToFileURL(path).href));
    }
    await test(...modules);
  } finally {
    await rm(out, { recursive: true, force: true });
  }
}
