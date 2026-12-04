import { posix } from "node:path";
import type { Import, Language } from "./types.js";

const extensions = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
];

/** Resolve only against the permitted file inventory; never read outside it. */
export function resolveImport(
  file: string,
  language: Language,
  entry: Import,
  files: ReadonlySet<string>,
): string | null {
  const source = entry.source;
  if (language === "python") {
    const dots = /^\.+/.exec(source)?.[0].length ?? 0;
    let base = dots ? posix.dirname(file) : ".";
    for (let i = 1; i < dots; i++) base = posix.join(base, "..");
    const roots = new Set<string>();
    if (!dots) {
      // The file's own import root is the parent of its outermost package,
      // as on sys.path. Try it before the project root so a same-named
      // top-level module cannot shadow the file's sibling.
      let directory = posix.dirname(file);
      while (
        directory !== "." &&
        files.has(posix.join(directory, "__init__.py"))
      ) {
        directory = posix.dirname(directory);
      }
      roots.add(directory);
    }
    roots.add(base);
    if (!dots) roots.add("src");
    for (const root of roots) {
      const module = posix.join(root, source.slice(dots).replaceAll(".", "/"));
      const candidates = [module + ".py", posix.join(module, "__init__.py")];
      // `from . import helpers` can name a module rather than a package symbol.
      if (
        entry.bindings.length === 1 &&
        entry.bindings[0]!.imported !== source
      ) {
        const child = posix.join(
          module,
          entry.bindings[0]!.imported.replaceAll(".", "/"),
        );
        candidates.unshift(child + ".py", posix.join(child, "__init__.py"));
      }
      const target = candidates.find((path) => files.has(path));
      if (target) return target;
    }
    return null;
  }
  if (!source.startsWith("./") && !source.startsWith("../")) return null;
  const base = posix.normalize(posix.join(posix.dirname(file), source));
  const candidates = [base];
  // NodeNext source imports commonly use the emitted JS extension.
  const replacement = /\.(?:js|jsx|mjs|cjs)$/.exec(base);
  if (replacement) {
    const mapped: Record<string, string[]> = {
      ".js": [".ts", ".tsx"],
      ".jsx": [".tsx"],
      ".mjs": [".mts"],
      ".cjs": [".cts"],
    };
    candidates.unshift(
      ...mapped[replacement[0]]!.map(
        (ext) => base.slice(0, -replacement[0].length) + ext,
      ),
    );
  }
  for (const extension of extensions) candidates.push(base + extension);
  for (const extension of extensions)
    candidates.push(posix.join(base, "index" + extension));
  return candidates.find((path) => files.has(path)) ?? null;
}
