import { lstatSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import process from "node:process";

/**
 * Explicit roots stay pinned. For an omitted root, `.`, `./`, or an absolute
 * path resolving to cwd, find the nearest store at or below the first Git
 * boundary, including worktrees' .git files.
 */
export function resolveProjectRoot(
  given?: string,
  cwd = process.cwd(),
): string {
  const start = realpathSync(resolve(cwd, given ?? "."));
  if (
    given !== undefined &&
    given !== "." &&
    given !== "./" &&
    !(isAbsolute(given) && start === realpathSync(cwd))
  )
    return start;
  for (let root = start; ; root = dirname(root)) {
    // Include malformed entries and broken links: the store must reject them
    // rather than silently falling through to a different project's store.
    if (lstatSync(join(root, ".cortex"), { throwIfNoEntry: false }))
      return root;
    if (
      lstatSync(join(root, ".git"), { throwIfNoEntry: false }) ||
      dirname(root) === root
    )
      return start;
  }
}
