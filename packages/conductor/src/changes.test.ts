import { symlinkSync } from "../../../test/helpers.js";
import { execFileSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  changes,
  snapshot,
  snapshotStorage,
  storageChanges,
} from "./changes.js";

let cwd: string;
beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "agenthead-changes-"));
  execFileSync("git", ["init", "--quiet"], { cwd });
});
afterEach(() => rmSync(cwd, { recursive: true, force: true, maxRetries: 10 }));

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
    chmodSync(
      join(cwd, "script"),
      process.platform === "win32" ? 0o444 : 0o755,
    );
    expect(changes(before, snapshot(cwd))).toMatchObject({
      files: ["script"],
      diff: expect.stringContaining(
        process.platform === "win32" ? "mode 666 -> 444" : "mode 644 -> 755",
      ),
    });
  });
});

describe.each(["cli-events.jsonl", "telemetry.jsonl"])("%s storage", (name) => {
  const path = () => join(cwd, ".agenthead", name);
  const original = Buffer.from([0, 255, 10, 65]);
  beforeEach(() => {
    mkdirSync(join(cwd, ".agenthead"));
  });

  it.each([false, true])(
    "allows creation and prefix-preserving appends (existing: %s)",
    (existing) => {
      if (existing) writeFileSync(path(), original);
      const before = snapshotStorage(cwd);
      appendFileSync(path(), "new pack event\n");
      expect(storageChanges(cwd, before)).toEqual([]);
      const next = snapshotStorage(cwd);
      appendFileSync(path(), "another pack event\n");
      expect(storageChanges(cwd, next)).toEqual([]);
      writeFileSync(path(), "rewritten pack event\n");
      expect(storageChanges(cwd, next)).toEqual([`.agenthead/${name}`]);
    },
  );

  it.each([
    "rewrite",
    "rewrite and grow",
    "truncate",
    "empty",
    "delete",
    "mode",
    "symlink",
    "directory",
  ])("rejects event log %s", (kind) => {
    writeFileSync(path(), original);
    const before = snapshotStorage(cwd);
    if (kind === "rewrite")
      writeFileSync(path(), Buffer.from([0, 254, 10, 65]));
    if (kind === "rewrite and grow")
      writeFileSync(path(), "changed prefix and extra events\n");
    if (kind === "truncate") writeFileSync(path(), original.subarray(0, 2));
    if (kind === "empty") writeFileSync(path(), "");
    if (kind === "mode") chmodSync(path(), 0o444);
    if (["delete", "symlink", "directory"].includes(kind)) rmSync(path());
    if (kind === "symlink") {
      writeFileSync(join(cwd, "target"), original);
      symlinkSync(join(cwd, "target"), path());
    }
    if (kind === "directory") mkdirSync(path());
    expect(storageChanges(cwd, before)).toEqual([`.agenthead/${name}`]);
  });

  it("rejects a new event-log symlink and other new storage files", () => {
    const before = snapshotStorage(cwd);
    writeFileSync(join(cwd, "target"), "event\n");
    symlinkSync(join(cwd, "target"), path());
    writeFileSync(join(cwd, ".agenthead/unrecognized.jsonl"), "event\n");
    expect(storageChanges(cwd, before).sort()).toEqual([
      `.agenthead/${name}`,
      ".agenthead/unrecognized.jsonl",
    ]);
  });
});

it("protects unrecognized storage files including legacy cursor keys", () => {
  mkdirSync(join(cwd, ".agenthead"), { recursive: true });
  const before = snapshotStorage(cwd);
  const path = join(cwd, ".agenthead/cursor.key");
  writeFileSync(path, Buffer.alloc(32, 1));
  expect(storageChanges(cwd, before)).toEqual([".agenthead/cursor.key"]);
  const next = snapshotStorage(cwd);
  writeFileSync(path, Buffer.alloc(32, 2));
  expect(storageChanges(cwd, next)).toEqual([".agenthead/cursor.key"]);
});

it.each([false, true])(
  "allows telemetry rotation only when the original active prefix survives (existing: %s)",
  (existing) => {
    mkdirSync(join(cwd, ".agenthead"));
    const active = join(cwd, ".agenthead/telemetry.jsonl");
    const previous = active + ".1";
    if (existing) {
      writeFileSync(active, "original event\n");
      writeFileSync(previous, "older events\n");
    }
    const before = snapshotStorage(cwd);
    appendFileSync(active, "new event\n");
    renameSync(active, previous);
    writeFileSync(active, "latest event\n");
    expect(storageChanges(cwd, before)).toEqual([]);
    if (!existing) return;
    writeFileSync(previous, "rewritten event\n");
    expect(storageChanges(cwd, before).sort()).toEqual([
      ".agenthead/telemetry.jsonl",
      ".agenthead/telemetry.jsonl.1",
    ]);
  },
);
