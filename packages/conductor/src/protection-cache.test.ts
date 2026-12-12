import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative, resolve } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { protectionSnapshot } from "./protection.js";

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  return { ...original, spawnSync: vi.fn(original.spawnSync) };
});

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "protection-cache-")));
  vi.mocked(spawnSync).mockClear();
});
afterEach(() => rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

it.each(["absolute", "relative"])(
  "caches a worktree's tracked files through a %s gitdir pointer and invalidates on staging",
  (pointer) => {
    const repo = join(root, "repo");
    const worktree = join(root, "worktree");
    mkdirSync(repo);
    const git = (...args: string[]) => execFileSync("git", args, { cwd: repo });
    git("init", "--quiet");
    mkdirSync(join(repo, "tests", "build"), { recursive: true });
    writeFileSync(join(repo, "tests", "build", "test_a.py"), "original");
    git("add", ".");
    git(
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--quiet",
      "-m",
      "fixture",
    );
    git("worktree", "add", "--detach", worktree);
    mkdirSync(join(worktree, "node_modules"));
    if (pointer === "relative") {
      const path = join(worktree, ".git");
      const gitdir = readFileSync(path, "utf8").slice("gitdir: ".length).trim();
      // Git marks this file hidden on Windows, where overwriting a hidden
      // file in place fails with EPERM; replace it instead.
      rmSync(path, { force: true });
      writeFileSync(
        path,
        `gitdir: ${relative(worktree, resolve(worktree, gitdir))}\r\n`,
      );
    }
    for (let i = 0; i < 2; i++)
      expect(protectionSnapshot(worktree).has("tests/build/test_a.py")).toBe(
        true,
      );
    expect(spawnSync).toHaveBeenCalledTimes(1);
    expect(spawnSync).toHaveBeenCalledWith(
      "git",
      ["ls-files", "-z"],
      expect.any(Object),
    );

    writeFileSync(join(worktree, "tests", "build", "test_b.py"), "new");
    execFileSync("git", ["add", "."], { cwd: worktree });
    expect(protectionSnapshot(worktree).has("tests/build/test_b.py")).toBe(
      true,
    );
    expect(spawnSync).toHaveBeenCalledTimes(2);

    // A subdirectory finds the same index but needs its own relative file list.
    const tests = join(worktree, "tests");
    for (let i = 0; i < 2; i++)
      expect(protectionSnapshot(tests).has("build/test_b.py")).toBe(true);
    expect(spawnSync).toHaveBeenCalledTimes(3);
  },
);

it.each(["not a gitdir pointer\n", "gitdir: missing\n"])(
  "leaves an invalid gitdir uncached (%s)",
  (pointer) => {
    writeFileSync(join(root, ".git"), pointer);
    mkdirSync(join(root, "node_modules"));
    expect(protectionSnapshot(root).size).toBe(0);
    expect(protectionSnapshot(root).size).toBe(0);
    expect(spawnSync).toHaveBeenCalledTimes(2);
  },
);
