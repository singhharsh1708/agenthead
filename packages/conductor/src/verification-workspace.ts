import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdtempSync,
  readlinkSync,
  realpathSync,
  renameSync,
  symlinkSync,
  statSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";

function contains(root: string, path: string): boolean {
  const entry = relative(root, path);
  return entry !== ".." && !entry.startsWith(`..${sep}`) && !isAbsolute(entry);
}

/** External directories cannot be assumed safe from their own mode alone. */
function safeLink(path: string, source: string, target: string): boolean {
  const destination = resolve(dirname(path), readlinkSync(path));
  if (contains(source, destination)) return false;
  try {
    const resolved = realpathSync.native(path);
    if (contains(target, resolved)) return true;
    if (contains(source, resolved)) return false;
    const stat = lstatSync(resolved);
    if (!stat.isFile() || stat.mode & 0o222) return false;
    try {
      accessSync(resolved, constants.W_OK);
      return false;
    } catch {
      return true;
    }
  } catch {
    // Dangling links and cycles are safe to preserve when their immediate
    // destination stays in the copy. Every escaping link is checked separately.
    return contains(target, destination);
  }
}

/** An independent repository, including dirty/ignored files needed by checks. */
export function verificationWorkspace(cwd: string): {
  cwd: string;
  root: string;
  sourceRoot: string;
  notes: string[];
  pythonCachePrefix: string;
  dispose(): void;
} {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const source = realpathSync.native(git("rev-parse", "--show-toplevel"));
  const directory = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-verify-")),
  );
  const target = join(directory, "project");
  const dispose = () =>
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  const notes: string[] = [];
  const clone = (from: string, to: string) => {
    git("clone", "--no-hardlinks", "--no-checkout", "--", from, to);
    for (const remote of git("-C", to, "remote").split("\n").filter(Boolean))
      git("-C", to, "remote", "remove", remote);
    // Preserve staged vs unstaged changes and locally cloned staged blobs.
    const index = git(
      "-C",
      from,
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    );
    if (existsSync(index)) copyFileSync(index, join(to, ".git/index"));
  };
  try {
    // No shared Git files, even when the source is itself a linked worktree.
    clone(source, target);
    const links: { from: string; to: string }[] = [];
    const repositories: string[] = [];
    cpSync(source, target, {
      recursive: true,
      // Preserve relative workspace links, dangling links and cycles verbatim.
      // Reflinks copy on write where the filesystem supports it.
      dereference: false,
      verbatimSymlinks: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (path, destination) => {
        // Omit every Python cache, including ignored caches in dependencies.
        if (basename(path) === "__pycache__") return false;
        if (basename(path) === ".git") {
          if (dirname(path) !== source) repositories.push(dirname(path));
          return false;
        }
        if (lstatSync(path).isSymbolicLink()) {
          links.push({ from: path, to: destination });
          return false;
        }
        return true;
      },
    });
    // Keep escaping links only to existing read-only regular files outside the
    // project. Drop writable targets, directories and unresolved external links.
    // Decide before removing any link so chain handling is order-independent.
    for (const { from, to } of links) {
      let type: "dir" | "file" = "file";
      try {
        if (statSync(from).isDirectory()) type = "dir";
      } catch {
        /* dangling */
      }
      symlinkSync(readlinkSync(from), to, type);
    }
    const unsafe = links
      .map(({ to }) => to)
      .filter((path) => !safeLink(path, source, target));
    for (const path of unsafe) rmSync(path);
    // Submodule .git files point back into the source's modules directory.
    // Replace all nested Git metadata with independent, remote-free clones too.
    for (const [index, repository] of repositories.entries()) {
      const temporary = join(directory, `repository-${index}`);
      try {
        clone(repository, temporary);
        renameSync(
          join(temporary, ".git"),
          join(target, relative(source, repository), ".git"),
        );
      } catch {
        // Stale gitfiles and otherwise unusable nested repositories must not
        // prevent checks from running on the copied files. Never share metadata.
        notes.push(
          `Could not clone nested repository ${relative(source, repository).split(sep).join("/")}; copied files without .git.`,
        );
      }
    }
    return {
      cwd: join(target, relative(source, realpathSync.native(cwd))),
      root: target,
      sourceRoot: source,
      notes,
      pythonCachePrefix: join(directory, "pycache"),
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
