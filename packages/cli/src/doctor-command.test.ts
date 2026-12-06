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
  root = realpathSync.native(mkdtempSync(join(tmpdir(), "agenthead-doctor-")));
  vi.stubEnv("CODEX_HOME", join(root, "user-codex"));
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true, maxRetries: 10 });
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
    codexTrust: () => true,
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
    "security.tools",
  ]);
  expect(result.summary).toEqual({ ok: 23, warn: 0, fail: 0, skip: 0 });
  for (const check of result.checks)
    expect(check.fix.trim().length).toBeGreaterThan(0);
  const text = renderDoctor({
    schemaVersion: 1,
    ...result,
    before: null,
    fixes: [],
  });
  expect(text.split("\n")).toHaveLength(23);
  expect(text.split("\n").every((line) => line.startsWith("ok "))).toBe(true);
  expect(text).not.toContain("| fix:");
});

it.each([false, true])(
  "skips absent optional clients and their config (discovery entry: %s)",
  async (includeEntry) => {
    const config = vi.fn(doctorProbes.config);
    const setup = vi.fn(async () => {});
    // Leftover config must not turn an absent optional client into a failure.
    mkdirSync(join(root, ".cursor"));
    writeFileSync(join(root, ".cursor/mcp.json"), "{invalid json");
    const probes = fakes({
      clients: async () =>
        clients().flatMap((client) =>
          client.id !== "cursor"
            ? [client]
            : includeEntry
              ? [{ ...client, installed: false, loggedIn: null }]
              : [],
        ),
      config: (_root, id) =>
        id === "cursor"
          ? config(_root, id)
          : { command: "agenthead-mcp", args: [root] },
    });
    const report = await diagnose(context(), true, probes, {
      ...doctorActions,
      setup,
    });
    expect(report.summary).toEqual({ ok: 20, warn: 0, fail: 0, skip: 3 });
    expect(report.exitCode).toBe(0);
    expect(report.fixes).toEqual([]);
    expect(config).not.toHaveBeenCalled();
    expect(setup).not.toHaveBeenCalled();
    for (const check of report.checks.filter((check) =>
      check.id.startsWith("client.cursor."),
    )) {
      expect(check).toMatchObject({
        status: "skip",
        fix: "agenthead doctor",
        fixable: false,
      });
      expect(renderDoctor(report)).toContain(
        `skip ${check.id}: cursor not installed (optional)`,
      );
    }
  },
);

it.each([
  [true, "ok", "logged in"],
  [false, "warn", "login required"],
  [null, "warn", "login unknown (may use an OS credential store)"],
] as const)(
  "reports login evidence %s accurately",
  async (loggedIn, status, message) => {
    const result = await checkDoctor(
      root,
      fakes({
        clients: async () =>
          clients().map((client) => ({ ...client, loggedIn })),
      }),
    );
    for (const id of ["claude", "codex", "cursor"]) {
      expect(
        result.checks.find((check) => check.id === `client.${id}.login`),
      ).toMatchObject({
        status,
        message: `${id === "claude" ? "claude-code" : id} ${message}`,
      });
    }
  },
);

it.each<Partial<DoctorProbes>>([
  { findBinary: async () => undefined },
  { version: async () => "0.0.0" },
  {
    version: async () => {
      throw new Error("version failed");
    },
  },
])(
  "suggests global tarballs matching the running CLI for binary failures",
  async (overrides) => {
    const result = await checkDoctor(root, fakes(overrides));
    expect(
      result.checks.find((check) => check.id === "binaries"),
    ).toMatchObject({
      status: "fail",
      fix: `npm install --global /absolute/path/to/artifacts/agenthead-{core,graph,conductor,security,cli,mcp}-${version}.tgz`,
    });
  },
);

it("shows fix hints only for warnings and failures, before and after repairs", () => {
  const checks = (["ok", "warn", "fail", "skip"] as const).map((status) => ({
    id: status,
    status,
    message: "message",
    fix: "agenthead doctor",
    fixable: false,
    details: {},
  }));
  const snapshot = {
    projectRoot: root,
    checks,
    summary: { ok: 1, warn: 1, fail: 1, skip: 1 },
    exitCode: 1 as const,
  };
  const report: DoctorReport = {
    schemaVersion: 1,
    ...snapshot,
    before: snapshot,
    fixes: [],
  };
  expect(renderDoctor(report)).toBe(
    [
      "Before:",
      "ok ok: message",
      "warn warn: message | fix: agenthead doctor",
      "fail fail: message | fix: agenthead doctor",
      "skip skip: message",
      "After:",
      "ok ok: message",
      "warn warn: message | fix: agenthead doctor",
      "fail fail: message | fix: agenthead doctor",
      "skip skip: message",
    ].join("\n"),
  );
  expect(
    JSON.parse(JSON.stringify(report)).checks.every(
      (check: { fix: string }) => check.fix === "agenthead doctor",
    ),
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
    ["client.claude.installed", { clients: async () => [] }, "skip"],
    ["client.claude.installed", { clients: async () => failure() }, "fail"],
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
    expect(result.checks).toHaveLength(23);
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
    const report = await checkDoctor(root, fakes({ ...override, handshake }));
    expect(handshake).not.toHaveBeenCalled();
    expect(report.checks.find((check) => check.id === "mcp")).toMatchObject({
      status: "fail",
      fix: "agenthead doctor",
    });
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
  vi.spyOn(doctorProbes, "clients").mockResolvedValue(
    clients().filter((client) => client.id !== "cursor"),
  );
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
      summary: { skip: 3 },
    });
    for (const check of result.checks) {
      expect(Object.keys(check).sort()).toEqual(
        ["id", "status", "message", "fix", "fixable", "details"].sort(),
      );
      expect(["ok", "warn", "fail", "skip"]).toContain(check.status);
      expect(typeof check.fix).toBe("string");
      expect(typeof check.fixable).toBe("boolean");
      expect(typeof check.details).toBe("object");
    }
  }
});

function snapshot(directory = root): Record<string, string> {
  return Object.assign(
    {},
    // Allow shared-memory coordination and empty WALs, but catch WAL data writes.
    ...readdirSync(directory, { withFileTypes: true })
      .filter(
        (entry) =>
          !/^(agenthead|graph)\.db-shm$/.test(entry.name) &&
          (!/^(agenthead|graph)\.db-wal$/.test(entry.name) ||
            readFileSync(join(directory, entry.name)).length > 0),
      )
      .map((entry) =>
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

it("documents fail-only agent repairs, user approval and additive skip results", () => {
  const instructions = readFileSync(
    new URL("../../../AGENT_SETUP.md", import.meta.url),
    "utf8",
  );
  const step = instructions.split("4. ")[1]!.split("5. ")[0]!;
  expect(step).toContain('Run fixes only for checks with `status: "fail"`');
  expect(step).toMatch(/Report warnings\s+to the user; do not run their fixes/);
  expect(step).toMatch(
    /Always ask the user\s+before installing software, logging in, piping remote scripts or running\s+`git init`/,
  );
  expect(step).not.toContain("--fix");
  const docs = readFileSync(
    new URL("../../../docs/doctor.md", import.meta.url),
    "utf8",
  );
  expect(docs).toContain('status:"ok"|"warn"|"fail"|"skip"');
  expect(docs).toContain("{ok:number,warn:number,fail:number,skip:number}");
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

it("lists installed optional security tools and skips when none or discovery fails", async () => {
  for (const result of [undefined, "throw"] as const) {
    const report = await checkDoctor(
      root,
      fakes({
        findBinary: async (name) => {
          if (
            [
              "semgrep",
              "gitleaks",
              "osv-scanner",
              "syft",
              "trivy",
              "bandit",
              "gosec",
              "cosign",
            ].includes(name)
          ) {
            if (result === "throw") throw new Error("optional probe failure");
            return undefined;
          }
          return `/bin/${name}`;
        },
      }),
    );
    expect(report.checks.find((c) => c.id === "security.tools")).toMatchObject({
      status: "skip",
      details: { tools: [] },
    });
    expect(report.exitCode).toBe(0);
  }
  const report = await checkDoctor(root, fakes());
  expect(report.checks.find((c) => c.id === "security.tools")).toMatchObject({
    status: "ok",
    details: {
      tools: [
        { tool: "semgrep", binary: "/bin/semgrep" },
        { tool: "gitleaks", binary: "/bin/gitleaks" },
        { tool: "osv-scanner", binary: "/bin/osv-scanner" },
        { tool: "syft", binary: "/bin/syft" },
        { tool: "trivy", binary: "/bin/trivy" },
        { tool: "bandit", binary: "/bin/bandit" },
        { tool: "gosec", binary: "/bin/gosec" },
        { tool: "cosign", binary: "/bin/cosign" },
      ],
    },
  });
});

it.each([false, null])(
  "warns instead of ok when Codex project trust is %s despite a healthy MCP launch",
  async (trust) => {
    const result = await checkDoctor(root, fakes({ codexTrust: () => trust }));
    const check = result.checks.find(
      (entry) => entry.id === "client.codex.config",
    )!;
    expect(check.status).toBe("warn");
    expect(check.fix).toContain(JSON.stringify(root));
    expect(check.fix).toContain('trust_level = "trusted"');
    expect(result.exitCode).toBe(2);
  },
);

it("accepts a matching user-level Codex server without project trust", async () => {
  const result = await checkDoctor(
    root,
    fakes({
      codexTrust: () => false,
      config: (_root, id) => ({
        command: "agenthead-mcp",
        args: [root],
        ...(id === "codex" ? { globalConfig: true } : {}),
      }),
    }),
  );
  expect(
    result.checks.find((check) => check.id === "client.codex.config"),
  ).toMatchObject({
    status: "ok",
    message: expect.stringContaining("User config.toml"),
  });
});
