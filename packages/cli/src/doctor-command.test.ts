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
import { join } from "node:path";
import { Readable } from "node:stream";
import type { AgentStatus } from "@agenthead/conductor";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { run } from "./cli.js";
import { type Context } from "./context.js";
import {
  checkDoctor,
  diagnose,
  doctorActions,
  renderDoctor,
  type DoctorReport,
} from "./doctor-command.js";
import {
  doctorProbes,
  type DoctorProbes,
  readClientConfig,
  secretSelfTest,
  workspaceSelfTest,
} from "./doctor-probes.js";
import { version } from "./version.js";

let root: string;
beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agenthead-doctor-")));
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(root, { recursive: true, force: true });
});
const clients = (): AgentStatus[] =>
  ["claude", "codex", "cursor"].map((id) => ({
    id,
    name: id,
    binary: `/bin/${id}`,
    installed: true,
    loggedIn: true,
    status: "available",
  }));
function fakes(overrides: Partial<DoctorProbes> = {}): DoctorProbes {
  return {
    ...doctorProbes,
    nodeVersion: () => "22.0.0",
    resolveRoot: () => root,
    findBinary: async (name) => `/bin/${name}`,
    version: async () => version,
    storeExists: () => true,
    store: () => ({
      schemaVersion: 6,
      expectedSchemaVersion: 6,
      integrity: ["ok"],
    }),
    git: async () => true,
    workspace() {},
    secrets() {},
    clients: async () => clients(),
    config: () => ({ command: "agenthead-mcp", args: [root] }),
    handshake: async () => "ok",
    graph: () => ({ files: 1, stale: [], filesWithErrors: [] }),
    routingConfig: () => ({}),
    ...overrides,
  };
}
function context(): Context & { output(): string } {
  let output = "";
  return {
    cwd: root,
    stdin: Readable.from([]),
    stdout: {
      write(chunk) {
        output += chunk;
      },
    },
    stderr: { write() {} },
    output: () => output,
  };
}

it("checks every item in the documented order, gives commands, and returns all-ok", async () => {
  const result = await checkDoctor(root, fakes());
  expect(result.exitCode).toBe(0);
  expect(result.checks.map((check) => check.id)).toEqual([
    "node",
    "binaries",
    "project",
    "store",
    "git",
    "workspace",
    "secrets",
    ...["claude", "codex", "cursor"].flatMap((id) =>
      ["installed", "login", "config"].map((check) => `client.${id}.${check}`),
    ),
    "mcp",
    "graph",
    "routing.plan",
    "routing.implement",
    "routing.verify",
    "routing.independent",
  ]);
  expect(result.summary).toEqual({ ok: 22, warn: 0, fail: 0 });
  for (const check of result.checks)
    expect(check.fix.trim().length).toBeGreaterThan(0);
  const text = renderDoctor({
    schemaVersion: 1,
    ...result,
    before: null,
    fixes: [],
  });
  expect(text.split("\n")).toHaveLength(22);
  expect(
    text.split("\n").every((line) => /^ok .+ \| fix: .+$/.test(line)),
  ).toBe(true);
});

describe("individual diagnostics with fakes", () => {
  const failure = () => {
    throw new Error("fake failure");
  };
  it.each<[string, Partial<DoctorProbes>, string]>([
    ["node", { nodeVersion: () => "20.19.0" }, "fail"],
    ["binaries", { findBinary: async () => undefined }, "fail"],
    ["binaries", { version: async () => "9.0.0" }, "fail"],
    ["project", { resolveRoot: failure }, "fail"],
    ["store", { storeExists: () => false }, "fail"],
    ["store", { store: failure }, "fail"],
    [
      "store",
      {
        store: () => ({
          schemaVersion: 5,
          expectedSchemaVersion: 6,
          integrity: ["ok"],
        }),
      },
      "warn",
    ],
    [
      "store",
      {
        store: () => ({
          schemaVersion: 6,
          expectedSchemaVersion: 6,
          integrity: ["bad"],
        }),
      },
      "fail",
    ],
    ["git", { git: async () => false }, "warn"],
    ["workspace", { workspace: failure }, "fail"],
    ["secrets", { secrets: failure }, "fail"],
    ["client.claude.installed", { clients: async () => [] }, "warn"],
    [
      "client.codex.login",
      {
        clients: async () =>
          clients().map((client) => ({ ...client, loggedIn: false })),
      },
      "warn",
    ],
    [
      "client.cursor.login",
      {
        clients: async () =>
          clients().map((client) => ({ ...client, loggedIn: null })),
      },
      "warn",
    ],
    ["client.claude.config", { config: () => undefined }, "fail"],
    ["client.codex.config", { config: failure }, "fail"],
    ["mcp", { handshake: async () => failure() }, "fail"],
    [
      "graph",
      { graph: () => ({ files: 2, stale: ["new.ts"], filesWithErrors: [] }) },
      "warn",
    ],
    ["graph", { graph: failure }, "warn"],
    ["routing.plan", { clients: async () => [] }, "warn"],
    ["routing.implement", { clients: async () => [] }, "warn"],
    ["routing.verify", { clients: async () => [] }, "warn"],
    ["routing.independent", { route: failure }, "warn"],
    ["routing.plan", { routingConfig: failure }, "fail"],
  ])("reports %s on an unhealthy probe", async (id, overrides, status) => {
    const result = await checkDoctor(root, fakes(overrides));
    expect(result.checks.find((check) => check.id === id)?.status).toBe(status);
    expect(result.checks).toHaveLength(22);
    expect(result.exitCode).toBe(result.summary.fail ? 1 : 2);
  });
});

it("does not spawn MCP against a missing, old or unsafe store", async () => {
  for (const override of [
    { storeExists: () => false },
    {
      workspace() {
        throw new Error();
      },
    },
    {
      store: () => ({
        schemaVersion: 5,
        expectedSchemaVersion: 6,
        integrity: ["ok"],
      }),
    },
  ]) {
    const handshake = vi.fn(async () => "ok");
    await checkDoctor(root, fakes({ ...override, handshake }));
    expect(handshake).not.toHaveBeenCalled();
  }
});

it("marks a client config as failed when its own launch cannot handshake", async () => {
  const result = await checkDoctor(
    root,
    fakes({
      config: (_root, id) => ({
        command: "agenthead-mcp",
        args: [root],
        env: { CLIENT: id },
      }),
      handshake: async (launch) => {
        if (launch.env?.CLIENT === "codex") throw new Error("timeout");
        return "ok";
      },
    }),
  );
  expect(
    result.checks.find((check) => check.id === "client.codex.config")?.status,
  ).toBe("fail");
  expect(
    result.checks.find((check) => check.id === "client.claude.config")?.status,
  ).toBe("ok");
});

it("emits the stable JSON schema and propagates all three exit codes through the CLI", async () => {
  const probes = fakes();
  for (const key of Object.keys(probes) as (keyof DoctorProbes)[])
    vi.spyOn(doctorProbes, key).mockImplementation(probes[key] as never);
  for (const expected of [0, 2, 1]) {
    if (expected === 2) vi.spyOn(doctorProbes, "git").mockResolvedValue(false);
    if (expected === 1)
      vi.spyOn(doctorProbes, "storeExists").mockReturnValue(false);
    const ctx = context();
    expect(await run(["doctor", "--json"], ctx)).toBe(expected);
    const result = JSON.parse(ctx.output()) as DoctorReport;
    expect(Object.keys(result).sort()).toEqual(
      [
        "schemaVersion",
        "projectRoot",
        "checks",
        "summary",
        "exitCode",
        "before",
        "fixes",
      ].sort(),
    );
    expect(result).toMatchObject({
      schemaVersion: 1,
      projectRoot: root,
      exitCode: expected,
      before: null,
      fixes: [],
    });
    for (const check of result.checks) {
      expect(Object.keys(check).sort()).toEqual(
        ["id", "status", "message", "fix", "fixable", "details"].sort(),
      );
      expect(["ok", "warn", "fail"]).toContain(check.status);
      expect(typeof check.fixable).toBe("boolean");
      expect(typeof check.details).toBe("object");
    }
  }
});

function snapshot(directory = root): Record<string, string> {
  return Object.assign(
    {},
    ...readdirSync(directory, { withFileTypes: true }).map((entry) =>
      entry.isDirectory()
        ? snapshot(join(directory, entry.name))
        : {
            [join(directory, entry.name)]: readFileSync(
              join(directory, entry.name),
            ).toString("hex"),
          },
    ),
  );
}

it("repairs a real missing store, config and graph, preserving the first backup, and is idempotent", async () => {
  writeFileSync(join(root, "math.ts"), "export const two = 2;\n");
  writeFileSync(
    join(root, ".mcp.json"),
    '{"mcpServers":{"other":{"command":"other"}}}\n',
  );
  const probes = fakes({
    store: doctorProbes.store,
    storeExists: doctorProbes.storeExists,
    config: readClientConfig,
    graph: doctorProbes.graph,
  });
  const first = await diagnose(context(), true, probes);
  expect(first.before?.exitCode).toBe(1);
  expect(first.exitCode).toBe(0);
  expect(first.fixes.map((fix) => fix.id)).toEqual([
    "store",
    "client.claude.config",
    "client.codex.config",
    "client.cursor.config",
    "graph",
  ]);
  expect(first.fixes.every((fix) => fix.status === "applied")).toBe(true);
  const before = snapshot();
  const second = await diagnose(context(), true, probes);
  expect(second.fixes).toEqual([]);
  expect(second.exitCode).toBe(0);
  expect(snapshot()).toEqual(before);
  expect(readFileSync(join(root, ".mcp.json.bak"), "utf8")).toContain(
    '"other"',
  );
});

it("reports failed safe fixes, continues other repairs and reruns checks", async () => {
  const index = vi.fn(async () => {});
  const report = await diagnose(
    context(),
    true,
    fakes({
      storeExists: () => false,
      graph: () => ({ files: 1, stale: ["x.ts"], filesWithErrors: [] }),
    }),
    {
      ...doctorActions,
      init: async () => {
        throw new Error("repair failed");
      },
      index,
    },
  );
  expect(report.fixes[0]).toMatchObject({ id: "store", status: "failed" });
  expect(index).toHaveBeenCalledOnce();
  expect(report.before).not.toBeNull();
  expect(report.exitCode).toBe(1);
});

it("refuses automatic repairs after a safety failure", async () => {
  const init = vi.fn(async () => {});
  const result = await diagnose(
    context(),
    true,
    fakes({
      storeExists: () => false,
      workspace() {
        throw new Error();
      },
    }),
    { ...doctorActions, init },
  );
  expect(result.fixes).toEqual([]);
  expect(init).not.toHaveBeenCalled();
});

it("runs real workspace and secret self-tests without writing", () => {
  const before = snapshot();
  workspaceSelfTest(root);
  secretSelfTest();
  expect(snapshot()).toEqual(before);
});

it("validates JSON/TOML config, project args and env without exposing config secrets", () => {
  mkdirSync(join(root, ".codex"));
  writeFileSync(
    join(root, ".codex/config.toml"),
    `[mcp_servers.agenthead]\ncommand = "agenthead-mcp"\nargs = [${JSON.stringify(root)}]\n[mcp_servers.agenthead.env]\nPATH = "/bin"\n`,
  );
  expect(readClientConfig(root, "codex")).toMatchObject({
    command: "agenthead-mcp",
    args: [root],
    env: { PATH: "/bin" },
  });
  for (const config of [
    "{secret text",
    '{"mcpServers":{"agenthead":{"command":"sh","args":["."]}}}',
    JSON.stringify({
      mcpServers: { agenthead: { command: "agenthead-mcp", args: [tmpdir()] } },
    }),
  ]) {
    writeFileSync(join(root, ".mcp.json"), config);
    expect(() => readClientConfig(root, "claude")).toThrow();
    try {
      readClientConfig(root, "claude");
    } catch (error) {
      expect(String(error)).not.toContain("secret text");
    }
  }
});

it("supports help, version, and rejects invalid doctor arguments", async () => {
  expect(await run(["doctor", "extra"], context())).toBe(2);
  expect(await run(["doctor", "--dry-run"], context())).toBe(2);
  const ctx = context();
  expect(await run(["--version"], ctx)).toBe(0);
  expect(ctx.output()).toBe(version + "\n");
});

it("resolves a nested invocation to the nearest store inside the Git boundary", async () => {
  mkdirSync(join(root, ".git"));
  new (await import("@agenthead/core")).EvidenceStore(root).close();
  const nested = join(root, "src");
  mkdirSync(nested);
  const result = await checkDoctor(
    nested,
    fakes({ resolveRoot: doctorProbes.resolveRoot }),
  );
  expect(result.projectRoot).toBe(root);
  expect(
    result.checks.find((check) => check.id === "project")?.details,
  ).toEqual({ cwd: nested, root });
});

it("reports eligible roles and the lack of independence when only one model is allowed", async () => {
  const result = await checkDoctor(
    root,
    fakes({
      routingConfig: () => ({
        agents: [{ agent: "codex", models: ["gpt-6.1-sol"] }],
      }),
    }),
  );
  for (const role of ["plan", "implement", "verify"])
    expect(
      result.checks.find((check) => check.id === `routing.${role}`)?.status,
    ).toBe("ok");
  expect(
    result.checks.find((check) => check.id === "routing.independent"),
  ).toMatchObject({ status: "warn", details: { independent: false } });
});
