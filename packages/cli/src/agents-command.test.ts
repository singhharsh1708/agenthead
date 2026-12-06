import { executablePath, writeNodeExecutable } from "../../../test/helpers.js";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "./cli.js";

let root: string;
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "agenthead-agents-"));
  await mkdir(join(root, "bin"));
  vi.stubEnv("PATH", join(root, "bin"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("CODEX_HOME", join(root, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, ".claude"));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
  for (const key of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CURSOR_API_KEY",
  ])
    vi.stubEnv(key, "");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await rm(root, { recursive: true, force: true, maxRetries: 10 });
});
async function agenthead(args: string[]) {
  let stdout = "";
  let stderr = "";
  const code = await run(args, {
    cwd: root,
    stdin: Readable.from([]),
    stdout: {
      write: (text) => {
        stdout += text;
      },
    },
    stderr: {
      write: (text) => {
        stderr += text;
      },
    },
  });
  return { code, stdout, stderr };
}
it("lists statuses in text and JSON without an AgentHead store or invoking an agent", async () => {
  const binary = executablePath(join(root, "bin", "codex"));
  writeNodeExecutable(binary, "throw new Error('must never run');");
  await mkdir(join(root, ".codex"));
  await writeFile(
    join(root, ".codex", "auth.json"),
    '{"tokens":{"access_token":"fake"}}',
  );
  const text = await agenthead(["agents"]);
  expect(text.code).toBe(0);
  expect(text.stderr).toBe("");
  expect(text.stdout).toContain("claude: not-installed");
  expect(text.stdout).toContain(`codex: available (${binary})`);
  expect(text.stdout).toContain("cursor: not-installed");
  const json = await agenthead(["agents", "--json"]);
  expect(JSON.parse(json.stdout)).toContainEqual(
    expect.objectContaining({
      id: "codex",
      loggedIn: true,
      installed: true,
      status: "available",
    }),
  );
});
it("validates arguments and supports shared help", async () => {
  expect((await agenthead(["agents", "extra"])).code).toBe(2);
  expect((await agenthead(["agents", "--unknown"])).code).toBe(2);
  const help = await agenthead(["agents", "--help"]);
  expect(help.code).toBe(0);
  expect(help.stdout).toContain("agents");
});
