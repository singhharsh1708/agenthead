import { executablePath, writeNodeExecutable } from "../../../test/helpers.js";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { agentRegistry, discoverAgents, findBinary } from "./discovery.js";

let root: string;
let env: NodeJS.ProcessEnv;
beforeEach(async () => {
  root = await realpath(await mkdtemp(join(tmpdir(), "conductor-discovery-")));
  env = { PATH: join(root, "bin"), HOME: join(root, "home") };
  await mkdir(env.PATH!);
  await mkdir(env.HOME!);
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});
async function fake(
  name: string,
  script = `require('node:fs').writeFileSync(${JSON.stringify(join(root, "was-executed"))}, 'bad'); process.exit(99);`,
) {
  const path = executablePath(join(env.PATH!, name));
  writeNodeExecutable(path, script);
}
async function auth(directory: string, file: string, content: unknown) {
  await mkdir(directory, { recursive: true });
  await writeFile(join(directory, file), JSON.stringify(content));
}

describe("agent discovery", () => {
  it("reports missing agents and ignores non-executable files and directories", async () => {
    await writeFile(join(env.PATH!, "claude"), "not executable");
    await mkdir(join(env.PATH!, "codex"));
    expect(
      (await discoverAgents({ env })).map(({ id, status }) => ({ id, status })),
    ).toEqual([
      { id: "claude", status: "not-installed" },
      { id: "codex", status: "not-installed" },
      { id: "cursor", status: "not-installed" },
      { id: "devin", status: "auth-missing" },
      { id: "devin-cli", status: "not-installed" },
    ]);
    expect(agentRegistry.map((agent) => agent.create().name)).toEqual([
      "claude",
      "codex",
      "cursor",
      "devin",
      "devin-cli",
    ]);
  });
  it("detects installed binaries and auth file evidence without executing anything", async () => {
    for (const name of ["claude", "codex", "cursor-agent"]) await fake(name);
    env.CODEX_HOME = join(root, "codex-home");
    env.CLAUDE_CONFIG_DIR = join(root, "claude-home");
    env.XDG_CONFIG_HOME = join(root, "config");
    await auth(env.CODEX_HOME, "auth.json", {
      tokens: { access_token: "offline" },
    });
    await auth(env.CLAUDE_CONFIG_DIR, ".credentials.json", {
      claudeAiOauth: { accessToken: "offline" },
    });
    await auth(join(env.XDG_CONFIG_HOME, "cursor"), "cli-config.json", {
      apiKey: "offline",
    });
    const result = (await discoverAgents({ env })).filter(
      (agent) => agent.id !== "devin" && agent.id !== "devin-cli",
    );
    expect(
      result.every(
        (agent) =>
          agent.installed &&
          agent.loggedIn === true &&
          agent.status === "available",
      ),
    ).toBe(true);
    for (const agent of result)
      expect(agent.binary).toBe(
        executablePath(
          join(env.PATH!, agent.id === "cursor" ? "cursor-agent" : agent.id),
        ),
      );
    await expect(
      import("node:fs/promises").then(({ stat }) =>
        stat(join(root, "was-executed")),
      ),
    ).rejects.toThrow();
  });
  it("distinguishes missing file-backed Codex login from unknown keychain auth and rejects empty/invalid config", async () => {
    for (const name of ["claude", "codex", "cursor-agent"]) await fake(name);
    await auth(join(env.HOME!, ".codex"), "auth.json", { tokens: {} });
    await auth(join(env.HOME!, ".cursor"), "cli-config.json", {
      theme: "dark",
    });
    await mkdir(join(env.HOME!, ".claude"));
    await writeFile(
      join(env.HOME!, ".claude", ".credentials.json"),
      "{bad json",
    );
    expect((await discoverAgents({ env })).map(({ status }) => status)).toEqual(
      [
        "auth-unknown",
        "login-required",
        "auth-unknown",
        "auth-missing",
        "not-installed",
      ],
    );
    env.CLAUDE_CODE_OAUTH_TOKEN = "existing-login-token";
    env.CURSOR_API_KEY = "existing-user-key";
    const result = await discoverAgents({ env });
    expect(result[0]?.loggedIn).toBe(true);
    expect(result[2]?.loggedIn).toBe(true);
    expect(JSON.stringify(result)).not.toContain("existing-login-token");
  });
  it.each([
    [
      "Not logged in.\nRun `devin auth login` to authenticate.",
      false,
      "login-required",
    ],
    ["Logged in as someone@example.invalid", true, "available"],
    // Fail closed: text that is not recognised is not a login.
    ["something unexpected", false, "login-required"],
    ["Authenticated as someone", false, "login-required"],
    ["", false, "login-required"],
  ])(
    "reads the Devin CLI's login from `devin auth status` (%j)",
    async (text, loggedIn, status) => {
      await fake(
        "devin",
        `if (process.argv[2] === 'auth' && process.argv[3] === 'status') { console.log(${JSON.stringify(text)}); } else process.exit(99);`,
      );
      expect(
        (await discoverAgents({ env })).find((a) => a.id === "devin-cli"),
      ).toMatchObject({ installed: true, loggedIn, status });
    },
  );
  it("requires cursor-agent even when a cursor editor launcher is installed", async () => {
    await fake("cursor");
    expect(
      (await discoverAgents({ env })).find((agent) => agent.id === "cursor")
        ?.status,
    ).toBe("not-installed");
  });

  it.each([true, false])(
    "uses Claude auth status loggedIn=%s when no local credentials exist",
    async (loggedIn) => {
      const cwd = join(root, "project with spaces");
      await mkdir(cwd);
      await fake(
        "claude",
        `require('node:fs').writeFileSync(${JSON.stringify(join(root, "probe.json"))}, JSON.stringify({
          args: process.argv.slice(2), cwd: process.cwd(), home: process.env.HOME,
          config: process.env.CLAUDE_CONFIG_DIR
        }));
        console.log(JSON.stringify({ loggedIn: ${loggedIn}, secret: 'do-not-disclose' }));`,
      );
      env.CLAUDE_CONFIG_DIR = join(root, "custom-claude");
      const result = await discoverAgents({ env, cwd });
      expect(result[0]).toMatchObject({
        loggedIn,
        status: loggedIn ? "available" : "login-required",
      });
      expect(
        JSON.parse(await readFile(join(root, "probe.json"), "utf8")),
      ).toEqual({
        args: ["auth", "status", "--json"],
        cwd,
        home: env.HOME,
        config: env.CLAUDE_CONFIG_DIR,
      });
      expect(JSON.stringify(result)).not.toContain("do-not-disclose");
    },
  );

  it.each([
    "console.log('not JSON')",
    "console.log('null')",
    "console.log('{}')",
    `console.log('{"loggedIn":"true"}')`,
    `console.log('{"loggedIn":true}'); process.exit(1)`,
    `console.error('unknown option --json'); process.exit(1)`,
    "console.log('x'.repeat(128 * 1024))",
  ])(
    "leaves Claude login unknown on invalid or failed status: %s",
    async (script) => {
      await fake("claude", script);
      expect((await discoverAgents({ env }))[0]).toMatchObject({
        loggedIn: null,
        status: "auth-unknown",
      });
    },
  );

  it("kills a stalled Claude status probe and leaves login unknown", async () => {
    await fake(
      "claude",
      "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)",
    );
    const started = Date.now();
    expect((await discoverAgents({ env }))[0]).toMatchObject({
      loggedIn: null,
      status: "auth-unknown",
    });
    expect(Date.now() - started).toBeLessThan(4000);
  });

  it.each([
    "CLAUDE_CODE_OAUTH_TOKEN",
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
  ])("skips the Claude status probe when %s establishes login", async (key) => {
    await fake("claude");
    env[key] = "offline-claude-secret";
    const result = await discoverAgents({ env });
    expect(result[0]).toMatchObject({ loggedIn: true, status: "available" });
    expect(JSON.stringify(result)).not.toContain("offline-claude-secret");
    await expect(readFile(join(root, "was-executed"))).rejects.toThrow();
  });

  it.each([
    { custom: false, store: "keyring" },
    { custom: true, store: "keyring" },
    { custom: false, store: "auto" },
    { custom: true, store: "auto" },
  ])(
    "reports unknown Codex $store auth without auth.json (custom home: $custom)",
    async ({ custom, store }) => {
      await fake("codex");
      const home = custom
        ? join(root, "custom-codex")
        : join(env.HOME!, ".codex");
      if (custom) env.CODEX_HOME = home;
      await mkdir(home);
      await writeFile(
        join(home, "config.toml"),
        `cli_auth_credentials_store = '${store}' # OS login\n[other]\n`,
      );
      expect((await discoverAgents({ env }))[1]).toMatchObject({
        loggedIn: null,
        status: "auth-unknown",
      });
      await auth(home, "auth.json", { tokens: { access_token: "offline" } });
      expect((await discoverAgents({ env }))[1]).toMatchObject({
        loggedIn: true,
        status: "available",
      });
    },
  );

  it.each(["CODEX_API_KEY"])(
    "detects Codex environment auth from %s without returning credentials",
    async (key) => {
      await fake("codex");
      env[key] = "  offline-environment-secret  ";
      const result = await discoverAgents({ env });
      expect(result[1]).toMatchObject({ loggedIn: true, status: "available" });
      expect(JSON.stringify(result)).not.toContain(
        "offline-environment-secret",
      );
      env[key] = "  ";
      expect((await discoverAgents({ env }))[1]?.status).toBe("login-required");
    },
  );

  it("does not count OPENAI_API_KEY alone as a Codex login", async () => {
    await fake("codex");
    env.OPENAI_API_KEY = "offline-openai-secret";
    const result = await discoverAgents({ env });
    expect(result[1]).toMatchObject({ loggedIn: null, status: "auth-unknown" });
    expect(JSON.stringify(result)).not.toContain("offline-openai-secret");
  });

  it.each([
    '# cli_auth_credentials_store = "keyring"\n',
    '[profiles.example]\ncli_auth_credentials_store = "keyring"\n',
    'cli_auth_credentials_store = "file"\n',
    '[profiles.example]\ncli_auth_credentials_store = "auto"\n',
  ])(
    "does not mistake comments or nested settings for keyring auth: %s",
    async (config) => {
      await fake("codex");
      const home = join(env.HOME!, ".codex");
      await mkdir(home);
      await writeFile(join(home, "config.toml"), config);
      expect((await discoverAgents({ env }))[1]).toMatchObject({
        loggedIn: false,
        status: "login-required",
      });
    },
  );
});

it("uses PATHEXT rather than selecting npm's extensionless POSIX shim on Windows", async () => {
  await writeFile(join(env.PATH!, "agenthead"), "#!/bin/sh\n");
  await chmod(join(env.PATH!, "agenthead"), 0o755);
  const shim = join(env.PATH!, "agenthead.cmd");
  await writeFile(shim, "@echo off\n");
  await chmod(shim, 0o755);
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    const windowsEnv = { ...env, PATHEXT: ".cmd;.exe" };
    expect(await findBinary("agenthead", windowsEnv)).toBe(shim);
    expect(await findBinary(shim, windowsEnv)).toBe(shim);
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("tries PATHEXT for dotted names unless their extension is already in PATHEXT", async () => {
  await fake("python3.11");
  await fake("python3.11.cmd");
  await fake("python3.11.cmd.cmd");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "win32" });
  try {
    const windowsEnv = { ...env, PATHEXT: ".cmd;.exe" };
    // Use the fixture's case on POSIX; PATHEXT matching itself is case-insensitive.
    expect(await findBinary("python3.11", windowsEnv)).toBe(
      join(env.PATH!, "python3.11.cmd"),
    );
    windowsEnv.PATHEXT = ".CMD;.exe";
    expect(await findBinary("python3.11.cmd", windowsEnv)).toBe(
      join(env.PATH!, "python3.11.cmd"),
    );
    await rm(join(env.PATH!, "python3.11.cmd"));
    expect(await findBinary("python3.11.cmd", windowsEnv)).toBeUndefined();
  } finally {
    Object.defineProperty(process, "platform", platform);
  }
});

it("discovers Devin authentication offline without exposing the key", async () => {
  expect(
    (await discoverAgents({ env })).find((a) => a.id === "devin"),
  ).toMatchObject({ status: "auth-missing", binary: null, loggedIn: false });
  env.DEVIN_API_KEY = "devin-test-secret";
  const result = await discoverAgents({ env });
  expect(result.find((a) => a.id === "devin")).toMatchObject({
    status: "available",
    binary: null,
    loggedIn: true,
  });
  expect(JSON.stringify(result)).not.toContain(env.DEVIN_API_KEY);
});
