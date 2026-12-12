import { symlinkSync } from "../../../test/helpers.js";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { verificationWorkspace } from "./verification-workspace.js";

it("copies a linked worktree's staged, dirty, untracked and ignored files without sharing edits", () => {
  const directory = mkdtempSync(join(tmpdir(), "agenthead-verify-test-"));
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
    symlinkSync("file.txt", join(linked, "alias"));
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
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});

describe("verification workspace symlinks", () => {
  let directory: string;
  let source: string;
  let workspace: ReturnType<typeof verificationWorkspace> | undefined;

  beforeEach(() => {
    directory = realpathSync.native(
      mkdtempSync(join(tmpdir(), "agenthead-verify-links-")),
    );
    source = join(directory, "source");
    mkdirSync(source);
    execFileSync("git", ["init", "-q"], { cwd: source });
    writeFileSync(join(source, "file.txt"), "original\n");
  });

  afterEach(() => {
    workspace?.dispose();
    workspace = undefined;
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  });

  it("preserves dangling links and cycles without following them", () => {
    symlinkSync("missing", join(source, "dangling"));
    symlinkSync("cycle-b", join(source, "cycle-a"));
    symlinkSync("cycle-a", join(source, "cycle-b"));
    workspace = verificationWorkspace(source);
    expect(readlinkSync(join(workspace.cwd, "dangling"))).toBe("missing");
    expect(readlinkSync(join(workspace.cwd, "cycle-a"))).toBe("cycle-b");
    expect(readlinkSync(join(workspace.cwd, "cycle-b"))).toBe("cycle-a");
    expect(() => readFileSync(join(workspace!.cwd, "cycle-a"))).toThrow();
  });

  it("keeps workspace links live against the copied package", () => {
    mkdirSync(join(source, "packages/pkg"), { recursive: true });
    mkdirSync(join(source, "node_modules/@scope"), { recursive: true });
    writeFileSync(join(source, "packages/pkg/index.js"), "original\n");
    symlinkSync("../../packages/pkg", join(source, "node_modules/@scope/pkg"));
    workspace = verificationWorkspace(source);
    const link = join(workspace.cwd, "node_modules/@scope/pkg");
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(readlinkSync(link).replaceAll("\\", "/")).toBe("../../packages/pkg");
    writeFileSync(join(link, "index.js"), "verifier edit\n");
    expect(
      readFileSync(join(workspace.cwd, "packages/pkg/index.js"), "utf8"),
    ).toBe("verifier edit\n");
    expect(readFileSync(join(source, "packages/pkg/index.js"), "utf8")).toBe(
      "original\n",
    );
  });

  it("drops absolute project links and writable, directory or unresolved escaping links", () => {
    const external = join(directory, "external.txt");
    writeFileSync(external, "external\n");
    symlinkSync(join(source, "file.txt"), join(source, "absolute-project"));
    symlinkSync(external, join(source, "absolute-external"));
    symlinkSync("../external.txt", join(source, "relative-external"));
    symlinkSync(directory, join(source, "external-directory"));
    symlinkSync(join(directory, "missing"), join(source, "external-dangling"));
    symlinkSync("absolute-project", join(source, "indirect-project"));
    workspace = verificationWorkspace(source);
    for (const name of [
      "absolute-project",
      "absolute-external",
      "relative-external",
      "external-directory",
      "external-dangling",
      "indirect-project",
    ])
      expect(() => lstatSync(join(workspace!.cwd, name))).toThrow();
    expect(readFileSync(join(source, "file.txt"), "utf8")).toBe("original\n");
    expect(readFileSync(external, "utf8")).toBe("external\n");
  });

  it("retains an escaping link only to a read-only external regular file", () => {
    const external = join(directory, "readonly.txt");
    writeFileSync(external, "read-only input\n", { mode: 0o444 });
    symlinkSync(external, join(source, "readonly"));
    workspace = verificationWorkspace(source);
    expect(readlinkSync(join(workspace.cwd, "readonly"))).toBe(external);
    expect(readFileSync(join(workspace.cwd, "readonly"), "utf8")).toBe(
      "read-only input\n",
    );
  });
});

it("isolates nested submodule gitfiles and repository directories, preserving dirty indexes", () => {
  const directory = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-verify-submodules-")),
  );
  const source = join(directory, "source");
  const leaf = join(directory, "leaf");
  const module = join(directory, "module");
  const git = (cwd: string, ...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "protocol.file.allow=always",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.invalid",
        ...args,
      ],
      { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    ).trim();
  const init = (path: string) => {
    mkdirSync(path, { recursive: true });
    git(path, "init", "-qb", "main");
    writeFileSync(join(path, "file.txt"), "committed\n");
    git(path, "add", ".");
    git(path, "commit", "-qm", "base");
  };
  let workspace: ReturnType<typeof verificationWorkspace> | undefined;
  try {
    init(leaf);
    init(module);
    git(module, "submodule", "add", leaf, "leaf");
    git(module, "commit", "-qam", "nested module");
    init(source);
    git(source, "submodule", "add", module, "modules/pkg");
    git(source, "commit", "-qam", "module");
    git(source, "submodule", "update", "--init", "--recursive");
    init(join(source, "tools/local"));
    const paths = ["modules/pkg", "modules/pkg/leaf", "tools/local"];
    for (const path of paths) {
      const cwd = join(source, path);
      writeFileSync(join(cwd, "file.txt"), "staged\n");
      git(cwd, "add", "file.txt");
      writeFileSync(join(cwd, "file.txt"), "dirty\n");
      writeFileSync(join(cwd, "untracked.txt"), "untracked\n");
    }
    const originals = paths.map((path) => {
      const cwd = join(source, path);
      return {
        head: git(cwd, "rev-parse", "HEAD"),
        staged: git(cwd, "diff", "--cached"),
        dirty: git(cwd, "diff"),
        config: git(cwd, "config", "--local", "--list"),
      };
    });
    expect(lstatSync(join(source, "modules/pkg/.git")).isFile()).toBe(true);
    expect(lstatSync(join(source, "modules/pkg/leaf/.git")).isFile()).toBe(
      true,
    );
    workspace = verificationWorkspace(source);
    for (const [index, path] of paths.entries()) {
      const cwd = join(workspace.cwd, path);
      expect(lstatSync(join(cwd, ".git")).isDirectory()).toBe(true);
      expect(resolve(git(cwd, "rev-parse", "--absolute-git-dir"))).toBe(
        join(cwd, ".git"),
      );
      expect(git(cwd, "remote")).toBe("");
      expect(git(cwd, "diff", "--cached")).toBe(originals[index]!.staged);
      expect(git(cwd, "diff")).toBe(originals[index]!.dirty);
      expect(readFileSync(join(cwd, "untracked.txt"), "utf8")).toBe(
        "untracked\n",
      );
      git(cwd, "add", ".");
      git(cwd, "commit", "-qm", "verifier edit");
      const original = join(source, path);
      expect(git(original, "rev-parse", "HEAD")).toBe(originals[index]!.head);
      expect(git(original, "diff", "--cached")).toBe(originals[index]!.staged);
      expect(git(original, "diff")).toBe(originals[index]!.dirty);
      expect(git(original, "config", "--local", "--list")).toBe(
        originals[index]!.config,
      );
      expect(readFileSync(join(original, "file.txt"), "utf8")).toBe("dirty\n");
    }
  } finally {
    workspace?.dispose();
    rmSync(directory, { recursive: true, force: true, maxRetries: 10 });
  }
});

it("removes Python caches at every depth in the verification copy, preserving the source", () => {
  const source = mkdtempSync(join(tmpdir(), "agenthead-verify-caches-"));
  let workspace: ReturnType<typeof verificationWorkspace> | undefined;
  const paths = [
    "__pycache__",
    "pkg/__pycache__",
    ".venv/lib/site-packages/pkg/__pycache__",
    "build/__pycache__",
  ];
  try {
    execFileSync("git", ["init", "-q"], { cwd: source });
    for (const path of paths) {
      mkdirSync(join(source, path), { recursive: true });
      writeFileSync(join(source, path, "value.cpython-313.pyc"), "inert cache");
    }
    workspace = verificationWorkspace(source);
    for (const path of paths) {
      expect(existsSync(join(workspace.cwd, path))).toBe(false);
      expect(existsSync(join(source, path, "value.cpython-313.pyc"))).toBe(
        true,
      );
    }
  } finally {
    workspace?.dispose();
    rmSync(source, { recursive: true, force: true, maxRetries: 10 });
  }
});
