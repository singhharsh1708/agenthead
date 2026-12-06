import { symlinkSync } from "../../../test/helpers.js";
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { run } from "./cli.js";
import { agentsSnippet, cursorRule } from "./setup-instructions.js";
import { codexConfig } from "./setup-toml.js";

const fixtures = fileURLToPath(new URL("../test-fixtures/", import.meta.url));
let project: string;
beforeEach(() => {
  project = realpathSync.native(
    mkdtempSync(join(tmpdir(), "agenthead-clients-")),
  );
});
afterEach(() => {
  rmSync(project, { recursive: true, force: true, maxRetries: 10 });
});
const read = (file: string) => readFileSync(join(project, file), "utf8");
const fixture = (file: string) => readFileSync(join(fixtures, file), "utf8");
function place(file: string, text: string): void {
  mkdirSync(dirname(join(project, file)), { recursive: true });
  writeFileSync(join(project, file), text);
}
function snapshot(dir = project, prefix = ""): Record<string, string> {
  return Object.assign(
    {},
    ...readdirSync(dir, { withFileTypes: true }).map((entry) => {
      const name = [prefix, entry.name].filter(Boolean).join("/");
      return entry.isDirectory()
        ? snapshot(join(dir, entry.name), name)
        : { [name]: readFileSync(join(dir, entry.name), "utf8") };
    }),
  );
}
async function agenthead(args: string[], cwd = project) {
  let stdout = "",
    stderr = "";
  const code = await run(args, {
    cwd,
    stdin: Readable.from([]),
    stdout: {
      write: (chunk) => {
        stdout += chunk;
      },
    },
    stderr: {
      write: (chunk) => {
        stderr += chunk;
      },
    },
  });
  return { code, stdout, stderr };
}
const clients = [
  {
    target: "codex",
    config: ".codex/config.toml",
    instructions: "AGENTS.md",
    original: "codex/config.toml",
    previous: "codex/agents-origin-main.txt",
    text: agentsSnippet,
  },
  {
    target: "cursor",
    config: ".cursor/mcp.json",
    instructions: ".cursor/rules/agenthead.mdc",
    original: "cursor/mcp.json",
    previous: "cursor/agenthead-origin-main.txt",
    text: cursorRule,
  },
];

for (const client of clients)
  describe(`agenthead setup ${client.target}`, () => {
    const setup = (...args: string[]) =>
      agenthead(["setup", client.target, ...args]);
    const modes =
      client.target === "codex"
        ? [[], ["--remove"], ["--force"], ["--remove", "--force"]]
        : [[], ["--remove"]];
    it("creates project configuration and instructions, pinned to the project root", async () => {
      const result = await setup("--json");
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(result.stdout).files).toEqual([
        { file: client.config, action: "created" },
        { file: client.instructions, action: "created" },
        { file: ".gitignore", action: "created" },
      ]);
      expect(read(client.config)).toContain("agenthead-mcp");
      expect(read(client.config)).toContain(
        client.target === "cursor"
          ? "${workspaceFolder}"
          : JSON.stringify(project).slice(1, -1),
      );
      expect(read(client.instructions)).toBe(client.text);
      expect(Object.keys(snapshot()).sort()).toEqual(
        [client.config, client.instructions, ".gitignore"].sort(),
      );
    });
    it("merges fixture config, keeps other settings, and backs up with the same permissions", async () => {
      const original = fixture(client.original);
      place(client.config, original);
      chmodSync(join(project, client.config), 0o600);
      const mode = statSync(join(project, client.config)).mode & 0o777;
      if (client.target === "codex")
        place(client.instructions, fixture("codex/AGENTS.md"));
      else place(".cursor/rules/team.mdc", fixture("cursor/local.mdc"));
      expect((await setup()).code).toBe(0);
      expect(read(client.config + ".bak")).toBe(original);
      expect(statSync(join(project, client.config)).mode & 0o777).toBe(mode);
      expect(statSync(join(project, client.config + ".bak")).mode & 0o777).toBe(
        mode,
      );
      if (client.target === "codex") {
        expect(read(client.config)).toBe(
          original +
            "\n" +
            `[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\nargs = [${JSON.stringify(project)}]\n`,
        );
        expect(read(client.instructions)).toBe(
          fixture("codex/AGENTS.md") + "\n" + agentsSnippet,
        );
        expect(read(client.instructions + ".bak")).toBe(
          fixture("codex/AGENTS.md"),
        );
      } else {
        const config = JSON.parse(original);
        expect(JSON.parse(read(client.config))).toEqual({
          ...config,
          mcpServers: {
            ...config.mcpServers,
            agenthead: {
              command: "agenthead-mcp",
              args: ["${workspaceFolder}"],
            },
          },
        });
        expect(read(".cursor/rules/team.mdc")).toBe(
          fixture("cursor/local.mdc"),
        );
      }
    });
    it("is idempotent including bytes, backups and modification times", async () => {
      place(client.config, fixture(client.original));
      await setup();
      const before = snapshot();
      const mtimes = Object.keys(before).map(
        (f) => statSync(join(project, f)).mtimeMs,
      );
      const again = await setup("--json");
      expect(again.code).toBe(0);
      expect(
        JSON.parse(again.stdout).files.every(
          (f: { action: string }) => f.action === "unchanged",
        ),
      ).toBe(true);
      expect(snapshot()).toEqual(before);
      expect(
        Object.keys(before).map((f) => statSync(join(project, f)).mtimeMs),
      ).toEqual(mtimes);
    });
    it("handles a copied checkout without silently accepting another project's store", async () => {
      await setup();
      const original = snapshot();
      const copy = realpathSync.native(
        mkdtempSync(join(tmpdir(), "agenthead-copy-")),
      );
      try {
        cpSync(project, copy, { recursive: true });
        const result = await agenthead(
          ["setup", client.target, "--json"],
          copy,
        );
        expect(result).toMatchObject({ code: 0, stderr: "" });
        const configResult = JSON.parse(result.stdout).files[0];
        expect(configResult).toMatchObject({
          file: client.config,
          action: client.target === "codex" ? "kept" : "unchanged",
        });
        expect(snapshot(copy)).toEqual(original);
        if (client.target === "codex") {
          expect(configResult.note).toContain(
            `points at another directory (${project})`,
          );
          expect(configResult.note).toContain("risk:");
          expect(configResult.note).toContain("agenthead setup codex --force");
          const again = await agenthead(["setup", "codex"], copy);
          expect(again.stdout).toContain(
            `kept: points at another directory (${project})`,
          );
        } else {
          expect(
            JSON.parse(read(client.config)).mcpServers.agenthead.args,
          ).toEqual(["${workspaceFolder}"]);
        }
        const removed = await agenthead(
          ["setup", client.target, "--remove"],
          copy,
        );
        expect(removed.code).toBe(0);
        if (client.target === "codex") {
          expect(removed.stdout).toContain(
            `kept: points at another directory (${project})`,
          );
          expect(removed.stdout).toContain(
            "agenthead setup codex --remove --force",
          );
          expect(readFileSync(join(copy, client.config), "utf8")).toBe(
            original[client.config],
          );
        } else {
          expect(readdirSync(copy)).toEqual([".gitignore"]);
        }
        expect(snapshot()).toEqual(original);
      } finally {
        rmSync(copy, { recursive: true, force: true, maxRetries: 10 });
      }
    });
    it("removes its entries, restores fixture settings and leaves unrelated rules", async () => {
      const original = fixture(client.original);
      place(client.config, original);
      if (client.target === "codex")
        place(client.instructions, fixture("codex/AGENTS.md"));
      else place(".cursor/rules/team.mdc", fixture("cursor/local.mdc"));
      await setup();
      expect((await setup("--remove")).code).toBe(0);
      expect(read(client.config + ".bak")).toBe(original);
      if (client.target === "codex") {
        expect(read(client.config)).toBe(original);
        expect(read(client.instructions)).toBe(fixture("codex/AGENTS.md"));
      } else {
        expect(JSON.parse(read(client.config))).toEqual(JSON.parse(original));
        expect(existsSync(join(project, client.instructions))).toBe(false);
        expect(read(".cursor/rules/team.mdc")).toBe(
          fixture("cursor/local.mdc"),
        );
      }
      const before = snapshot();
      expect((await setup("--remove")).code).toBe(0);
      expect(snapshot()).toEqual(before);
    });
    it("leaves an empty project empty after removal and repeated removal", async () => {
      await setup();
      expect((await setup("--remove")).code).toBe(0);
      expect(readdirSync(project)).toEqual([".gitignore"]);
      expect(await setup("--remove")).toEqual({
        code: 0,
        stderr: "",
        stdout: "Nothing to remove.\n",
      });
    });
    it("upgrades origin/main instructions and is then unchanged", async () => {
      const previous = fixture(client.previous);
      place(client.instructions, previous);
      const result = await setup("--json");
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(result.stdout).files).toContainEqual({
        file: client.instructions,
        action: "upgraded",
        backup: client.instructions + ".bak",
      });
      expect(read(client.instructions)).toBe(client.text);
      expect(read(client.instructions + ".bak")).toBe(previous);
      const again = await setup("--json");
      expect(JSON.parse(again.stdout).files).toContainEqual({
        file: client.instructions,
        action: "unchanged",
      });
    });
    it("removes origin/main instructions without first upgrading them", async () => {
      place(client.instructions, fixture(client.previous));
      const result = await setup("--remove", "--json");
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(result.stdout).files).toEqual([
        { file: client.instructions, action: "deleted" },
      ]);
      expect(readdirSync(project)).toEqual([]);
    });
    it.each(["current", "origin/main"])(
      "keeps edited %s instructions on setup and removal",
      async (version) => {
        await setup();
        place(
          client.instructions,
          (version === "current"
            ? client.text
            : fixture(client.previous)
          ).replace("# AgentHead", "# AgentHead (team changes)"),
        );
        const edited = read(client.instructions);
        const result = await setup();
        expect(result.stdout).toContain("local changes");
        expect(result.stdout).toContain(
          client.target === "codex"
            ? "delete the block and run again"
            : "delete it and run again",
        );
        const removal = await setup("--remove");
        expect(removal.stdout).toContain("local changes");
        expect(removal.stdout).not.toContain("run again to replace it");
        if (client.target === "codex")
          expect(removal.stdout).toContain(
            "delete the block manually to remove it",
          );
        expect(read(client.instructions)).toBe(edited);
      },
    );
    it("refuses malformed config without creating instructions or backups", async () => {
      const broken =
        client.target === "codex"
          ? fixture("codex/malformed.toml")
          : '{"mcpServers":';
      place(client.config, broken);
      for (const args of modes) {
        const result = await setup(...args);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("nothing was changed");
        expect(snapshot()).toEqual({ [client.config]: broken });
      }
    });
    it("keeps a customized server and reports it on removal", async () => {
      const custom =
        client.target === "codex"
          ? fixture("codex/custom.toml")
          : JSON.stringify({
              mcpServers: {
                agenthead: {
                  command: "agenthead-mcp",
                  args: [project],
                  env: { AGENTHEAD_LSP: "on" },
                },
              },
            });
      place(client.config, custom);
      expect((await setup()).code).toBe(0);
      expect(read(client.config)).toBe(custom);
      expect((await setup("--remove")).stdout).toContain(
        client.target === "codex"
          ? "points at another directory (/work/another-project)"
          : "not the one setup writes",
      );
      expect(read(client.config)).toBe(custom);
      expect(existsSync(join(project, client.config + ".bak"))).toBe(false);
    });
    it("refuses a conflicting server before writing any other file", async () => {
      const custom =
        client.target === "codex"
          ? '[mcp_servers.agenthead]\ncommand = "other"\n'
          : '{"mcpServers":{"agenthead":{"command":"other"}}}';
      place(client.config, custom);
      expect((await setup()).code).toBe(1);
      expect(snapshot()).toEqual({ [client.config]: custom });
      expect((await setup("--remove")).code).toBe(0);
      expect(read(client.config)).toBe(custom);
    });
    it.each([
      "config",
      "instructions",
      "config-backup",
      "instructions-backup",
      "parent",
    ])(
      "refuses a symlink at %s before any writes, on setup and removal",
      async (kind) => {
        const outside = mkdtempSync(join(tmpdir(), "agenthead-link-"));
        try {
          const target = join(outside, "file");
          writeFileSync(target, "unchanged");
          const link =
            kind === "config"
              ? client.config
              : kind === "instructions"
                ? client.instructions
                : kind === "config-backup"
                  ? client.config + ".bak"
                  : kind === "instructions-backup"
                    ? client.instructions + ".bak"
                    : dirname(client.config);
          mkdirSync(dirname(join(project, link)), { recursive: true });
          symlinkSync(
            kind === "parent" ? outside : target,
            join(project, link),
          );
          for (const args of modes) {
            const result = await setup(...args);
            expect(result.code).toBe(1);
            expect(result.stderr).toContain("symbolic link");
            expect(readdirSync(outside)).toEqual(["file"]);
            expect(readFileSync(target, "utf8")).toBe("unchanged");
            if (kind !== "config" && kind !== "parent")
              expect(existsSync(join(project, client.config))).toBe(false);
          }
        } finally {
          rmSync(outside, { recursive: true, force: true, maxRetries: 10 });
        }
      },
    );
    it("preflights a non-file backup before writing the config", async () => {
      mkdirSync(join(project, client.instructions + ".bak"), {
        recursive: true,
      });
      const result = await setup();
      expect(result.code).toBe(1);
      expect(result.stderr).toContain("not a regular file");
      expect(existsSync(join(project, client.config))).toBe(false);
    });
  });

describe("Codex --force", () => {
  it.each(["rewrite", "remove"])(
    "can %s a copied config without changing the original checkout",
    async (action) => {
      place(".codex/config.toml", fixture("codex/config.toml"));
      await agenthead(["setup", "codex"]);
      const original = snapshot();
      const copy = realpathSync.native(
        mkdtempSync(join(tmpdir(), "agenthead-copy-")),
      );
      try {
        cpSync(project, copy, { recursive: true });
        chmodSync(join(copy, ".codex/config.toml"), 0o600);
        const mode = statSync(join(copy, ".codex/config.toml")).mode & 0o777;
        const backupMode =
          statSync(join(copy, ".codex/config.toml.bak")).mode & 0o777;
        const args = ["setup", "codex", "--force", "--json"];
        if (action === "remove") args.push("--remove");
        const result = await agenthead(args, copy);
        expect(result).toMatchObject({ code: 0, stderr: "" });
        expect(JSON.parse(result.stdout).files[0]).toMatchObject({
          file: ".codex/config.toml",
          action: "updated",
          backup: ".codex/config.toml.bak",
        });
        expect(readFileSync(join(copy, ".codex/config.toml.bak"), "utf8")).toBe(
          original[".codex/config.toml.bak"],
        );
        expect(statSync(join(copy, ".codex/config.toml")).mode & 0o777).toBe(
          mode,
        );
        expect(
          statSync(join(copy, ".codex/config.toml.bak")).mode & 0o777,
        ).toBe(backupMode);
        const config = readFileSync(join(copy, ".codex/config.toml"), "utf8");
        if (action === "rewrite") {
          expect(config).toContain(`args = [${JSON.stringify(copy)}]`);
          expect(config).not.toContain(project);
          const again = await agenthead(["setup", "codex", "--json"], copy);
          expect(JSON.parse(again.stdout).files[0].action).toBe("unchanged");
        } else {
          expect(config).toBe(fixture("codex/config.toml") + "\n");
          expect(existsSync(join(copy, "AGENTS.md"))).toBe(false);
        }
        const before = snapshot(copy);
        expect((await agenthead(args, copy)).code).toBe(0);
        expect(snapshot(copy)).toEqual(before);
        expect(snapshot()).toEqual(original);
      } finally {
        rmSync(copy, { recursive: true, force: true, maxRetries: 10 });
      }
    },
  );
  it("rewrites only the launch command and args, retaining customized settings", async () => {
    const custom = fixture("codex/custom.toml");
    place(".codex/config.toml", custom);
    expect((await agenthead(["setup", "codex", "--force"])).code).toBe(0);
    expect(read(".codex/config.toml")).toBe(
      custom.replace(
        'args = ["/work/another-project"]',
        `args = [${JSON.stringify(project)}]`,
      ),
    );
    expect(read(".codex/config.toml.bak")).toBe(custom);
    expect((await agenthead(["setup", "codex", "--remove"])).stdout).toContain(
      "not the one setup writes",
    );
    expect(
      (await agenthead(["setup", "codex", "--remove", "--force"])).code,
    ).toBe(0);
    expect(existsSync(join(project, ".codex/config.toml"))).toBe(false);
  });
  it("does not overwrite or remove a conflicting server even with --force", async () => {
    const custom = '[mcp_servers.agenthead]\ncommand = "other"\n';
    place(".codex/config.toml", custom);
    expect((await agenthead(["setup", "codex", "--force"])).code).toBe(1);
    expect(snapshot()).toEqual({ ".codex/config.toml": custom });
    expect(
      (await agenthead(["setup", "codex", "--remove", "--force"])).code,
    ).toBe(0);
    expect(snapshot()).toEqual({ ".codex/config.toml": custom });
  });
  it.each(["claude-code", "cursor", "generic"])(
    "refuses --force for %s",
    async (target) => {
      expect((await agenthead(["setup", target, "--force"])).code).toBe(2);
      expect(readdirSync(project)).toEqual([]);
    },
  );
});

describe("Codex instruction merging", () => {
  it.each(["# Team", "# Team\n", "# Team\r\n"])(
    "upgrades and removes an origin/main block while preserving surrounding text: %j",
    async (prefix) => {
      const previous = fixture("codex/agents-origin-main.txt");
      const suffix = "\n# Later notes\n";
      const before = prefix + "\n" + previous + suffix;
      place("AGENTS.md", before);
      const result = await agenthead(["setup", "codex"]);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(result.stdout).toContain("AGENTS.md: upgraded");
      expect(read("AGENTS.md")).toBe(prefix + "\n" + agentsSnippet + suffix);
      expect(read("AGENTS.md.bak")).toBe(before);
      // Remove the earlier block directly too, without going through an upgrade.
      place("AGENTS.md", before);
      expect((await agenthead(["setup", "codex", "--remove"])).code).toBe(0);
      expect(read("AGENTS.md")).toBe(prefix + suffix);
      expect(read("AGENTS.md.bak")).toBe(before);
    },
  );
  it.each(["", "# Team", "# Team\n", "# Team\r\n"])(
    "round trips existing instructions %j exactly",
    async (text) => {
      place("AGENTS.md", text);
      await agenthead(["setup", "codex"]);
      await agenthead(["setup", "codex", "--remove"]);
      if (text) expect(read("AGENTS.md")).toBe(text);
      else expect(existsSync(join(project, "AGENTS.md"))).toBe(false);
    },
  );
  it.each(["# Team", "# Team\n"])(
    "keeps lines separate when notes follow the block: %j",
    async (text) => {
      place("AGENTS.md", text);
      await agenthead(["setup", "codex"]);
      place("AGENTS.md", read("AGENTS.md") + "# Later notes\n");
      await agenthead(["setup", "codex", "--remove"]);
      expect(read("AGENTS.md")).toBe(
        text + (text.endsWith("\n") ? "" : "\n") + "# Later notes\n",
      );
    },
  );
  it("preserves instructions appended after the AgentHead block", async () => {
    place("AGENTS.md", "# Team\n");
    await agenthead(["setup", "codex"]);
    place("AGENTS.md", read("AGENTS.md") + "\n# Later notes\n");
    await agenthead(["setup", "codex", "--remove"]);
    expect(read("AGENTS.md")).toBe("# Team\n\n# Later notes\n");
  });
  it.each([
    "<!-- agenthead:start -->\n",
    "<!-- agenthead:end -->\n",
    "<!-- agenthead:end -->\n<!-- agenthead:start -->\n",
    agentsSnippet + agentsSnippet,
    "inline <!-- agenthead:start -->\n<!-- agenthead:end -->\n",
  ])("refuses ambiguous markers without changing config: %j", async (text) => {
    place("AGENTS.md", text);
    for (const args of [[], ["--remove"]]) {
      const result = await agenthead(["setup", "codex", ...args]);
      expect(result.code).toBe(1);
      expect(snapshot()).toEqual({ "AGENTS.md": text });
    }
  });
});

describe("minimal Codex TOML merge", () => {
  it.each([
    "",
    "args = []\n",
    'args = ["."]\n',
    'args = ["/other", "extra"]\n',
    'args = "other"\n',
  ])(
    "reports every non-matching args value and allows an explicit rewrite: %j",
    (args) => {
      const before =
        '[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\n' + args;
      for (const remove of [false, true]) {
        expect(codexConfig(before, project, remove)).toMatchObject({
          leave: "kept",
          note: expect.stringContaining("risk:"),
        });
        expect(codexConfig(before, project, remove)).toMatchObject({
          note: expect.stringContaining("--force"),
        });
      }
      const rewritten = codexConfig(before, project, false, true);
      if (!rewritten || !("write" in rewritten))
        throw new Error("missing write");
      expect(codexConfig(rewritten.write, project, false)).toEqual({
        leave: "unchanged",
      });
      expect(codexConfig(before, project, true, true)).toMatchObject({
        write: undefined,
      });
    },
  );
  it("force rewrites a wrapper and removes child tables while retaining unrelated bytes", () => {
    const prefix = "# team\r\n[features]\r\nflag = true\r\n";
    const suffix = '[mcp_servers.docs]\r\ncommand = "docs"\r\n';
    const before =
      prefix +
      '["mcp_servers"."agenthead"] # ours\r\ncommand = "npx"\r\nargs = ["agenthead-mcp", "/other"]\r\nstartup_timeout_sec = 30\r\n[mcp_servers.agenthead.env]\r\nMODE = "local"\r\n' +
      suffix;
    const rewritten = codexConfig(before, project, false, true);
    expect(rewritten).toMatchObject({
      write: before
        .replace('command = "npx"', 'command = "agenthead-mcp"')
        .replace(
          'args = ["agenthead-mcp", "/other"]',
          `args = [${JSON.stringify(project)}]`,
        ),
    });
    expect(codexConfig(before, project, true, true)).toMatchObject({
      write: prefix + suffix,
    });
    // Handle a missing args key even when the last assignment has no newline.
    const missing = codexConfig(
      '[mcp_servers.agenthead]\ncommand = "agenthead-mcp"',
      project,
      false,
      true,
    );
    if (!missing || !("write" in missing)) throw new Error("missing write");
    expect(codexConfig(missing.write, project, false)).toEqual({
      leave: "unchanged",
    });
  });
  it.each([
    "",
    "# comment",
    "# comment\r\n",
    'model = "a # [not a table]"',
    String.raw`model = "a\"b"` + "\n",
    "model = 'a\\b'\n",
    "n = -1_000\nf = +1.2e-3\n",
    '[projects."/work/team.repo"]\ntrust_level = "trusted"\n',
    '[mcp_servers.docs]\nargs = ["one", [true, 0],]\n',
    '"model" = "unicode \\u0041 \\U0001f680" # comment\n',
    "[mcp_servers]\n[mcp_servers.docs]\ncommand = 'docs'\n",
  ])("adds and removes without altering the existing bytes: %j", (before) => {
    const added = codexConfig(before, project, false);
    expect(added && "write" in added).toBe(true);
    if (!added || !("write" in added)) throw new Error("missing write");
    expect(codexConfig(added.write, project, false)).toEqual({
      leave: "unchanged",
    });
    const removed = codexConfig(added.write, project, true);
    expect(removed).toMatchObject({ write: before || undefined });
  });
  it.each([
    'model = "unterminated',
    'model = "bad\\q"',
    'model = "bad\\/"',
    'model = "bad\\uD800"',
    'model = "bad\\U00110000"',
    'model = "a" garbage',
    'model = "a"\nmodel = "b"',
    '"model" = "a"\nmodel = "b"',
    '[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\n["mcp_servers"."agenthead"]\n',
    '[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\n["mcp_servers"."agenth\\u0065ad"]\n',
    '[mcp_servers]\nagenthead = "other"',
    'mcp_servers = "other"',
    "mcp_servers = {}",
    'mcp_servers.agenthead.command = "other"',
    '[mcp_servers.agenthead.env]\nA = "b"',
    '[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\ncommand = "other"',
    '[mcp_servers.docs]\ncommand = "docs"\n[mcp_servers.docs]\n',
    '[mcp_servers.docs]\ncommand = "docs"\n[mcp_servers.docs.command]\n',
    '[mcp_servers.docs]\n[mcp_servers]\ndocs = "other"',
    "[[mcp_servers.agenthead]]",
    "[mcp_servers.agenthead",
    "[mcp_servers..agenthead]",
    "[mcp_servers.agenthead] trailing",
    'model = """multiline\nvalue"""',
    'args = [\n"one",\n]',
    'args = ["one" "two"]',
    'args = ["one",,]',
    'args = ["one",',
    "enabled = yes",
    "n = 01",
    "n = 1__0",
    "n = 1e999",
    'value = { a = "b" }',
    "value = null",
    "value =",
    "not an assignment",
    "# bad\0comment",
    '\ufeffmodel = "a"',
  ])(
    "refuses ambiguous or unsupported syntax without quoting it: %j",
    async (text) => {
      place(".codex/config.toml", text);
      for (const args of [[], ["--remove"]]) {
        const result = await agenthead(["setup", "codex", ...args]);
        expect(result.code).toBe(1);
        expect(result.stderr).toContain("nothing was changed");
        expect(snapshot()).toEqual({ ".codex/config.toml": text });
      }
    },
  );
  it("does not echo secrets on parse errors", async () => {
    const secret = "AKIA" + "FAKE".repeat(4);
    place(".codex/config.toml", `token = ${secret}`);
    const result = await agenthead(["setup", "codex", "--json"]);
    expect(result.code).toBe(1);
    expect(JSON.parse(result.stderr).error).not.toContain(secret);
  });
  it("recognizes quoted table aliases, preserves comments and a following table on removal", () => {
    const before = `# team\n[ 'mcp_servers' . "agenth\\u0065ad" ] # ours\ncommand = 'agenthead-mcp'\n# inside\nargs = [${JSON.stringify(project)},] # root\n\n[features]\nflag = true\n`;
    expect(codexConfig(before, project, false)).toEqual({ leave: "unchanged" });
    expect(codexConfig(before, project, true)).toMatchObject({
      write: "# team\n# inside\n\n[features]\nflag = true\n",
    });
  });
  it("keeps a customized child table instead of deleting its parent", () => {
    const before = `[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\nargs = [${JSON.stringify(project)}]\n[mcp_servers.agenthead.env]\nMODE = "local"\n`;
    expect(codexConfig(before, project, false)).toEqual({ leave: "unchanged" });
    expect(codexConfig(before, project, true)).toMatchObject({ leave: "kept" });
  });
  it("escapes project paths as TOML strings", () => {
    const root = '/work/a "quoted" path\\with\ttabs 🚀';
    const added = codexConfig(undefined, root, false);
    if (!added || !("write" in added)) throw new Error("missing write");
    expect(codexConfig(added.write, root, false)).toEqual({
      leave: "unchanged",
    });
    expect(codexConfig(added.write, root, true)).toMatchObject({
      write: undefined,
    });
  });
});

describe("Cursor config validation", () => {
  it.each([
    "[]",
    '{"mcpServers":[]}',
    '{"mcpServers":null}',
    "{ // comment\n}",
  ])("refuses %s on setup and removal", async (text) => {
    place(".cursor/mcp.json", text);
    for (const args of [[], ["--remove"]]) {
      expect((await agenthead(["setup", "cursor", ...args])).code).toBe(1);
      expect(snapshot()).toEqual({ ".cursor/mcp.json": text });
    }
  });
});

describe("generic MCP config", () => {
  it.each([{ args: [] }, { args: ["--json"] }])(
    "prints pasteable JSON without writing files: %j",
    async ({ args }) => {
      const result = await agenthead(["setup", "generic", ...args]);
      expect(result).toMatchObject({ code: 0, stderr: "" });
      expect(JSON.parse(result.stdout)).toEqual({
        mcpServers: {
          agenthead: { command: "agenthead-mcp", args: [project] },
        },
      });
      expect(await agenthead(["setup", "generic", ...args])).toEqual(result);
      expect(readdirSync(project)).toEqual([]);
    },
  );
  it("--remove is a repeatable no-op", async () => {
    const result = await agenthead(["setup", "generic", "--remove"]);
    expect(result).toEqual({
      code: 0,
      stderr: "",
      stdout: "Nothing to remove.\n",
    });
    expect(await agenthead(["setup", "generic", "--remove"])).toEqual(result);
    expect(readdirSync(project)).toEqual([]);
  });
  it.each(["codex", "cursor", "generic"])(
    "refuses --hooks for %s",
    async (target) => {
      expect((await agenthead(["setup", target, "--hooks"])).code).toBe(2);
      expect(readdirSync(project)).toEqual([]);
    },
  );
});
