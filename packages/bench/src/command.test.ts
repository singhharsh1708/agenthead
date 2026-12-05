import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { activeAgents } from "./processes.js";
import {
  COMMAND_MAX_TIMEOUT_MS,
  COMMAND_OUTPUT_BYTES,
  runWorkspaceCommand,
} from "./command.js";

let workspace: string;
beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "bench-command-"));
});
afterEach(() => rm(workspace, { recursive: true, force: true }));

it("uses the attempt cwd and literal argv without invoking a shell", async () => {
  const literal = "$(touch escaped); echo oops > escaped";
  const result = await runWorkspaceCommand(workspace, [
    process.execPath,
    "-e",
    "process.stdout.write(JSON.stringify([process.cwd(), ...process.argv.slice(1)]))",
    literal,
  ]);
  expect(result).toMatchObject({ exitCode: 0, reason: "exited" });
  expect(JSON.parse(result.output)).toEqual([
    await realpath(workspace),
    literal,
  ]);
  await expect(access(join(workspace, "escaped"))).rejects.toThrow();
});

it("kills commands that exceed the deadline", async () => {
  const result = await runWorkspaceCommand(
    workspace,
    [process.execPath, "-e", "setInterval(() => {}, 1000)"],
    100,
  );
  expect(result.reason).toBe("timeout");
  expect(activeAgents.size).toBe(0);
});

it("caps combined stdout and stderr and stops a noisy process", async () => {
  const result = await runWorkspaceCommand(workspace, [
    process.execPath,
    "-e",
    "process.stdout.write('x'.repeat(60000)); process.stderr.write('y'.repeat(60000)); setInterval(() => {}, 1000)",
  ]);
  expect(result.reason).toBe("output_limit");
  expect(Buffer.byteLength(result.output)).toBe(COMMAND_OUTPUT_BYTES);
  expect(activeAgents.size).toBe(0);
});

it.each([0, -1, Infinity, NaN, COMMAND_MAX_TIMEOUT_MS + 1])(
  "rejects invalid deadline %s",
  async (timeout) => {
    await expect(
      runWorkspaceCommand(workspace, ["node", "-e", ""], timeout),
    ).rejects.toThrow("timeout");
  },
);
it.each([[], "node -e ''", [1], [""], ["node", "\0"]])(
  "rejects invalid argv %j",
  async (argv) => {
    await expect(runWorkspaceCommand(workspace, argv)).rejects.toThrow("argv");
  },
);
it("reports spawn failure and removes the active child", async () => {
  await expect(
    runWorkspaceCommand(workspace, [join(workspace, "missing")]),
  ).rejects.toThrow();
  expect(activeAgents.size).toBe(0);
});
