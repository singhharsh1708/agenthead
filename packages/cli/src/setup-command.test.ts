import { spawn } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { EvidenceStore } from "@singhharsh1708/cortex-core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { skill } from "./claude-code-skill.js";
import { run } from "./cli.js";

const fixtures = fileURLToPath(
  new URL("../test-fixtures/claude-code/", import.meta.url),
);
const bin = fileURLToPath(new URL("../bin/cortex.js", import.meta.url));
const mcpServerSource = fileURLToPath(
  new URL("../../mcp/src/server.ts", import.meta.url),
);
const awsKey = "AKIA" + "FAKE".repeat(4);

const mcpFile = ".mcp.json";
const settingsFile = join(".claude", "settings.json");
const skillFile = join(".claude", "skills", "cortex", "SKILL.md");

let project: string;

beforeEach(() => {
  project = mkdtempSync(join(tmpdir(), "cortex-setup-"));
});

afterEach(() => {
  rmSync(project, { recursive: true, force: true });
});

/** Run the CLI in-process against the temp project, with `input` as stdin. */
async function cortex(args: string[], input?: string, cwd = project) {
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  const stdin = Object.assign(
    Readable.from(input === undefined ? [] : [Buffer.from(input)]),
    { isTTY: false },
  );
  const code = await run(args, {
    cwd,
    stdin,
    stdout: { write: (chunk) => out.push(Buffer.from(chunk)) },
    stderr: { write: (chunk) => err.push(Buffer.from(chunk)) },
  });
  return {
    code,
    stdout: Buffer.concat(out).toString("utf8"),
    stderr: Buffer.concat(err).toString("utf8"),
  };
}

const path = (file: string) => join(project, file);
const read = (file: string) => readFileSync(path(file), "utf8");
const readJson = (file: string) => JSON.parse(read(file));
const fixture = (name: string) => readFileSync(join(fixtures, name), "utf8");
const fixtureJson = (name: string) => JSON.parse(fixture(name));

function place(file: string, text: string): void {
  mkdirSync(dirname(path(file)), { recursive: true });
  writeFileSync(path(file), text);
}

/** Every file under the project, relative, with its bytes. */
function snapshot(dir = project, prefix = ""): Record<string, string> {
  const files: Record<string, string> = {};
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const name = join(prefix, entry.name);
    if (entry.isDirectory()) {
      Object.assign(files, snapshot(join(dir, entry.name), name));
    } else {
      files[name] = readFileSync(join(dir, entry.name), "utf8");
    }
  }
  return files;
}

const cortexServer = { command: "cortex-mcp", args: ["."] };
const handler = (command: string) => ({
  type: "command",
  command,
  timeout: 30,
});

describe("cortex setup claude-code", () => {
  it("registers cortex-mcp and writes the skill in an empty project", async () => {
    const result = await cortex(["setup", "claude-code"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(readJson(mcpFile)).toEqual({ mcpServers: { cortex: cortexServer } });
    expect(read(skillFile)).toBe(skill);
    // Hooks only with --hooks, and nothing to back up in a new project.
    expect(Object.keys(snapshot()).sort()).toEqual([mcpFile, skillFile].sort());
    expect(result.stdout).toContain(".mcp.json: created");
    expect(result.stdout).toContain("/mcp");
  });

  it("adds the hooks with --hooks", async () => {
    expect((await cortex(["setup", "claude-code", "--hooks"])).code).toBe(0);
    expect(readJson(settingsFile)).toEqual({
      hooks: {
        PostToolUse: [
          { matcher: "Bash", hooks: [handler("cortex hook post-tool")] },
        ],
        PostToolUseFailure: [
          { matcher: "Bash", hooks: [handler("cortex hook post-tool")] },
        ],
        Stop: [{ hooks: [handler("cortex hook stop")] }],
      },
    });
  });

  it("merges into existing files without touching other entries, and backs them up", async () => {
    place(mcpFile, fixture("mcp.json"));
    place(settingsFile, fixture("settings.json"));
    const result = await cortex(["setup", "claude-code", "--hooks", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).files).toEqual([
      { file: mcpFile, action: "updated", backup: mcpFile + ".bak" },
      { file: skillFile, action: "created" },
      { file: settingsFile, action: "updated", backup: settingsFile + ".bak" },
    ]);

    const original = fixtureJson("mcp.json");
    expect(readJson(mcpFile)).toEqual({
      ...original,
      mcpServers: { ...original.mcpServers, cortex: cortexServer },
    });

    const settings = fixtureJson("settings.json");
    const merged = readJson(settingsFile);
    expect(merged).toEqual({
      ...settings,
      hooks: {
        ...settings.hooks,
        PostToolUse: [
          ...settings.hooks.PostToolUse,
          { matcher: "Bash", hooks: [handler("cortex hook post-tool")] },
        ],
        PostToolUseFailure: [
          { matcher: "Bash", hooks: [handler("cortex hook post-tool")] },
        ],
        Stop: [
          ...settings.hooks.Stop,
          { hooks: [handler("cortex hook stop")] },
        ],
      },
    });

    // The backups are the files exactly as they were.
    expect(read(mcpFile + ".bak")).toBe(fixture("mcp.json"));
    expect(read(settingsFile + ".bak")).toBe(fixture("settings.json"));
  });

  it("is idempotent: a second run changes nothing, backups included", async () => {
    place(mcpFile, fixture("mcp.json"));
    place(settingsFile, fixture("settings.json"));
    await cortex(["setup", "claude-code", "--hooks"]);
    const before = snapshot();
    const mtimes = Object.keys(before).map((f) => statSync(path(f)).mtimeMs);

    const again = await cortex(["setup", "claude-code", "--hooks", "--json"]);
    expect(again.code).toBe(0);
    expect(JSON.parse(again.stdout).files).toEqual([
      { file: mcpFile, action: "unchanged" },
      { file: skillFile, action: "unchanged" },
      { file: settingsFile, action: "unchanged" },
    ]);
    expect(snapshot()).toEqual(before);
    expect(Object.keys(before).map((f) => statSync(path(f)).mtimeMs)).toEqual(
      mtimes,
    );
  });

  it("does not rewrite a file whose cortex entries already exist in another layout", async () => {
    const compact = JSON.stringify({ mcpServers: { cortex: cortexServer } });
    place(mcpFile, compact);
    expect((await cortex(["setup", "claude-code"])).code).toBe(0);
    expect(read(mcpFile)).toBe(compact);
    expect(existsSync(path(mcpFile + ".bak"))).toBe(false);
  });

  it("--remove restores the original files", async () => {
    place(mcpFile, fixture("mcp.json"));
    place(settingsFile, fixture("settings.json"));
    await cortex(["setup", "claude-code", "--hooks"]);

    const result = await cortex(["setup", "claude-code", "--remove", "--json"]);
    expect(result.code).toBe(0);
    expect(JSON.parse(result.stdout).files).toEqual([
      { file: mcpFile, action: "updated", backup: mcpFile + ".bak" },
      { file: skillFile, action: "deleted" },
      { file: settingsFile, action: "updated", backup: settingsFile + ".bak" },
    ]);
    expect(readJson(mcpFile)).toEqual(fixtureJson("mcp.json"));
    expect(readJson(settingsFile)).toEqual(fixtureJson("settings.json"));
    expect(read(mcpFile + ".bak")).toBe(fixture("mcp.json"));
    expect(read(settingsFile + ".bak")).toBe(fixture("settings.json"));
    // The emptied skill directories go; .claude stays for settings.json.
    expect(existsSync(path(join(".claude", "skills")))).toBe(false);
  });

  it("reports an existing backup kept when removal writes no new backup", async () => {
    place(mcpFile, fixture("mcp.json"));
    const setup = await cortex(["setup", "claude-code"]);
    expect(setup.stdout).toContain(`original version saved as ${mcpFile}.bak`);
    const result = await cortex(["setup", "claude-code", "--remove"]);
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(`existing backup kept at ${mcpFile}.bak`);
    expect(result.stdout).not.toContain("original version saved");
    expect(read(mcpFile + ".bak")).toBe(fixture("mcp.json"));
  });

  it("--remove after a setup in an empty project leaves nothing behind", async () => {
    await cortex(["setup", "claude-code", "--hooks"]);
    const result = await cortex(["setup", "claude-code", "--remove"]);
    expect(result.code).toBe(0);
    expect(readdirSync(project)).toEqual([]);
  });

  it("--remove is idempotent and takes out hooks even without --hooks", async () => {
    await cortex(["setup", "claude-code", "--hooks"]);
    expect((await cortex(["setup", "claude-code", "--remove"])).code).toBe(0);
    const second = await cortex(["setup", "claude-code", "--remove"]);
    expect(second).toMatchObject({ code: 0, stdout: "Nothing to remove.\n" });
    expect(readdirSync(project)).toEqual([]);
  });

  it("recognizes an extended cortex hook on setup and keeps it on removal", async () => {
    place(
      settingsFile,
      JSON.stringify({
        hooks: {
          Stop: [
            {
              hooks: [
                { type: "command", command: "cortex hook stop --task fix-42" },
              ],
            },
          ],
        },
      }),
    );
    await cortex(["setup", "claude-code", "--hooks"]);
    expect(readJson(settingsFile).hooks.Stop).toHaveLength(1);
    await cortex(["setup", "claude-code", "--remove"]);
    expect(readJson(settingsFile)).toEqual({
      hooks: {
        Stop: [
          {
            hooks: [
              { type: "command", command: "cortex hook stop --task fix-42" },
            ],
          },
        ],
      },
    });
  });

  it("refuses malformed JSON and changes nothing at all", async () => {
    // An unquoted value: Node's message for it quotes the start of the file.
    const broken = `{"KEY": ${awsKey}}`;
    place(mcpFile, broken);
    const result = await cortex(["setup", "claude-code", "--hooks"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(".mcp.json is not valid JSON");
    expect(result.stderr).toContain("nothing was changed");
    expect(result.stderr).not.toContain("AKIA");
    expect(snapshot()).toEqual({ [mcpFile]: broken });
  });

  it("refuses a malformed settings.json before writing any other file", async () => {
    place(mcpFile, fixture("mcp.json"));
    place(settingsFile, "{ // comments are not JSON\n}");
    const before = snapshot();
    for (const args of [["--hooks"], ["--remove"]]) {
      const result = await cortex(["setup", "claude-code", ...args]);
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("settings.json is not valid JSON");
      expect(snapshot()).toEqual(before);
    }
  });

  it.each([
    [mcpFile, "[]", "does not hold a JSON object"],
    [mcpFile, '{"mcpServers": []}', '"mcpServers" is not an object'],
    [settingsFile, '{"hooks": []}', '"hooks" is not an object'],
    [settingsFile, '{"hooks": {"Stop": {}}}', '"hooks.Stop" is not an array'],
  ])("refuses %s holding %s", async (file, text, message) => {
    place(file, text);
    const result = await cortex(["setup", "claude-code", "--hooks"]);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(snapshot()).toEqual({ [file]: text });
  });

  it("refuses to replace another server named cortex, and --remove leaves it", async () => {
    const other = JSON.stringify({
      mcpServers: { cortex: { command: "python", args: ["cortex.py"] } },
    });
    place(mcpFile, other);
    const setup = await cortex(["setup", "claude-code"]);
    expect(setup.code).toBe(1);
    expect(setup.stderr).toContain("does not run cortex-mcp");
    expect(snapshot()).toEqual({ [mcpFile]: other });

    const remove = await cortex(["setup", "claude-code", "--remove"]);
    expect(remove.code).toBe(0);
    expect(remove.stdout).toContain("left as it is");
    expect(read(mcpFile)).toBe(other);
  });

  it("--remove takes out only the exact server setup writes", async () => {
    // Runs cortex-mcp, so setup counts it as set up; but setup did not write it.
    const proxy = JSON.stringify({
      mcpServers: {
        cortex: {
          command: "docker",
          args: ["run", "-e", "TOKEN=abc", "ghcr.io/acme/cortex-mcp:latest"],
        },
      },
    });
    place(mcpFile, proxy);
    expect((await cortex(["setup", "claude-code"])).code).toBe(0);
    expect(read(mcpFile)).toBe(proxy);

    const remove = await cortex(["setup", "claude-code", "--remove"]);
    expect(remove.code).toBe(0);
    expect(remove.stdout).toContain(
      '.mcp.json: left as it is (its "cortex" server is not the one setup writes)',
    );
    expect(read(mcpFile)).toBe(proxy);
  });

  it("--remove backs up a file it deletes unless setup wrote it as it is", async () => {
    const compact = JSON.stringify({ mcpServers: { cortex: cortexServer } });
    place(mcpFile, compact);
    const result = await cortex(["setup", "claude-code", "--remove"]);
    expect(result.stdout).toContain(
      ".mcp.json: deleted; original version saved as .mcp.json.bak",
    );
    expect(existsSync(path(mcpFile))).toBe(false);
    expect(read(mcpFile + ".bak")).toBe(compact);
  });

  it("upgrades the origin/main skill and is then unchanged", async () => {
    const previous = fixture("skill-origin-main.txt");
    place(skillFile, previous);
    const result = await cortex(["setup", "claude-code"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(result.stdout).toContain(`${skillFile}: upgraded`);
    expect(read(skillFile)).toBe(skill);
    expect(read(skillFile + ".bak")).toBe(previous);
    const again = await cortex(["setup", "claude-code", "--json"]);
    expect(JSON.parse(again.stdout).files).toContainEqual({
      file: skillFile,
      action: "unchanged",
    });
  });

  it("removes the origin/main skill without first upgrading it", async () => {
    place(skillFile, fixture("skill-origin-main.txt"));
    const result = await cortex(["setup", "claude-code", "--remove", "--json"]);
    expect(result).toMatchObject({ code: 0, stderr: "" });
    expect(JSON.parse(result.stdout).files).toEqual([
      { file: skillFile, action: "deleted" },
    ]);
    expect(readdirSync(project)).toEqual([]);
  });

  it.each(["current", "origin/main"])(
    "keeps the %s skill with local changes",
    async (version) => {
      const edited =
        (version === "current" ? skill : fixture("skill-origin-main.txt")) +
        "\nProject note.\n";
      place(skillFile, edited);
      const setup = await cortex(["setup", "claude-code"]);
      expect(setup.code).toBe(0);
      expect(setup.stdout).toContain("local changes");
      expect(setup.stdout).toContain("delete it and run again");
      const remove = await cortex(["setup", "claude-code", "--remove"]);
      expect(remove.stdout).toContain("local changes");
      expect(read(skillFile)).toBe(edited);
    },
  );

  it("refuses to write through a symbolic link", async () => {
    const outside = mkdtempSync(join(tmpdir(), "cortex-outside-"));
    try {
      const target = join(outside, "target.json");
      writeFileSync(target, "{}");
      // A link at the file, or a planted one at its backup, would redirect the write.
      for (const link of [mcpFile, mcpFile + ".bak"]) {
        if (link.endsWith(".bak")) place(mcpFile, "{}");
        symlinkSync(target, path(link));
        const result = await cortex(["setup", "claude-code"]);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("symbolic link");
        expect(readFileSync(target, "utf8")).toBe("{}");
        expect(existsSync(path(skillFile))).toBe(false);
        rmSync(path(link));
      }
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("keeps a file's permissions, and gives its backup the same", async () => {
    place(settingsFile, '{"env": {"API_TOKEN": "private"}}');
    chmodSync(path(settingsFile), 0o600);
    await cortex(["setup", "claude-code", "--hooks"]);
    expect(statSync(path(settingsFile)).mode & 0o777).toBe(0o600);
    expect(statSync(path(settingsFile + ".bak")).mode & 0o777).toBe(0o600);
  });

  it("requires one supported target", async () => {
    for (const args of [
      ["setup"],
      ["setup", "unknown"],
      ["setup", "claude-code", "x"],
    ]) {
      expect((await cortex(args)).code).toBe(2);
    }
    expect(readdirSync(project)).toEqual([]);
  });
});

describe("setup output guidance", () => {
  it.each([
    ["claude-code", skillFile],
    ["codex", "AGENTS.md"],
    ["cursor", ".cursor/rules/cortex.mdc"],
  ])("writes output-saving instructions for %s", async (target, file) => {
    expect((await cortex(["setup", target])).code).toBe(0);
    const text = read(file).replace(/\s+/g, " ");
    expect(text).toContain(
      "Edit files with small targeted replacements rather than rewriting whole files.",
    );
    expect(text).toContain(
      "Run the project's required checks after editing and record the results. Stop",
    );
    expect(text).toContain(
      "once those checks pass, the requested work is complete and `ledger_status` says verified.",
    );
    expect(text).toContain("No closing summary unless asked.");
    expect(text).toContain(
      "Recover omitted or compressed context only when needed for the task.",
    );
    expect(text).toContain("`includeEditContext: true`");
    expect(text).toContain(
      "source files with exact recorded line ranges as likely edit locations.",
    );
    expect(text).toContain(
      "Follow the router's `outputStyle` returned by `pack`: `concise` for `question`, `bug_fix`, `feature` and `refactor`; `detailed` for `security_review`, `architecture` and `learning`.",
    );
    expect(text).not.toContain("`normal`");
    if (target !== "claude-code") {
      expect(text).not.toContain("mcp__cortex__");
      expect(text).not.toContain("Cortex stop hook");
      expect(text).toContain("this integration installs no hooks.");
    }
  });
});

describe("the skill", () => {
  const tools = [
    ...readFileSync(mcpServerSource, "utf8").matchAll(
      /registerTool\(\s*"([a-z_]+)"/g,
    ),
  ].map((match) => match[1]!);

  it("names every cortex-mcp tool, and no other", () => {
    expect(tools.length).toBeGreaterThanOrEqual(17);
    for (const tool of tools) expect(skill).toContain(`\`${tool}\``);
    const named = [...skill.matchAll(/`([a-z]+_[a-z_]+|[a-z]+)`/g)].map(
      (match) => match[1]!,
    );
    const known = new Set([
      ...tools,
      "change",
      "check",
      "claim",
      "check_ids",
      "links",
      "question",
      "bug_fix",
      "feature",
      "refactor",
      "security_review",
      "architecture",
      "learning",
      "concise",
      "detailed",
    ]);
    expect(named.filter((name) => !known.has(name))).toEqual([]);
  });

  it("has the frontmatter Claude Code reads", () => {
    const front = /^---\nname: cortex\ndescription: (.+)\n---\n/.exec(skill);
    expect(front).not.toBeNull();
    expect(front![1]!.length).toBeLessThanOrEqual(1024);
  });
});

describe("the built binary", () => {
  function spawnBin(args: string[], input: string, env: NodeJS.ProcessEnv) {
    return new Promise<{ code: number | null; stdout: string; stderr: string }>(
      (resolve, reject) => {
        const child = spawn(process.execPath, [bin, ...args], {
          cwd: project,
          env: { PATH: dirname(process.execPath), ...env },
        });
        let stdout = "";
        let stderr = "";
        child.stdout.on("data", (chunk) => (stdout += chunk));
        child.stderr.on("data", (chunk) => (stderr += chunk));
        child.on("error", reject);
        child.on("close", (code) => resolve({ code, stdout, stderr }));
        child.stdin.end(input);
      },
    );
  }

  it("runs setup and both hooks as Claude Code would", async () => {
    copyFileSync(join(fixtures, "mcp.json"), path(mcpFile));
    expect(
      (await spawnBin(["setup", "claude-code", "--hooks"], "", {})).code,
    ).toBe(0);
    new EvidenceStore(project).close();

    const post = await spawnBin(
      ["hook", "post-tool"],
      fixture("hooks/post-tool-use-bash.json"),
      {},
    );
    expect(post).toEqual({ code: 0, stdout: "", stderr: "" });

    const stop = await spawnBin(["hook", "stop"], fixture("hooks/stop.json"), {
      CORTEX_TASK: "fix-42",
    });
    expect(stop.code).toBe(0);
    expect(JSON.parse(stop.stdout).decision).toBe("block");

    expect(
      (await spawnBin(["setup", "claude-code", "--remove"], "", {})).code,
    ).toBe(0);
    expect(readJson(mcpFile)).toEqual(fixtureJson("mcp.json"));
  });
});
