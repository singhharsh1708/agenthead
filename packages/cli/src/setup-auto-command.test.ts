import { executablePath, writeNodeExecutable } from "../../../test/helpers.js";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { EvidenceStore } from "@agenthead/core";
import { GraphStore } from "@agenthead/graph";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "./cli.js";
import { doctorProbes } from "./doctor-probes.js";

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "agenthead-auto-")));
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
function installed(...names: string[]) {
  for (const name of names) {
    writeNodeExecutable(
      executablePath(join(root, "bin", name)),
      "throw new Error('must never run an agent');",
    );
  }
}
function snapshot(dir = root): Record<string, string> {
  return Object.assign(
    {},
    // Allow shared-memory coordination and empty WALs, but catch WAL data writes.
    ...readdirSync(dir, { withFileTypes: true })
      .filter(
        (entry) =>
          !/^(agenthead|graph)\.db-shm$/.test(entry.name) &&
          (!/^(agenthead|graph)\.db-wal$/.test(entry.name) ||
            readFileSync(join(dir, entry.name)).length > 0),
      )
      .map((entry) =>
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
async function cli(...args: string[]) {
  let stdout = "",
    stderr = "";
  const code = await run(args, {
    cwd: root,
    stdin: Readable.from([]),
    stdout: {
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
it("plans all detected clients without writing files, backups, stores or graphs", async () => {
  installed("claude", "codex", "cursor-agent");
  place(".mcp.json", '{"other":true}\n');
  place(".mcp.json.bak", "first backup\n");
  const before = snapshot();
  const handshake = vi.spyOn(doctorProbes, "handshake");
  const result = await cli("setup", "auto", "--dry-run", "--json");
  expect(result.code).toBe(0);
  expect(result.stderr).toBe("");
  expect(snapshot()).toEqual(before);
  expect(handshake).not.toHaveBeenCalled();
  const output = JSON.parse(result.stdout);
  expect(output).toMatchObject({ dryRun: true, doctor: null });
  expect(output.plannedCommands).toEqual([
    "agenthead init",
    "agenthead graph index",
    "agenthead doctor",
  ]);
  expect(
    output.clients.map((client: { target: string }) => client.target),
  ).toEqual(["claude-code", "codex", "cursor"]);
  expect(output.clients[0].files[0]).toMatchObject({
    file: ".mcp.json",
    action: "updated",
    backup: ".mcp.json.bak",
  });
});
it.each([
  "healthy",
  "missing store",
  "missing graph",
  "changed",
  "added",
  "removed",
  "parse errors",
  "old store",
])("plans only needed storage commands for %s storage", async (state) => {
  installed("codex");
  new EvidenceStore(root).close();
  place(
    "math.ts",
    state === "parse errors" ? "export const = ;\n" : "export const two = 2;\n",
  );
  const graph = new GraphStore(root);
  try {
    await graph.index();
  } finally {
    graph.close();
  }
  if (state === "missing store") rmSync(join(root, ".agenthead/agenthead.db"));
  if (state === "missing graph") rmSync(join(root, ".agenthead/graph.db"));
  if (state === "changed") place("math.ts", "export const two = 3;\n");
  if (state === "added") place("new.ts", "export const one = 1;\n");
  if (state === "removed") rmSync(join(root, "math.ts"));
  if (state === "old store")
    vi.spyOn(doctorProbes, "store").mockReturnValue({
      schemaVersion: 5,
      expectedSchemaVersion: 6,
      integrity: ["ok"],
    });
  const before = snapshot();
  const handshake = vi.spyOn(doctorProbes, "handshake");
  const needsInit = state === "missing store" || state === "old store";
  const needsIndex = [
    "missing graph",
    "changed",
    "added",
    "removed",
    "parse errors",
  ].includes(state);
  const plannedCommands = [
    ...(needsInit ? ["agenthead init"] : []),
    ...(needsIndex ? ["agenthead graph index"] : []),
    "agenthead doctor",
  ];
  const json = await cli("setup", "auto", "--dry-run", "--json");
  expect(json.code).toBe(0);
  expect(JSON.parse(json.stdout).plannedCommands).toEqual(plannedCommands);
  const text = await cli("setup", "auto", "--dry-run");
  expect(
    text.stdout.split("\n").filter((line) => line.startsWith("Planned:")),
  ).toEqual(plannedCommands.map((command) => `Planned: ${command}`));
  expect(handshake).not.toHaveBeenCalled();
  expect(snapshot()).toEqual(before);
});

it("does not plan to initialize an unreadable store", async () => {
  installed("codex");
  place(".agenthead/agenthead.db", "broken sqlite");
  const before = snapshot();
  const result = await cli("setup", "auto", "--dry-run", "--json");
  expect(JSON.parse(result.stdout).plannedCommands).toEqual([
    "agenthead graph index",
    "agenthead doctor",
  ]);
  expect(snapshot()).toEqual(before);
});

it("honors removal dry runs and leaves original backups intact", async () => {
  await cli("setup", "codex");
  const before = snapshot();
  expect((await cli("setup", "auto", "--remove", "--dry-run")).code).toBe(0);
  const result = await cli("setup", "auto", "--remove", "--dry-run", "--json");
  expect(JSON.parse(result.stdout).plannedCommands).toEqual([]);
  expect(snapshot()).toEqual(before);
});
it("continues planning other clients when one has malformed config", async () => {
  installed("claude", "codex");
  place(".mcp.json", "{bad json");
  const before = snapshot();
  const result = await cli("setup", "auto", "--dry-run", "--json");
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout).clients[1].files).toHaveLength(3);
  expect(snapshot()).toEqual(before);
});
it("initializes and indexes on real auto setup, then removes config even after uninstall", async () => {
  installed("codex");
  place("math.ts", "export const two = 2;\n");
  const result = await cli("setup", "auto", "--json");
  const output = JSON.parse(result.stdout);
  expect(output.doctor.fixes.map((fix: { id: string }) => fix.id)).toEqual([
    "store",
    "graph",
  ]);
  expect(readFileSync(join(root, ".codex/config.toml"), "utf8")).toContain(
    "agenthead-mcp",
  );
  rmSync(executablePath(join(root, "bin/codex")));
  await cli("setup", "auto", "--remove");
  expect(snapshot()).not.toHaveProperty(join(root, ".codex/config.toml"));
});
it("warns on an empty discovery and never writes on a dry run", async () => {
  const before = snapshot();
  const result = await cli("setup", "auto", "--dry-run");
  expect(result.code).toBe(2);
  expect(result.stdout).toContain("No installed clients detected");
  expect(snapshot()).toEqual(before);
});

it("documents dry-run in every setup target's CLI reference entry", () => {
  const docs = readFileSync(
    new URL("../../../docs/cli.md", import.meta.url),
    "utf8",
  );
  const commands = docs
    .split("\n")
    .filter((line) => line.startsWith("agenthead setup "));
  expect(commands).toHaveLength(5);
  for (const command of commands) expect(command).toContain("[--dry-run]");
});

it("ignores the store even when no supported client is installed", async () => {
  await cli("setup", "auto");
  expect(readFileSync(join(root, ".gitignore"), "utf8")).toBe(".agenthead/\n");
});
