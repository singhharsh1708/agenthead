import { execFileSync } from "node:child_process";
import {
  constants,
  copyFileSync,
  cpSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

/** An independent repository, including dirty/ignored files needed by checks. */
export function verificationWorkspace(cwd: string): {
  cwd: string;
  dispose(): void;
} {
  const git = (...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const source = realpathSync(git("rev-parse", "--show-toplevel"));
  const directory = mkdtempSync(join(tmpdir(), "cortex-verify-"));
  const target = join(directory, "project");
  const dispose = () => rmSync(directory, { recursive: true, force: true });
  try {
    // No shared Git files, even when the source is itself a linked worktree.
    git("clone", "--no-hardlinks", "--no-checkout", "--", source, target);
    cpSync(source, target, {
      recursive: true,
      // Materialize symlinks too: verifier writes must never follow a link back
      // into the project. Reflinks copy on write where the filesystem supports it.
      dereference: true,
      mode: constants.COPYFILE_FICLONE,
      filter: (path) => path !== join(source, ".git"),
    });
    // Preserve staged vs unstaged changes, including new staged blobs copied by
    // the local clone. No checkout or reset may overwrite the dirty worktree.
    const index = git(
      "rev-parse",
      "--path-format=absolute",
      "--git-path",
      "index",
    );
    if (existsSync(index)) copyFileSync(index, join(target, ".git/index"));
    return {
      cwd: join(target, relative(source, realpathSync(cwd))),
      dispose,
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
