import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdtempSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { changes, snapshot } from "./changes.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "cortex-changes-"));
  execFileSync("git", ["init", "--quiet"], { cwd });
});
afterEach(() => rmSync(cwd, { recursive: true, force: true }));

describe("worktree evidence", () => {
  it("captures staged, deleted, new and binary files while excluding pre-existing dirt", () => {
    writeFileSync(join(cwd, "dirty.txt"), "unrelated");
    writeFileSync(join(cwd, "staged.txt"), "old\n");
    writeFileSync(join(cwd, "deleted.txt"), "remove me\n");
    execFileSync("git", ["add", "staged.txt", "deleted.txt"], { cwd });
    const before = snapshot(cwd);
    writeFileSync(join(cwd, "staged.txt"), "new\n");
    execFileSync("git", ["add", "staged.txt"], { cwd });
    rmSync(join(cwd, "deleted.txt"));
    writeFileSync(join(cwd, "new.txt"), "created");
    writeFileSync(join(cwd, "empty.txt"), "");
    writeFileSync(join(cwd, "binary.bin"), Buffer.from([0, 255, 1]));
    const delta = changes(before, snapshot(cwd));
    expect(delta.files.sort()).toEqual([
      "binary.bin",
      "deleted.txt",
      "empty.txt",
      "new.txt",
      "staged.txt",
    ]);
    expect(delta.diff).toContain("-old\n+new");
    expect(delta.diff).toContain("-remove me");
    expect(delta.diff).toContain("+created\n\\ No newline at end of file");
    expect(delta.diff).toContain("Binary content: absent ->");
    expect(delta.diff).not.toContain("dirty.txt");
  });

  it("uses source exclusions and refuses to read links outside the project", () => {
    const before = snapshot(cwd);
    writeFileSync(join(cwd, ".env"), "private");
    symlinkSync(join(cwd, ".."), join(cwd, "outside"));
    symlinkSync(join(cwd, ".env"), join(cwd, "secret-link"));
    writeFileSync(join(cwd, "ok.txt"), "safe\n");
    expect(changes(before, snapshot(cwd)).files).toEqual(["ok.txt"]);
  });

  it("records mode changes even when the content stays the same", () => {
    writeFileSync(join(cwd, "script"), "run\n", { mode: 0o644 });
    const before = snapshot(cwd);
    chmodSync(join(cwd, "script"), 0o755);
    expect(changes(before, snapshot(cwd))).toMatchObject({
      files: ["script"],
      diff: expect.stringContaining("mode 644 -> 755"),
    });
  });
});
