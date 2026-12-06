import { ChildProcess } from "node:child_process";
import * as processes from "node:child_process";
import { PassThrough } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { runParallel } from "./parallel.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal<typeof import("node:child_process")>()),
  spawn: vi.fn(),
}));

const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
afterEach(() => {
  Object.defineProperty(process, "platform", platform);
  vi.restoreAllMocks();
});

it.each(["win32", "linux", "darwin"])(
  "detaches parallel Git processes only on POSIX (%s)",
  async (value) => {
    Object.defineProperty(process, "platform", { value });
    const spawn = vi.mocked(processes.spawn).mockImplementation(() => {
      const child = Object.assign(new ChildProcess(), {
        stdout: new PassThrough(),
        stderr: new PassThrough(),
      });
      queueMicrotask(() => child.emit("close", 1, null));
      return child;
    });
    await expect(
      runParallel([{ id: "a", prompt: "task", ownedPaths: ["a.txt"] }], {
        cwd: process.cwd(),
        agents: [{ name: "fake", run: vi.fn() }],
        route: {
          role: "implement",
          agent: "fake",
          model: "fake",
          effort: "low",
          reason: "test",
          fallbacks: [],
        },
      }),
    ).rejects.toThrow("git rev-parse");
    expect(spawn).toHaveBeenCalledExactlyOnceWith(
      "git",
      expect.arrayContaining(["rev-parse", "--show-toplevel"]),
      expect.objectContaining({ detached: value !== "win32" }),
    );
  },
);
