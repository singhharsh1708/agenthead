import {
  chmodSync,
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
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { run } from "./cli.js";
import { doctorProbes } from "./doctor-probes.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenthead-auto-")));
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
  rmSync(root, { recursive: true, force: true });
});
function place(file: string, text: string) {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
}
function installed(...names: string[]) {
  for (const name of names) {
    place(
      `bin/${name}`,
      `#!${process.execPath}\nthrow new Error('must never run an agent');\n`,
    );
    chmodSync(join(root, "bin", name), 0o755);
  }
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
  expect(
    output.clients.map((client: { target: string }) => client.target),
  ).toEqual(["claude-code", "codex", "cursor"]);
  expect(output.clients[0].files[0]).toMatchObject({
    file: ".mcp.json",
    action: "updated",
    backup: ".mcp.json.bak",
  });
});
it("honors removal dry runs and leaves original backups intact", async () => {
  await cli("setup", "codex");
  const before = snapshot();
  expect((await cli("setup", "auto", "--remove", "--dry-run")).code).toBe(0);
  expect(snapshot()).toEqual(before);
});
it("continues planning other clients when one has malformed config", async () => {
  installed("claude", "codex");
  place(".mcp.json", "{bad json");
  const before = snapshot();
  const result = await cli("setup", "auto", "--dry-run", "--json");
  expect(result.code).toBe(1);
  expect(JSON.parse(result.stdout).clients[1].files).toHaveLength(2);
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
  rmSync(join(root, "bin/codex"));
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
