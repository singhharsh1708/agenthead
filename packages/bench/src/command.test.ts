import { symlink, canonicalPath } from "../../../test/helpers.js";
import { access, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { activeAgents } from "./processes.js";
import {
  COMMAND_MAX_TIMEOUT_MS,
  COMMAND_OUTPUT_BYTES,
  detectCommandSandbox,
  macSandboxProfile,
  runWorkspaceCommand,
  sandboxInvocation,
} from "./command.js";

let workspace: string;
beforeEach(async () => {
  workspace = await mkdtemp(join(tmpdir(), "bench-command-"));
});
afterEach(() =>
  rm(workspace, { recursive: true, force: true, maxRetries: 10 }),
);

it("uses the attempt cwd and literal argv without invoking a shell", async () => {
  const literal = "$(touch escaped); echo oops > escaped";
  const result = await runWorkspaceCommand(workspace, [
    process.execPath,
    "-e",
    "process.stdout.write(JSON.stringify([process.cwd(), ...process.argv.slice(1)]))",
    literal,
  ]);
  expect(result).toMatchObject({ exitCode: 0, reason: "exited" });
  const [cwd, ...args] = JSON.parse(result.output) as string[];
  expect([canonicalPath(cwd!), ...args]).toEqual([
    canonicalPath(await realpath(workspace)),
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

it("builds a default-deny macOS profile with no network or host temp/home access", () => {
  const profile = macSandboxProfile('/private/workspace/"quoted', [
    "/usr/local/private-cache",
  ]);
  expect(profile).toContain("(deny default)");
  expect(profile).toContain("(deny network*)");
  expect(profile).toContain('(subpath "/private/workspace/\\"quoted")');
  expect(profile).toContain(
    '(deny file-read* file-test-existence file-write* file-map-executable (subpath "/usr/local/private-cache"))',
  );
  expect(profile).not.toContain('(subpath "/tmp")');
  expect(profile).not.toContain('(subpath "/private/var")');
  expect(profile).not.toContain('(subpath "/Users")');
});

it("builds a Linux mount namespace with only the workspace bound writable and no network", async () => {
  const args = await sandboxInvocation(
    { kind: "bwrap", executable: "/usr/bin/bwrap" },
    workspace,
    ["/bin/echo", "ok"],
  );
  expect(args).toContain("--unshare-net");
  expect(args).toContain("--unshare-pid");
  expect(args).toContain("--die-with-parent");
  const binds = args.flatMap((arg, i) =>
    arg === "--bind" ? [args.slice(i + 1, i + 3)] : [],
  );
  expect(binds).toEqual([
    [await realpath(workspace), await realpath(workspace)],
  ]);
  expect(args).toContain("--ro-bind");
  expect(args.slice(-5)).toEqual([
    "--remount-ro",
    "/",
    "--",
    "/bin/echo",
    "ok",
  ]);
});

it("terminates macOS sandbox options before agent argv so a command cannot replace the profile", async () => {
  const argv = ["-p", "(version 1)(allow default)", "/bin/sh"];
  const args = await sandboxInvocation(
    { kind: "sandbox-exec", executable: "/usr/bin/sandbox-exec" },
    workspace,
    argv,
  );
  expect(args.slice(3)).toEqual(["--", ...argv]);
  expect(args[2]).toContain("(deny default)");
});

it("blocks absolute paths, symlink escapes, host writes and host network access with the real sandbox", async (test) => {
  const sandbox = await detectCommandSandbox();
  if (!sandbox) {
    test.skip();
    return;
  }
  const outside = await mkdtemp(join(tmpdir(), "bench-command-secret-"));
  const server = createServer((_, res) => res.end("network secret"));
  try {
    await writeFile(join(outside, "secret"), "hidden content");
    await symlink(outside, join(workspace, "escape"));
    const result = await runWorkspaceCommand(
      workspace,
      [
        "node",
        "-e",
        `const fs = require('node:fs');
      for (const path of [${JSON.stringify(join(outside, "secret"))}, 'escape/secret']) { try { console.log(fs.readFileSync(path,'utf8')); process.exitCode = 1; } catch {} }
      try { fs.writeFileSync(${JSON.stringify(join(outside, "escaped"))}, 'escaped'); process.exitCode = 2; } catch {}
      fs.writeFileSync('allowed', 'ok');`,
      ],
      5000,
      {},
      sandbox,
    );
    expect(result).toMatchObject({ exitCode: 0, output: "" });
    await expect(access(join(outside, "escaped"))).rejects.toThrow();
    await access(join(workspace, "allowed"));
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Missing server address");
    const network = await runWorkspaceCommand(
      workspace,
      [
        "node",
        "-e",
        `fetch('http://127.0.0.1:${address.port}', {signal: AbortSignal.timeout(500)}).then(r => r.text()).then(text => { console.log(text); process.exitCode = 1; }, () => {});`,
      ],
      3000,
      {},
      sandbox,
    );
    expect(network).toMatchObject({ exitCode: 0, output: "" });
  } finally {
    server.close();
    await rm(outside, { recursive: true, force: true, maxRetries: 10 });
  }
});
