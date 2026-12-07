import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { waitForExit } from "../../../test/helpers.js";
import { runCheckCommand } from "./check-command.js";
import { activeAgents, killActiveAgents } from "./processes.js";

let cwd: string;
beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "check-command-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(cwd, { recursive: true, force: true, maxRetries: 10 });
});

const node = (script: string) => [process.execPath, "-e", script];
const sleeper = `
  const { spawn } = require("node:child_process");
  const fs = require("node:fs");
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  fs.writeFileSync("pid", String(child.pid));
  setInterval(() => {}, 1000);
`;

it("reports the exit code and output", async () => {
  const result = await runCheckCommand(
    node('console.log("out"); console.error("err"); process.exit(3)'),
    { cwd, timeoutMs: 10_000 },
  );
  expect(result).toMatchObject({ exitCode: 3, timedOut: false });
  expect(result.output).toContain("out");
  expect(result.output).toContain("err");
  expect(activeAgents.size).toBe(0);
});

it("kills a timed-out command and its grandchild", async () => {
  const result = await runCheckCommand(node(sleeper), {
    cwd,
    timeoutMs: 1000,
  });
  expect(result.timedOut).toBe(true);
  // POSIX reports the signal (no exit code); taskkill on Windows exits 1.
  if (process.platform !== "win32") expect(result.exitCode).toBeNull();
  else expect(result.exitCode).not.toBe(0);
  await waitForExit([Number(await readFile(join(cwd, "pid"), "utf8"))]);
  expect(activeAgents.size).toBe(0);
}, 15_000);

it("is stopped, grandchild included, by killActiveAgents", async () => {
  const running = runCheckCommand(node(sleeper), {
    cwd,
    timeoutMs: 60_000,
  });
  for (let i = 0; i < 100; i++) {
    try {
      await readFile(join(cwd, "pid"));
      break;
    } catch {
      await new Promise((done) => setTimeout(done, 50));
    }
  }
  expect(activeAgents.size).toBe(1);
  killActiveAgents();
  const result = await running;
  expect(result.timedOut).toBe(false);
  expect(result.exitCode).not.toBe(0);
  await waitForExit([Number(await readFile(join(cwd, "pid"), "utf8"))]);
}, 15_000);

it("reports a command that cannot start", async () => {
  const result = await runCheckCommand(["agenthead-no-such-binary-xyz"], {
    cwd,
    timeoutMs: 10_000,
  });
  expect(result.exitCode).toBeNull();
  expect(result.output).toContain("ENOENT");
});

it("strips provider API keys but keeps the rest of the environment", async () => {
  vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-secret-value-123");
  vi.stubEnv("OPENAI_API_KEY", "sk-openai-secret-value-123");
  vi.stubEnv("CURSOR_API_KEY", "cursor-secret-value-123");
  vi.stubEnv("DEVIN_API_KEY", "devin-secret-value-123");
  vi.stubEnv("AGENTHEAD_TEST_KEEP", "kept");
  const result = await runCheckCommand(
    node(
      "console.log(JSON.stringify([process.env.ANTHROPIC_API_KEY, process.env.OPENAI_API_KEY, process.env.CURSOR_API_KEY, process.env.DEVIN_API_KEY, process.env.AGENTHEAD_TEST_KEEP]))",
    ),
    { cwd, timeoutMs: 10_000 },
  );
  expect(JSON.parse(result.output.trim())).toEqual([
    null,
    null,
    null,
    null,
    "kept",
  ]);
});

it("redacts environment credentials from the output", async () => {
  vi.stubEnv("MY_SERVICE_TOKEN", "super-secret-token-value");
  const result = await runCheckCommand(
    node('console.log("leak " + process.env.MY_SERVICE_TOKEN)'),
    { cwd, timeoutMs: 10_000 },
  );
  expect(result.output).not.toContain("super-secret-token-value");
});

it("runs in the given directory", async () => {
  await writeFile(join(cwd, "marker"), "here");
  const result = await runCheckCommand(
    node('console.log(require("node:fs").readFileSync("marker", "utf8"))'),
    { cwd, timeoutMs: 10_000 },
  );
  expect(result.output.trim()).toBe("here");
});
