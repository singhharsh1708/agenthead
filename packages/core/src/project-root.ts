import { lstatSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";

/**
 * Explicit roots, including absolute paths, stay pinned. For an omitted root,
 * `.` or `./`, find the nearest store at or below the first Git boundary,
 * including worktrees' .git files.
 */
export function resolveProjectRoot(
  given?: string,
  cwd = process.cwd(),
): string {
  const start = realpathSync.native(resolve(cwd, given ?? "."));
  if (given !== undefined && given !== "." && given !== "./") return start;
  for (let root = start; ; root = dirname(root)) {
    // Include malformed entries and broken links: the store must reject them
    // rather than silently falling through to a different project's store.
    if (lstatSync(join(root, ".agenthead"), { throwIfNoEntry: false }))
      return root;
    if (
      lstatSync(join(root, ".git"), { throwIfNoEntry: false }) ||
      dirname(root) === root
    )
      return start;
  }
}
