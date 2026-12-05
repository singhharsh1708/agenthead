import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveProjectRoot } from "./project-root.js";

describe("project root discovery", () => {
  let root: string;
  let sub: string;
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "cortex-root-")));
    sub = join(root, "packages", "app");
    mkdirSync(sub, { recursive: true });
    mkdirSync(join(root, ".cortex"));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("walks from an implicit cwd but pins explicit absolute and relative roots", () => {
    expect(resolveProjectRoot(undefined, sub)).toBe(root);
    expect(resolveProjectRoot(".", sub)).toBe(root);
    expect(resolveProjectRoot(sub, sub)).toBe(sub);
    expect(resolveProjectRoot("packages/app", root)).toBe(sub);
  });

  it("stops at a broken .git entry", () => {
    symlinkSync("missing", join(root, "packages", ".git"));
    expect(resolveProjectRoot(undefined, sub)).toBe(sub);
  });

  it("keeps the nearest .cortex entry even when it is a broken link", () => {
    const nested = join(root, "packages");
    symlinkSync("missing", join(nested, ".cortex"));
    expect(resolveProjectRoot(undefined, sub)).toBe(nested);
  });
});
