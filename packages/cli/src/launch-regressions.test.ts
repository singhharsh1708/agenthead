import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer } from "../../mcp/src/server.js";
import { run } from "./cli.js";
import { codexTrust } from "./codex-trust.js";
import { readClientConfig } from "./doctor-probes.js";

let sandbox: string, project: string, userConfig: string;
beforeEach(() => {
  sandbox = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-launch-")),
  );
  project = join(sandbox, "project");
  mkdirSync(project);
  userConfig = join(sandbox, "user", ".codex", "config.toml");
  vi.stubEnv("CODEX_HOME", dirname(userConfig));
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(sandbox, { recursive: true, force: true });
});
function place(path: string, text: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}
async function cli(args: string[], input = "", tty = false) {
  let stdout = "",
    stderr = "";
  const code = await run(args, {
    cwd: project,
    stdin: Object.assign(Readable.from([Buffer.from(input)]), { isTTY: tty }),
    stdout: {
      isTTY: tty,
      write(chunk) {
        stdout += chunk;
      },
    },
    stderr: {
      write(chunk) {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}

it("runs the exact quick-start commands and agrees with MCP on filename matching and a bounded excerpt", async () => {
  const body = Array.from(
    { length: 55 },
    (_, i) =>
      `Section ${i}: Merge defaults recursively. Existing values win. This package preserves input objects and handles nested options safely.\n`,
  ).join("");
  place(join(project, "README.md"), body);
  for (const args of [
    ["init"],
    ["ingest", "README.md", "--kind", "doc"],
    ["pack", "--task", "Explain the README", "--budget", "1000"],
    ["stats", "--json"],
  ]) {
    const result = await cli(args);
    expect(result.code, result.stderr).toBe(0);
    if (args[0] === "pack") {
      expect(result.stdout).not.toContain("No evidence matched");
      expect(result.stdout).toContain("excerpt");
    }
  }
  const packed = JSON.parse(
    (
      await cli([
        "pack",
        "--task",
        "Explain the README",
        "--budget",
        "1000",
        "--json",
      ])
    ).stdout,
  );
  expect(packed.candidateTokens).toBeGreaterThan(1000);
  expect(packed.usedTokens).toBeGreaterThan(0);
  expect(packed.usedTokens).toBeLessThanOrEqual(1000);
  const server = createServer(project);
  const client = new Client({ name: "quick-start", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  try {
    await server.server.connect(serverTransport);
    await client.connect(clientTransport);
    async function tool(name: string, args: Record<string, unknown>) {
      const result = await client.callTool({ name, arguments: args });
      expect(result.isError).not.toBe(true);
      const blocks = result.content as { text: string }[];
      const text = blocks[0]!.text;
      const begin = /^<<<STORED_EVIDENCE_BEGIN[^\n]*>>>$/m.exec(text)!;
      return JSON.parse(
        text.slice(
          begin.index + begin[0].length,
          text.lastIndexOf("<<<STORED_EVIDENCE_END"),
        ),
      );
    }
    expect(await tool("search", { query: "README" })).toHaveLength(1);
    const mcp = await tool("pack", {
      task: "Explain the README",
      budget: 1000,
    });
    expect(mcp.usedTokens).toBe(packed.usedTokens);
    expect(mcp.candidateTokens).toBe(packed.candidateTokens);
    expect(packed.items).toEqual(
      mcp.items.map((item: Record<string, unknown>) => ({
        ...item,
        kind: "doc",
      })),
    );
    expect(server.store.getOriginal(mcp.items[0].id).bytes.toString()).toBe(
      body,
    );
    expect(
      (await cli(["pack", "--task", "Explain README.md", "--budget", "1000"]))
        .code,
    ).toBe(0);
  } finally {
    await client.close();
    await server.close();
  }
});

it("merges Claude headless permissions, keeps the first backup and removes only its allow entry", async () => {
  const settings = join(project, ".claude/settings.json");
  const original = JSON.stringify({
    permissions: { allow: ["Read"], deny: ["Bash(rm *)"] },
    env: { EXAMPLE: "kept" },
  });
  place(settings, original);
  expect((await cli(["setup", "claude-code"])).code).toBe(0);
  const merged = JSON.parse(readFileSync(settings, "utf8"));
  expect(merged.permissions).toEqual({
    allow: ["Read", "mcp__agenthead__*"],
    deny: ["Bash(rm *)"],
  });
  expect((await cli(["setup", "claude-code"])).code).toBe(0);
  expect(readFileSync(settings + ".bak", "utf8")).toBe(original);
  expect((await cli(["setup", "claude-code", "--remove"])).code).toBe(0);
  expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(
    JSON.parse(original),
  );
});

it.each(['{"permissions":[]}', '{"permissions":{"allow":"Read"}}'])(
  "refuses malformed permission settings atomically: %s",
  async (text) => {
    place(join(project, ".claude/settings.json"), text);
    expect((await cli(["setup", "claude-code"])).code).toBe(1);
    expect(existsSync(join(project, ".mcp.json"))).toBe(false);
    expect(existsSync(join(project, ".gitignore"))).toBe(false);
  },
);

it("reads Codex trust without modifying user config and prints a specific next step", async () => {
  const original = `[projects.${JSON.stringify(project)}]\ntrust_level = "untrusted"\n`;
  place(userConfig, original);
  const result = await cli(["setup", "codex"]);
  expect(result.code).toBe(0);
  expect(result.stdout).toContain(`[projects.${JSON.stringify(project)}]`);
  expect(result.stdout).toContain('trust_level = "trusted"');
  expect(readFileSync(userConfig, "utf8")).toBe(original);
  expect(codexTrust(project)).toBe(false);
  place(userConfig, original.replace('"untrusted"', '"trusted"'));
  expect(codexTrust(project)).toBe(true);
  expect(
    JSON.parse((await cli(["setup", "codex", "--json"])).stdout).nextSteps,
  ).toEqual([]);
  place(userConfig, "unsupported = { value = true }");
  expect(codexTrust(project)).toBeNull();
});

it("requires explicit global consent, supports dry runs, merges safely and keeps a backup", async () => {
  const original = 'model = "existing"\n';
  place(userConfig, original);
  expect((await cli(["setup", "codex", "--global"])).code).toBe(1);
  expect(readFileSync(userConfig, "utf8")).toBe(original);
  expect((await cli(["setup", "codex", "--global", "--dry-run"])).code).toBe(0);
  expect(existsSync(join(project, "AGENTS.md"))).toBe(false);
  expect((await cli(["setup", "codex", "--global", "--yes"])).code).toBe(0);
  expect(readFileSync(userConfig + ".bak", "utf8")).toBe(original);
  expect(readFileSync(userConfig, "utf8")).toContain(JSON.stringify(project));
  expect(existsSync(join(project, ".codex/config.toml"))).toBe(false);
  expect(readClientConfig(project, "codex")).toMatchObject({
    globalConfig: true,
    args: [project],
  });
  expect((await cli(["setup", "codex", "--global", "--remove"])).code).toBe(1);
  expect(
    (await cli(["setup", "codex", "--global", "--remove", "--yes"])).code,
  ).toBe(0);
  expect(readFileSync(userConfig, "utf8")).toBe(original);
});

it("creates a missing global config only after affirmative terminal confirmation", async () => {
  expect((await cli(["setup", "codex", "--global"], "n\n", true)).code).toBe(1);
  expect(existsSync(userConfig)).toBe(false);
  expect((await cli(["setup", "codex", "--global"], "yes\n", true)).code).toBe(
    0,
  );
  expect(readFileSync(userConfig, "utf8")).toContain("agenthead-mcp");
});

it.each([
  undefined,
  "node_modules/",
  "node_modules/\n",
  ".agenthead/\n",
  "/.agenthead/\n",
])(
  "ignores local stores idempotently while preserving existing rules: %s",
  async (original) => {
    const ignore = join(project, ".gitignore");
    if (original !== undefined) place(ignore, original);
    expect((await cli(["setup", "codex"])).code).toBe(0);
    const first = readFileSync(ignore, "utf8");
    expect(first.match(/\.agenthead\//g)).toHaveLength(1);
    if (original) expect(first.startsWith(original)).toBe(true);
    expect((await cli(["setup", "codex"])).code).toBe(0);
    expect(readFileSync(ignore, "utf8")).toBe(first);
  },
);

it.each(["retain", "purge", "dry-run", "tty-yes", "tty-no"])(
  "removes integrations cleanly and handles evidence: %s",
  async (mode) => {
    await cli(["setup", "codex"]);
    await cli(["init"]);
    place(join(project, ".agenthead/sentinel"), "local evidence");
    const result = await cli(
      [
        "setup",
        "auto",
        "--remove",
        ...(["purge", "dry-run"].includes(mode) ? ["--purge"] : []),
        ...(mode === "dry-run" ? ["--dry-run"] : []),
      ],
      mode === "tty-yes" ? "y\n" : "n\n",
      mode.startsWith("tty-"),
    );
    expect(result.code, result.stderr).toBe(0);
    expect(result.stdout).not.toContain("fail ");
    expect(existsSync(join(project, ".agenthead/sentinel"))).toBe(
      !["purge", "tty-yes"].includes(mode),
    );
    expect(existsSync(join(project, ".codex/config.toml"))).toBe(
      mode === "dry-run",
    );
    expect(result.stdout).toMatch(
      /Kept \.agenthead|Removed \.agenthead|Would remove \.agenthead/,
    );
  },
);
