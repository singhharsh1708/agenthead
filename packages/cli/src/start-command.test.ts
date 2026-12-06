import { executablePath, writeNodeExecutable } from "../../../test/helpers.js";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { Readable } from "node:stream";
import { EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "./cli.js";
import type { Context } from "./context.js";
import { doctorProbes } from "./doctor-probes.js";
import { version } from "./version.js";

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "agenthead-start-")));
  mkdirSync(join(root, "bin"));
  vi.stubEnv("PATH", join(root, "bin"));
  vi.stubEnv("HOME", root);
  vi.stubEnv("USERPROFILE", root);
  vi.stubEnv("CODEX_HOME", join(root, ".codex"));
  vi.stubEnv("CLAUDE_CONFIG_DIR", join(root, ".claude"));
  vi.stubEnv("XDG_CONFIG_HOME", join(root, "config"));
  for (const key of [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "CURSOR_API_KEY",
    "CODEX_API_KEY",
    "OPENAI_API_KEY",
  ])
    vi.stubEnv(key, "");
  for (const name of [
    "agenthead",
    "agenthead-mcp",
    "claude",
    "codex",
    "cursor-agent",
  ])
    writeNodeExecutable(
      executablePath(join(root, "bin", name)),
      "throw new Error('must not run an agent');",
    );
  // Keep real discovery, config parsing, databases and indexing; isolate only
  // subprocess health probes. Packaging smoke tests cover real MCP processes.
  vi.spyOn(doctorProbes, "version").mockResolvedValue(version);
  vi.spyOn(doctorProbes, "handshake").mockResolvedValue("ok");
  vi.spyOn(doctorProbes, "git").mockResolvedValue(true);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
});
function place(file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}
function snapshot(dir = root): Record<string, string> {
  return Object.assign(
    {},
    ...readdirSync(dir, { withFileTypes: true }).map((entry) =>
      entry.isDirectory()
        ? snapshot(join(dir, entry.name))
        : {
            [join(dir, entry.name)]: readFileSync(
              join(dir, entry.name),
            ).toString("hex"),
          },
    ),
  );
}
async function cli(
  args: string[],
  options: {
    tty?: boolean;
    outputTty?: boolean;
    input?: Context["stdin"];
  } = {},
) {
  let stdout = "",
    stderr = "";
  const code = await run(args, {
    cwd: root,
    stdin:
      options.input ??
      Object.assign(Readable.from([]), { isTTY: options.tty ?? false }),
    stdout: {
      isTTY: options.outputTty ?? options.tty ?? false,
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
it.each(["n\n", "\n", "anything\n", "yes", ""])(
  "refuses TTY input %j without any writes",
  async (answer) => {
    const before = snapshot();
    const result = await cli(["start"], {
      tty: true,
      input: Object.assign(Readable.from([Buffer.from(answer)]), {
        isTTY: true,
      }),
    });
    expect(result.code).toBe(0);
    expect(result.stderr).toContain("Apply these changes? (y/N)");
    expect(result.stdout).toContain("Cancelled; no files or backups written");
    expect(snapshot()).toEqual(before);
    expect(doctorProbes.handshake).not.toHaveBeenCalled();
  },
);
it.each(["y\n", "YES\r\n"])(
  "accepts TTY approval %j only after the preview",
  async (answer) => {
    const before = snapshot();
    const input = {
      isTTY: true,
      async *[Symbol.asyncIterator]() {
        expect(snapshot()).toEqual(before);
        yield Buffer.from(answer.slice(0, 1));
        yield Buffer.from(answer.slice(1));
      },
    };
    const result = await cli(["start"], { tty: true, input });
    expect(result.stderr).toBe("Apply these changes? (y/N) ");
    expect([0, 2]).toContain(result.code);
    expect(result.stdout).toContain("Next: restart your coding agent");
    expect(result.stdout).toContain("ok mcp:");
    expect(doctorProbes.handshake).toHaveBeenCalled();
    expect(existsSync(join(root, ".agenthead/agenthead.db"))).toBe(true);
    expect(existsSync(join(root, ".agenthead/graph.db"))).toBe(true);
    for (const file of [".mcp.json", ".codex/config.toml", ".cursor/mcp.json"])
      expect(readFileSync(join(root, file), "utf8")).toContain(
        executablePath(join(root, "bin/agenthead-mcp")).replaceAll(
          "\\",
          "\\\\",
        ),
      );
  },
);
it.each([{ tty: false }, { tty: true, outputTty: false }])(
  "requires --yes for noninteractive streams %j",
  async (options) => {
    const before = snapshot();
    const result = await cli(["start"], options);
    expect(result.code).toBe(2);
    expect(result.stderr).toContain("requires --yes");
    expect(snapshot()).toEqual(before);
    expect(doctorProbes.handshake).not.toHaveBeenCalled();
  },
);
it("lists every client file, backup, database and sidecar in a write-free preview", async () => {
  place(".mcp.json", '{"other":true}\n');
  place(".codex/config.toml", 'model = "example"\n');
  place("AGENTS.md", "Team instructions\n");
  place(".cursor/mcp.json", '{"other":true}\n');
  const before = snapshot();
  const result = await cli(["start", "--dry-run"]);
  expect(result.code).toBe(0);
  // Windows prints native separators; compare with forward slashes.
  const stdout = result.stdout.replaceAll("\\", "/");
  for (const file of [
    ".mcp.json",
    ".mcp.json.bak",
    ".claude/skills/agenthead/SKILL.md",
    ".codex/config.toml",
    ".codex/config.toml.bak",
    "AGENTS.md",
    "AGENTS.md.bak",
    ".cursor/mcp.json",
    ".cursor/mcp.json.bak",
    ".cursor/rules/agenthead.mdc",
  ])
    expect(stdout).toContain(file);
  for (const name of ["agenthead", "graph"])
    for (const suffix of ["", "-wal", "-shm", "-journal"])
      expect(stdout).toContain(`.agenthead/${name}.db${suffix}`);
  for (const command of ["init", "graph index", "doctor"])
    expect(stdout).toContain(`Planned: agenthead ${command}`);
  expect(result.stderr).toBe("");
  expect(snapshot()).toEqual(before);
});
it("runs with explicit --yes without reading stdin and emits JSON preview then completion", async () => {
  const result = await cli(["start", "--yes", "--json"], {
    input: {
      async *[Symbol.asyncIterator]() {
        throw new Error("must not read stdin");
        yield Buffer.from("");
      },
    },
  });
  expect([0, 2]).toContain(result.code);
  expect(result.stderr).toBe("");
  const [preview, complete] = result.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(preview.phase).toBe("preview");
  expect(complete.phase).toBe("complete");
  expect(complete.doctor.summary.fail).toBe(0);
  expect(complete.doctor.fixes.map((fix: { id: string }) => fix.id)).toEqual([
    "store",
    "graph",
  ]);
});
it("stops before writing when MCP is missing or a client cannot be planned", async () => {
  rmSync(executablePath(join(root, "bin/agenthead-mcp")));
  const before = snapshot();
  const missing = await cli(["start", "--yes"]);
  expect(missing.code).toBe(1);
  expect(missing.stderr).toContain(
    "npx -p @agenthead/cli -p @agenthead/mcp agenthead start",
  );
  expect(snapshot()).toEqual(before);
  place(".mcp.json", "{broken");
  const broken = snapshot();
  expect((await cli(["start", "--yes"])).code).toBe(1);
  expect(snapshot()).toEqual(broken);
});
it("requires a new preview if files change during confirmation", async () => {
  const input = {
    isTTY: true,
    async *[Symbol.asyncIterator]() {
      place("AGENTS.md", "new instructions\n");
      yield Buffer.from("y\n");
    },
  };
  const result = await cli(["start"], { tty: true, input });
  expect(result.code).toBe(1);
  expect(result.stderr).toContain("Setup plan changed");
  expect(existsSync(join(root, ".mcp.json"))).toBe(false);
  expect(existsSync(join(root, ".agenthead"))).toBe(false);
});
it("removes npx-pinned setup after clients are uninstalled and preserves original backups", async () => {
  const json = '{"other":true}\n';
  const toml = 'model = "example"\n';
  place(".mcp.json", json);
  place(".cursor/mcp.json", json);
  place(".codex/config.toml", toml);
  place("AGENTS.md", "Team instructions\n");
  expect([0, 2]).toContain((await cli(["start", "--yes"])).code);
  for (const name of ["claude", "codex", "cursor-agent"])
    rmSync(executablePath(join(root, "bin", name)));
  await cli(["setup", "auto", "--remove"]);
  for (const file of [".mcp.json", ".cursor/mcp.json"]) {
    expect(JSON.parse(readFileSync(join(root, file), "utf8"))).toEqual(
      JSON.parse(json),
    );
    expect(readFileSync(join(root, file + ".bak"), "utf8")).toBe(json);
  }
  expect(readFileSync(join(root, ".codex/config.toml"), "utf8")).toBe(toml);
  expect(readFileSync(join(root, ".codex/config.toml.bak"), "utf8")).toBe(toml);
  expect(readFileSync(join(root, "AGENTS.md"), "utf8")).toBe(
    "Team instructions\n",
  );
  expect(readFileSync(join(root, "AGENTS.md.bak"), "utf8")).toBe(
    "Team instructions\n",
  );
  expect(existsSync(join(root, ".claude/skills/agenthead/SKILL.md"))).toBe(
    false,
  );
  expect(existsSync(join(root, ".cursor/rules/agenthead.mdc"))).toBe(false);
});

it("previews and updates an owned MCP cache path when start is repeated", async () => {
  place(".mcp.json", '{"other":true}\n');
  expect([0, 2]).toContain((await cli(["start", "--yes"])).code);
  const nextBin = join(root, "new-cache-bin");
  mkdirSync(nextBin);
  const mcp = executablePath(join(nextBin, "agenthead-mcp"));
  writeNodeExecutable(mcp, "throw new Error('must not run an agent');");
  vi.stubEnv("PATH", [nextBin, join(root, "bin")].join(delimiter));
  const preview = await cli(["start", "--dry-run"]);
  for (const file of [".mcp.json", ".cursor/mcp.json", ".codex/config.toml"])
    expect(preview.stdout).toContain(`${file}: updated`);
  expect([0, 2]).toContain((await cli(["start", "--yes"])).code);
  for (const file of [".mcp.json", ".cursor/mcp.json", ".codex/config.toml"])
    expect(readFileSync(join(root, file), "utf8")).toContain(
      mcp.replaceAll("\\", "\\\\"),
    );
  expect(readFileSync(join(root, ".mcp.json.bak"), "utf8")).toBe(
    '{"other":true}\n',
  );
});

it("does not create SQLite sidecars while previewing or declining an initialized project", async () => {
  new EvidenceStore(root).close();
  const graph = new GraphStore(root);
  await graph.index();
  graph.close();
  const before = snapshot();
  expect((await cli(["start", "--dry-run"])).code).toBe(0);
  expect(snapshot()).toEqual(before);
  const input = Object.assign(Readable.from([Buffer.from("n\n")]), {
    isTTY: true,
  });
  expect((await cli(["start"], { tty: true, input })).code).toBe(0);
  expect(snapshot()).toEqual(before);
});
