import { symlinkSync } from "../../../test/helpers.js";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveProjectRoot } from "./project-root.js";

describe("project root discovery", () => {
  let root: string;
  let sub: string;
  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), "agenthead-root-")));
    sub = join(root, "packages", "app");
    mkdirSync(sub, { recursive: true });
    mkdirSync(join(root, ".agenthead"));
  });
  afterEach(() =>
    rmSync(root, { recursive: true, force: true, maxRetries: 10 }),
  );

  it("walks from an omitted root, '.' or './'", () => {
    expect(resolveProjectRoot(undefined, sub)).toBe(root);
    expect(resolveProjectRoot(".", sub)).toBe(root);
    expect(resolveProjectRoot("./", sub)).toBe(root);
  });

  it("pins an absolute root even when it equals cwd (setup codex/generic write one)", () => {
    expect(resolveProjectRoot(sub, sub)).toBe(sub);
    expect(resolveProjectRoot(sub + "/", sub)).toBe(sub);
  });

  it("pins other explicit absolute and relative roots", () => {
    expect(resolveProjectRoot(sub, root)).toBe(sub);
    expect(resolveProjectRoot("packages/app", root)).toBe(sub);
    expect(resolveProjectRoot("../app", sub)).toBe(sub);
    expect(resolveProjectRoot("./.", sub)).toBe(sub);
  });

  it.each([undefined, ".", "./"])("bounds the walk at .git for %s", (given) => {
    mkdirSync(join(root, "packages", ".git"));
    expect(resolveProjectRoot(given, sub)).toBe(sub);
  });

  it("pins an absolute root given through a symlink", () => {
    const link = join(root, "alias");
    symlinkSync(sub, link);
    expect(resolveProjectRoot(link, sub)).toBe(sub);
  });

  it("stops at a broken .git entry", () => {
    symlinkSync("missing", join(root, "packages", ".git"));
    expect(resolveProjectRoot(undefined, sub)).toBe(sub);
  });

  it("keeps the nearest .agenthead entry even when it is a broken link", () => {
    const nested = join(root, "packages");
    symlinkSync("missing", join(nested, ".agenthead"));
    expect(resolveProjectRoot(undefined, sub)).toBe(nested);
  });
});
