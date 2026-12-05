import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { verificationWorkspace } from "./verification-workspace.js";

it("copies a linked worktree's staged, dirty, untracked and ignored files without sharing edits", () => {
  const directory = mkdtempSync(join(tmpdir(), "cortex-verify-test-"));
  const source = join(directory, "source");
  const linked = join(directory, "linked");
  mkdirSync(source);
  const git = (cwd: string, ...args: string[]) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  let workspace: ReturnType<typeof verificationWorkspace> | undefined;
  try {
    git(source, "init", "-q");
    writeFileSync(join(source, "file.txt"), "committed\n");
    writeFileSync(join(source, ".gitignore"), "ignored/\n");
    git(source, "add", ".");
    git(
      source,
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "commit",
      "-qm",
      "base",
    );
    git(source, "worktree", "add", "-qb", "review", linked);
    writeFileSync(join(linked, "file.txt"), "staged\n");
    writeFileSync(join(linked, "new.txt"), "new staged file\n");
    git(linked, "add", ".");
    writeFileSync(join(linked, "file.txt"), "dirty\n");
    mkdirSync(join(linked, "ignored"));
    writeFileSync(join(linked, "ignored/check-input"), "needed for checks");
    symlinkSync(join(linked, "file.txt"), join(linked, "alias"));
    const staged = git(linked, "diff", "--cached");
    const unstaged = git(linked, "diff");
    workspace = verificationWorkspace(linked);
    expect(git(workspace.cwd, "diff", "--cached")).toBe(staged);
    expect(git(workspace.cwd, "diff")).toBe(unstaged);
    expect(readFileSync(join(workspace.cwd, "new.txt"), "utf8")).toBe(
      "new staged file\n",
    );
    expect(
      readFileSync(join(workspace.cwd, "ignored/check-input"), "utf8"),
    ).toBe("needed for checks");
    writeFileSync(join(workspace.cwd, "file.txt"), "verifier edit\n");
    writeFileSync(join(workspace.cwd, "alias"), "verifier symlink edit\n");
    git(workspace.cwd, "add", ".");
    expect(readFileSync(join(linked, "file.txt"), "utf8")).toBe("dirty\n");
    expect(git(linked, "diff", "--cached")).toBe(staged);
    workspace.dispose();
    expect(existsSync(workspace.cwd)).toBe(false);
  } finally {
    workspace?.dispose();
    rmSync(directory, { recursive: true, force: true });
  }
});
