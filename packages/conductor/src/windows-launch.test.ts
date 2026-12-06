import { readStdin } from "../../../test/helpers.js";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  activeAgents,
  killProcessGroup,
  startAgentProcess,
} from "./processes.js";
import { agentLaunch, quoteBatchArgument } from "./windows-launch.js";

it.each([
  ["", '""'],
  ["two words", '"two words"'],
  ['a" & whoami > owned', '"a"" & whoami > owned"'],
  ["&|<>()^!;,=", '"&|<>()^!;,="'],
  ["%PATH%", '"%%cd:~,%PATH%%cd:~,%"'],
  ["C:\\space dir\\", '"C:\\space dir\\\\"'],
  ['slash\\"quote', '"slash\\\\""quote"'],
])("quotes batch argv %j", (input, expected) => {
  expect(quoteBatchArgument(input)).toBe(expected);
});

it.each(["a\nb", "a\rb", "a\0b"])("rejects batch separators in %j", (input) => {
  expect(() => quoteBatchArgument(input)).toThrow("line breaks or NUL");
});

let root: string;
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agenthead-batch-"));
});
afterEach(async () => {
  Object.defineProperty(process, "platform", platform);
  for (const child of activeAgents) {
    killProcessGroup(child);
    await new Promise<void>((done) => {
      if (child.exitCode !== null || child.signalCode !== null) done();
      else child.once("close", () => done());
    });
  }
  activeAgents.clear();
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});

it.each([".cmd", ".bat"])(
  "resolves a bare PATH command to %s and explicitly invokes cmd.exe",
  async (extension) => {
    const binary = join(root, `agent${extension}`);
    await writeFile(binary, "@echo off\n");
    await chmod(binary, 0o755);
    Object.defineProperty(process, "platform", { value: "win32" });
    const args = ['a" & echo bad', "%PATH%", "!PATH!"];
    const launch = agentLaunch(
      "agent",
      args,
      { PATH: root, PATHEXT: extension, SystemRoot: root },
      root,
    );
    expect(launch).toEqual({
      command: join(root, "System32", "cmd.exe"),
      args: [
        "/d",
        "/e:on",
        "/v:off",
        "/s",
        "/c",
        `""${binary}" "a"" & echo bad" "%%cd:~,%PATH%%cd:~,%" "!PATH!""`,
      ],
      options: { windowsVerbatimArguments: true },
    });
    expect(args).toEqual(['a" & echo bad', "%PATH%", "!PATH!"]);
  },
);

it("resolves Windows environment keys regardless of case after an environment copy", async () => {
  const binary = join(root, "agent.cmd");
  await writeFile(binary, "@echo off\r\n");
  await chmod(binary, 0o755);
  Object.defineProperty(process, "platform", { value: "win32" });
  const launch = agentLaunch(
    "agent",
    [],
    { Path: root, PathExt: ".cmd", SYSTEMROOT: root },
    root,
  );
  expect(launch.command).toBe(join(root, "System32", "cmd.exe"));
  expect(launch.args.at(-1)).toBe(`""${binary}""`);
});

it("preserves native executable argv without shell quoting", () => {
  Object.defineProperty(process, "platform", { value: "win32" });
  expect(agentLaunch("agent.exe", ["a\nb", "&"], { PATH: root }, root)).toEqual(
    {
      command: "agent.exe",
      args: ["a\nb", "&"],
      options: {},
    },
  );
});

it.each(["%_prog%", "C:\\Node dir\\node.exe"])(
  "resolves an npm Node shim using %s and preserves all argv without a shell",
  async (node) => {
    const script = join(root, "agent.cjs");
    const shim = join(root, "agent.cmd");
    await writeFile(script, "// npm bin entry\n");
    await writeFile(shim, `@echo off\r\n"${node}" "%dp0%\\agent.cjs" %*\r\n`);
    await chmod(shim, 0o755);
    Object.defineProperty(process, "platform", { value: "win32" });
    const args = [
      'a" & echo injected',
      "%PATH%",
      "!PATH!",
      "multiline\nprompt",
    ];
    expect(
      agentLaunch("agent", args, { PATH: root, PATHEXT: ".cmd" }, root),
    ).toEqual({
      command: process.execPath,
      args: [script, ...args],
      options: {},
    });
  },
);

it.skipIf(process.platform !== "win32").each([".cmd", ".bat"])(
  "passes hostile argv literally through a discovered %s shim on Windows",
  async (extension) => {
    const script = join(root, "echo args.cjs");
    await writeFile(
      script,
      `(async () => { ${readStdin} if (stdin !== 'stdin prompt') throw new Error('stdin prompt was not relayed'); console.log(JSON.stringify(process.argv.slice(2))); })().catch(error => { console.error(error); process.exitCode = 1; });`,
    );
    await writeFile(
      join(root, `agent${extension}`),
      `@"${process.execPath}" "${script}" %*\r\n`,
    );
    // Keep this a general batch file: it must exercise cmd quoting, not the
    // npm Node-shim bypass.
    expect(
      agentLaunch(
        "agent",
        [],
        { ...process.env, PATH: root, PATHEXT: extension },
        root,
      ).command,
    ).toMatch(/cmd\.exe$/i);
    const args = [
      "",
      "two words",
      '"&echo injected>INJECTED&"',
      "%PATH%",
      "!PATH!",
      "()^&|<>",
      "C:\\with spaces\\",
      'slash\\"quote',
    ];
    const { child, closed } = startAgentProcess("agent", args, {
      cwd: root,
      env: { ...process.env, PATH: root, PATHEXT: extension },
      prompt: "stdin prompt",
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    expect(await closed).toMatchObject({ code: 0, error: undefined });
    expect(JSON.parse(stdout)).toEqual(args);
    await expect(readFile(join(root, "INJECTED"))).rejects.toThrow();
  },
);
