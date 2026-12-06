import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "vitest";

let current: TestContext | undefined;

/** test/setup.ts records each test so helpers can skip it. */
export function setCurrentTest(context: TestContext | undefined): void {
  current = context;
}

/**
 * Skip the running test when this machine lacks something it needs. CI never
 * skips: a missing capability there is a broken runner and must fail.
 * Vitest marks the test skipped before throwing, so this holds even if the
 * code under test catches the error.
 */
export function skipLocally(reason: string): void {
  if (process.env.CI || !current) return;
  current.skip(reason);
}

export const symlinkUnavailable =
  "Creating symlinks on Windows needs Developer Mode or an elevated shell";

let python3: boolean | undefined;

/** Skip locally when python3 cannot run, such as Windows' Microsoft Store alias. */
export function requirePython3(): void {
  python3 ??=
    spawnSync("python3", ["-c", "import sys"], {
      stdio: "ignore",
      timeout: 10_000,
    }).status === 0;
  if (!python3) skipLocally("python3 is not available");
}

function canSymlink(): boolean {
  const directory = mkdtempSync(join(tmpdir(), "agenthead-symlink-probe-"));
  try {
    writeFileSync(join(directory, "target"), "");
    symlinkSync(join(directory, "target"), join(directory, "link"), "file");
    return true;
  } catch {
    return false;
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

/** For suites that create links in beforeAll, where no test can be skipped yet. */
export const skipWithoutSymlinks =
  !process.env.CI && process.platform === "win32" && !canSymlink();
